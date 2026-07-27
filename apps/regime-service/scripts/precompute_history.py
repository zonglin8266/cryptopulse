# scripts/precompute_history.py
"""
预计算历史 K 线的行情状态
将 SQLite 中所有历史 K 线的行情状态计算并存入 regime_cache
"""

import sys
from pathlib import Path

# 添加父目录到 path
sys.path.insert(0, str(Path(__file__).parent.parent))

import sqlite3
from datetime import datetime
import pandas as pd
from loguru import logger

from src.regime_model import RegimeModel
from src.regime_cache import regime_cache
from src.kline_sqlite import (
    get_db_path,
    normalize_symbol,
    aggregate_klines,
    TIMEFRAME_SECONDS,
)

# 配置日志
logger.add("logs/precompute.log", rotation="10 MB", level="INFO")


def load_model(symbol: str) -> RegimeModel:
    """加载模型"""
    model = RegimeModel(n_states=6)
    
    # 尝试加载已有模型
    model_base = Path(__file__).parent.parent / "models"
    
    # 首先尝试按币种加载
    symbol_dir = model_base / symbol
    if symbol_dir.exists() and model.load(symbol_dir):
        logger.info(f"加载币种模型: {symbol_dir}")
        return model
    
    # 然后尝试加载默认模型
    if model.load(model_base):
        logger.info(f"加载默认模型: {model_base}")
        return model
    
    raise RuntimeError(f"无法加载模型，请先训练模型: POST /api/regime/train?symbol={symbol}")


def fetch_all_1m_klines(symbol: str, batch_size: int = 50000) -> pd.DataFrame:
    """从 SQLite 获取所有 1m K 线数据"""
    db_path = get_db_path()
    symbol_db = normalize_symbol(symbol)
    
    logger.info(f"从 SQLite 读取 {symbol_db} 的所有 1m K 线...")
    
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    
    # 获取总数
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) FROM klines_1m WHERE symbol = ?", (symbol_db,))
    total = cursor.fetchone()[0]
    logger.info(f"共有 {total} 条 1m K 线")
    
    # 分批读取
    all_data = []
    offset = 0
    
    while offset < total:
        query = """
            SELECT time, open, high, low, close, volume
            FROM klines_1m
            WHERE symbol = ?
            ORDER BY time ASC
            LIMIT ? OFFSET ?
        """
        df_batch = pd.read_sql_query(query, conn, params=(symbol_db, batch_size, offset))
        all_data.append(df_batch)
        offset += batch_size
        logger.info(f"已读取 {min(offset, total)}/{total} 条")
    
    conn.close()
    
    if not all_data:
        return pd.DataFrame()
    
    df = pd.concat(all_data, ignore_index=True)
    df["timestamp"] = pd.to_datetime(df["time"], unit="s", utc=True)
    df = df.drop(columns=["time"])
    df = df[["timestamp", "open", "high", "low", "close", "volume"]]
    
    logger.info(f"总计读取 {len(df)} 条 1m K 线，时间范围: {df['timestamp'].min()} - {df['timestamp'].max()}")
    return df


def compute_regimes_for_timeframe(
    model: RegimeModel,
    df_1m: pd.DataFrame,
    symbol: str,
    timeframe: str,
    chunk_size: int = 2000,
) -> int:
    """
    为指定时间周期计算行情并存入缓存
    
    Args:
        model: 训练好的模型
        df_1m: 1m K 线数据
        symbol: 交易对
        timeframe: 时间周期
        chunk_size: 每次处理的 K 线数量
    
    Returns:
        保存的记录数
    """
    tf = timeframe.lower()
    
    # 聚合到目标周期
    if tf == "1m":
        df = df_1m.copy()
    else:
        df = aggregate_klines(df_1m.copy(), tf)
    
    if df is None or df.empty:
        logger.warning(f"聚合 {tf} K 线失败")
        return 0
    
    logger.info(f"开始计算 {symbol} {tf} 行情，共 {len(df)} 条 K 线...")
    
    # 检查已有缓存
    existing = regime_cache.get_regimes(symbol, tf, limit=1)
    if existing:
        latest_cached = existing[-1]["time"]
        logger.info(f"缓存中已有数据到 {datetime.utcfromtimestamp(latest_cached)}")
    else:
        latest_cached = 0
    
    # 分块计算（模型需要一定数量的历史数据）
    total_saved = 0
    window_size = 200  # 模型需要的最小历史窗口
    
    # 使用滑动窗口计算
    for start_idx in range(0, len(df), chunk_size):
        # 计算窗口起始位置（需要包含历史数据供特征计算）
        actual_start = max(0, start_idx - window_size)
        end_idx = min(start_idx + chunk_size, len(df))
        
        df_chunk = df.iloc[actual_start:end_idx].copy()
        
        if len(df_chunk) < 50:
            continue
        
        # 批量预测
        results = model.predict_batch(df_chunk, "5m")
        
        if not results:
            continue
        
        # 只保存 start_idx 之后的新结果
        if start_idx > 0:
            # 计算需要跳过的结果数量
            skip = start_idx - actual_start
            results = results[skip:]
        
        # 过滤掉已存在的缓存
        if latest_cached:
            results = [r for r in results if r["time"] > latest_cached]
        
        if results:
            saved = regime_cache.save_regimes(symbol, tf, results)
            total_saved += saved
            logger.info(f"  {tf}: 已计算 {end_idx}/{len(df)}，本批保存 {saved} 条")
    
    logger.info(f"完成 {symbol} {tf} 行情计算，共保存 {total_saved} 条")
    return total_saved


def precompute_all(
    symbol: str = "BTC-USDT-SWAP",
    timeframes: list = None,
):
    """
    预计算所有历史行情
    
    Args:
        symbol: 交易对
        timeframes: 要计算的时间周期列表
    """
    if timeframes is None:
        timeframes = ["5m", "10m", "15m", "30m", "1h"]  # 常用周期
    
    logger.info(f"===== 开始预计算 {symbol} 历史行情 =====")
    logger.info(f"时间周期: {timeframes}")
    
    # 加载模型
    model = load_model(symbol)
    
    # 获取所有 1m K 线
    df_1m = fetch_all_1m_klines(symbol)
    
    if df_1m.empty:
        logger.error("没有 K 线数据")
        return
    
    # 计算每个时间周期
    for tf in timeframes:
        compute_regimes_for_timeframe(model, df_1m, symbol, tf)
    
    # 打印统计
    stats = regime_cache.get_cache_stats()
    logger.info("===== 预计算完成 =====")
    for key, info in stats.items():
        if symbol in key:
            logger.info(f"  {key}: {info['count']} 条, {datetime.utcfromtimestamp(info['earliest'])} - {datetime.utcfromtimestamp(info['latest'])}")


if __name__ == "__main__":
    import argparse
    
    parser = argparse.ArgumentParser(description="预计算历史行情数据")
    parser.add_argument("--symbol", default="BTC-USDT-SWAP", help="交易对")
    parser.add_argument("--timeframes", nargs="+", default=["5m", "15m", "30m", "1h"], help="时间周期")
    
    args = parser.parse_args()
    
    precompute_all(args.symbol, args.timeframes)
