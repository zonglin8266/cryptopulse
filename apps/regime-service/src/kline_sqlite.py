# src/kline_sqlite.py
"""
从 Node.js SQLite 数据库读取 K 线数据
直接读取 apps/server/data/klines/klines.db

这样可以保证：
1. 行情数据和 K 线数据来源一致
2. 时间范围完全对齐
3. 无需重复调用 OKX API
"""

import os
import sqlite3
from pathlib import Path
from datetime import datetime
from typing import Optional, List, Tuple
import pandas as pd
from loguru import logger

# SQLite 数据库路径 (Node.js 服务的数据库)
# 相对于 regime-service 目录: ../server/data/klines/klines.db
# 使用工作目录而不是 __file__，因为 uvicorn 启动时工作目录是 regime-service
BASE_DIR = Path.cwd()
KLINES_DB_PATH = BASE_DIR / "../server/data/klines/klines.db"

# 时间周期对应的秒数
TIMEFRAME_SECONDS = {
    "1m": 60,
    "5m": 300,
    "10m": 600,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "4h": 14400,
}

# Symbol 映射: OKX 格式 -> SQLite 格式 (Node.js 使用的格式)
# SQLite 中存的是: BTCUSDT, ETHUSDT
SYMBOL_MAP = {
    "BTC-USDT-SWAP": "BTCUSDT",  # OKX 永续合约 -> SQLite
    "ETH-USDT-SWAP": "ETHUSDT",  # OKX 永续合约 -> SQLite
    "BTCUSDT": "BTCUSDT",
    "ETHUSDT": "ETHUSDT",
}


def get_db_path() -> Path:
    """获取数据库路径，支持 Docker 挂载"""
    # 优先使用环境变量
    env_path = os.environ.get("KLINES_DB_PATH")
    if env_path:
        return Path(env_path)
    
    # 检查默认路径
    if KLINES_DB_PATH.exists():
        return KLINES_DB_PATH
    
    # Docker 环境可能的路径
    docker_paths = [
        Path("/app/data/klines/klines.db"),
        Path("../server/data/klines/klines.db"),
        Path("./data/klines/klines.db"),
    ]
    
    for p in docker_paths:
        if p.exists():
            logger.info(f"使用 K 线数据库: {p}")
            return p
    
    logger.warning(f"K 线数据库不存在: {KLINES_DB_PATH}")
    return KLINES_DB_PATH


def normalize_symbol(symbol: str) -> str:
    """规范化 symbol 格式"""
    return SYMBOL_MAP.get(symbol, symbol)


def fetch_klines_from_sqlite(
    symbol: str = "BTC-USDT-SWAP",
    timeframe: str = "1m",
    limit: int = 500,
    start_time: Optional[int] = None,
    end_time: Optional[int] = None,
) -> Optional[pd.DataFrame]:
    """
    从 SQLite 读取 K 线数据
    
    Args:
        symbol: 交易对
        timeframe: 时间周期 (目前只支持 1m，其他周期需要聚合)
        limit: 返回数量
        start_time: 开始时间戳 (Unix 秒)
        end_time: 结束时间戳 (Unix 秒)
    
    Returns:
        DataFrame with columns: [timestamp, open, high, low, close, volume]
    """
    db_path = get_db_path()
    
    if not db_path.exists():
        logger.error(f"K 线数据库不存在: {db_path}")
        return None
    
    symbol = normalize_symbol(symbol)
    
    try:
        # 连接数据库 (只读模式)
        # 注意: 不能使用 immutable=1，否则无法看到最新数据
        db_str = str(db_path)
        conn = sqlite3.connect(f"file:{db_str}?mode=ro", uri=True)
        
        # 构建查询
        if start_time and end_time:
            query = """
                SELECT time, open, high, low, close, volume
                FROM klines_1m
                WHERE symbol = ? AND time >= ? AND time <= ?
                ORDER BY time ASC
            """
            params = (symbol, start_time, end_time)
        elif start_time:
            query = """
                SELECT time, open, high, low, close, volume
                FROM klines_1m
                WHERE symbol = ? AND time >= ?
                ORDER BY time ASC
                LIMIT ?
            """
            params = (symbol, start_time, limit)
        elif end_time:
            query = """
                SELECT time, open, high, low, close, volume
                FROM klines_1m
                WHERE symbol = ? AND time <= ?
                ORDER BY time DESC
                LIMIT ?
            """
            params = (symbol, end_time, limit)
        else:
            # 获取最新的 N 条
            query = """
                SELECT time, open, high, low, close, volume
                FROM klines_1m
                WHERE symbol = ?
                ORDER BY time DESC
                LIMIT ?
            """
            params = (symbol, limit)
        
        df = pd.read_sql_query(query, conn, params=params)
        conn.close()
        
        if df.empty:
            logger.warning(f"SQLite 没有 {symbol} 的数据")
            return None
        
        # 确保按时间升序
        df = df.sort_values("time").reset_index(drop=True)
        
        # 转换时间戳为 datetime (UTC)
        df["timestamp"] = pd.to_datetime(df["time"], unit="s", utc=True)
        df = df.drop(columns=["time"])
        
        # 重新排列列顺序
        df = df[["timestamp", "open", "high", "low", "close", "volume"]]
        
        logger.info(f"从 SQLite 读取 {symbol} 1m K线 {len(df)} 条")
        return df
        
    except Exception as e:
        logger.error(f"从 SQLite 读取 K 线失败: {e}")
        return None


def fetch_klines_aggregated(
    symbol: str = "BTC-USDT-SWAP",
    timeframe: str = "5m",
    limit: int = 500,
    start_time: Optional[int] = None,
    end_time: Optional[int] = None,
) -> Optional[pd.DataFrame]:
    """
    从 SQLite 读取并聚合 K 线数据
    
    SQLite 只存 1m K线，其他周期需要聚合
    
    Args:
        symbol: 交易对
        timeframe: 时间周期 (1m/5m/10m/15m/30m/1h/4h)
        limit: 返回数量
        start_time: 开始时间戳 (Unix 秒)
        end_time: 结束时间戳 (Unix 秒)
    
    Returns:
        聚合后的 DataFrame
    """
    tf = timeframe.lower()
    
    # 如果是 1m，直接返回
    if tf == "1m":
        return fetch_klines_from_sqlite(symbol, "1m", limit, start_time, end_time)
    
    # 计算需要多少 1m K 线
    seconds = TIMEFRAME_SECONDS.get(tf, 300)
    bars_per_period = seconds // 60  # 每个周期包含多少 1m K 线
    
    # 需要获取的 1m K 线数量 (多取一些用于聚合)
    m1_limit = limit * bars_per_period + bars_per_period
    
    # 获取 1m K 线
    df_1m = fetch_klines_from_sqlite(symbol, "1m", m1_limit, start_time, end_time)
    
    if df_1m is None or len(df_1m) < bars_per_period:
        logger.warning(f"1m K 线数据不足，无法聚合为 {tf}")
        return None
    
    # 聚合
    df = aggregate_klines(df_1m, tf)
    
    if df is not None and len(df) > limit:
        df = df.tail(limit).reset_index(drop=True)
    
    return df


def aggregate_klines(df: pd.DataFrame, target_timeframe: str) -> Optional[pd.DataFrame]:
    """
    将 1m K 线聚合为目标周期
    
    Args:
        df: 1m K 线 DataFrame
        target_timeframe: 目标周期 (5m/10m/15m/30m/1h/4h)
    
    Returns:
        聚合后的 DataFrame
    """
    if df is None or df.empty:
        return None
    
    tf = target_timeframe.lower()
    
    # pandas resample 规则
    resample_rules = {
        "5m": "5min",
        "10m": "10min",
        "15m": "15min",
        "30m": "30min",
        "1h": "1h",
        "4h": "4h",
    }
    
    rule = resample_rules.get(tf)
    if not rule:
        logger.error(f"不支持的时间周期: {tf}")
        return None
    
    try:
        # 确保 timestamp 是 datetime
        if not pd.api.types.is_datetime64_any_dtype(df["timestamp"]):
            df["timestamp"] = pd.to_datetime(df["timestamp"])
        
        # 设置索引
        df = df.set_index("timestamp")
        
        # 聚合
        agg_dict = {
            "open": "first",
            "high": "max",
            "low": "min",
            "close": "last",
            "volume": "sum",
        }
        
        df_agg = df.resample(rule, label="left", closed="left").agg(agg_dict)
        df_agg = df_agg.dropna().reset_index()
        
        logger.info(f"聚合 K 线: 1m ({len(df)}) -> {tf} ({len(df_agg)})")
        return df_agg
        
    except Exception as e:
        logger.error(f"聚合 K 线失败: {e}")
        return None


def get_kline_time_range(symbol: str = "BTC-USDT-SWAP") -> Tuple[Optional[int], Optional[int], int]:
    """
    获取 SQLite 中 K 线的时间范围
    
    Returns:
        (oldest_time, newest_time, count)
    """
    db_path = get_db_path()
    
    if not db_path.exists():
        return None, None, 0
    
    symbol = normalize_symbol(symbol)
    
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        cursor = conn.cursor()
        
        cursor.execute("""
            SELECT MIN(time), MAX(time), COUNT(*)
            FROM klines_1m
            WHERE symbol = ?
        """, (symbol,))
        
        row = cursor.fetchone()
        conn.close()
        
        if row:
            return row[0], row[1], row[2]
        
        return None, None, 0
        
    except Exception as e:
        logger.error(f"获取 K 线时间范围失败: {e}")
        return None, None, 0


def check_sqlite_available() -> bool:
    """检查 SQLite 数据库是否可用"""
    db_path = get_db_path()
    return db_path.exists()


# 导出兼容原 data_fetcher.py 的接口
async def fetch_klines_sqlite(
    symbol: str = "BTC-USDT-SWAP",
    timeframe: str = "5m",
    limit: int = 300,
    start_time_ms: Optional[int] = None,
) -> Optional[pd.DataFrame]:
    """
    异步包装器，兼容原 fetch_okx_klines 接口
    
    Args:
        symbol: 交易对
        timeframe: 时间周期
        limit: 返回数量
        start_time_ms: 起始时间戳 (毫秒) - 忽略，只用于兼容
    
    Returns:
        DataFrame
    """
    # 转换毫秒到秒
    start_time = int(start_time_ms / 1000) if start_time_ms else None
    
    return fetch_klines_aggregated(
        symbol=symbol,
        timeframe=timeframe,
        limit=limit,
        start_time=start_time,
    )


if __name__ == "__main__":
    # 测试
    print(f"数据库路径: {get_db_path()}")
    print(f"数据库可用: {check_sqlite_available()}")
    
    oldest, newest, count = get_kline_time_range("BTC-USDT-SWAP")
    print(f"数据范围: {oldest} - {newest}, 共 {count} 条")
    
    if oldest:
        print(f"最早: {datetime.utcfromtimestamp(oldest)}")
        print(f"最新: {datetime.utcfromtimestamp(newest)}")
    
    # 测试读取
    df = fetch_klines_aggregated("BTC-USDT-SWAP", "5m", 100)
    if df is not None:
        print(f"\n5m K线 (最近 100 条):")
        print(df.head())
        print(f"时间范围: {df['timestamp'].min()} - {df['timestamp'].max()}")
