# main.py
"""
HMM 行情识别 FastAPI 服务
提供行情状态预测 API
"""

import os
import asyncio
from datetime import datetime, timedelta
from typing import Optional, List, Dict
from contextlib import asynccontextmanager

import pandas as pd
from fastapi import FastAPI, HTTPException, Query, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from loguru import logger

from src.data_fetcher import fetch_okx_klines, fetch_historical_klines
from src.compute_features import compute_features, get_feature_columns, compute_quick_features
from src.regime_model import (
    RegimeModel,
    get_model,
    get_regime_info,
    determine_direction,
    apply_fast_regime_override,  # 新增：快速规则覆盖层
    REGIME_CN_NAMES,
    REGIME_COLORS,
)
from src.regime_cache import regime_cache
from src.kline_sqlite import (
    fetch_klines_aggregated,
    get_kline_time_range,
    check_sqlite_available,
)

# 配置日志
logger.add(
    "logs/regime_service.log",
    rotation="10 MB",
    retention="7 days",
    level="INFO",
)

# 全局状态（按币种维护模型）
class AppState:
    models: Dict[str, RegimeModel] = {}         # key: symbol (e.g., BTC-USDT-SWAP)
    kline_cache: Dict[str, pd.DataFrame] = {}
    regime_history: List[dict] = []
    last_update: Optional[datetime] = None
    is_ready: bool = False  # 至少加载到一套模型即为 ready

state = AppState()


# API 响应模型
class RegimeResponse(BaseModel):
    regime: str
    regime_cn: str
    confidence: float
    direction: str
    timestamp: int
    color: str
    features: dict


class RegimeHistoryItem(BaseModel):
    timestamp: int
    regime: str
    regime_cn: str
    direction: str
    confidence: float


class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    last_update: Optional[str]
    cache_size: int


# 后台任务：初始化和定期更新
async def init_model():
    """
    初始化模型（按币种加载）
    优先加载币种专属目录，如果不存在则 fallback 到根目录的通用模型
    """
    logger.info("开始初始化 HMM 模型(按币种)...")

    from pathlib import Path
    MODEL_BASE = Path(__file__).parent / "models"
    symbols = ["BTC-USDT-SWAP", "ETH-USDT-SWAP"]

    loaded_any = False
    default_model = None
    
    # 先尝试加载根目录的默认模型
    try:
        default_model = RegimeModel(n_states=5)
        if default_model.load(MODEL_BASE):
            logger.info(f"加载默认模型: {MODEL_BASE}")
        else:
            default_model = None
    except Exception as e:
        logger.warning(f"加载默认模型失败: {e}")
        default_model = None
    
    for sym in symbols:
        try:
            model = RegimeModel(n_states=5)
            sym_dir = MODEL_BASE / sym
            
            # 优先加载币种专属模型
            if model.load(sym_dir):
                state.models[sym] = model
                loaded_any = True
                logger.info(f"已加载币种模型: {sym_dir}")
            # Fallback 到默认模型
            elif default_model is not None:
                state.models[sym] = default_model
                loaded_any = True
                logger.info(f"使用默认模型: {sym}")
        except Exception as e:
            logger.warning(f"加载 {sym} 模型失败: {e}")

    state.is_ready = loaded_any
    if not loaded_any:
        logger.warning("未找到任何已训练模型。可调用 POST /api/regime/train?symbol=BTC-USDT-SWAP 进行训练。")


async def update_kline_cache(symbol: str = "BTC-USDT-SWAP"):
    """更新 K 线缓存"""
    try:
        df = await fetch_okx_klines(symbol, "5m", limit=200)
        if df is not None and not df.empty:
            state.kline_cache[symbol] = df
            state.last_update = datetime.utcnow()
            logger.debug(f"更新 {symbol} K线缓存，共 {len(df)} 条")
    except Exception as e:
        logger.error(f"更新 K 线缓存失败: {e}")


# 支持的时间周期
SUPPORTED_TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h"]


async def periodic_update():
    """定期更新任务 - 增量更新行情缓存 + 智能补缺"""
    gap_check_counter = 0  # 每 10 分钟检查一次缺口
    
    while True:
        try:
            # 更新 K线缓存
            await update_kline_cache("BTC-USDT-SWAP")
            await update_kline_cache("ETH-USDT-SWAP")
            
            # 增量更新行情缓存 - 只计算新的 K 线（仅对已加载模型的币种）
            if state.is_ready:
                for symbol in ["BTC-USDT-SWAP", "ETH-USDT-SWAP"]:
                    if symbol not in state.models:
                        continue
                    for tf in SUPPORTED_TIMEFRAMES:
                        await update_regime_cache_incremental(symbol, tf)
                
                # 每 10 分钟检查并补缺一次
                gap_check_counter += 1
                if gap_check_counter >= 10:
                    gap_check_counter = 0
                    await fill_regime_gaps_all()
                                
        except Exception as e:
            logger.error(f"定期更新任务失败: {e}")
        
        await asyncio.sleep(60)  # 每分钟更新


async def fill_regime_gaps_all():
    """检测并填补所有币种的数据缺口"""
    for symbol in ["BTC-USDT-SWAP", "ETH-USDT-SWAP"]:
        if symbol not in state.models:
            continue
        try:
            await fill_regime_gaps(symbol)
        except Exception as e:
            logger.error(f"补缺失败 {symbol}: {e}")


async def fill_regime_gaps(symbol: str, max_gaps: int = 5):
    """
    智能补缺：检测并填补数据缺口
    
    只处理最近 7 天内的缺口，每次最多补 max_gaps 个
    """
    import sqlite3
    
    model = state.models.get(symbol)
    if not model:
        return
    
    # 连接缓存数据库
    db_path = regime_cache.db_path
    if not os.path.exists(db_path):
        return
    
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()
    
    try:
        # 只检查最近 7 天的数据
        now = int(datetime.utcnow().timestamp())
        seven_days_ago = now - 7 * 86400
        
        # 查找缺口（相邻两条记录间隔超过 5 分钟 = 300 秒）
        cursor.execute("""
            WITH time_series AS (
                SELECT timestamp, 
                       LEAD(timestamp) OVER (ORDER BY timestamp) as next_ts
                FROM regime_cache 
                WHERE symbol = ? AND timestamp > ?
            )
            SELECT timestamp as gap_start, next_ts as gap_end, (next_ts - timestamp) / 300 as missing_points
            FROM time_series 
            WHERE next_ts - timestamp > 300
            ORDER BY missing_points DESC
            LIMIT ?
        """, (symbol, seven_days_ago, max_gaps))
        
        gaps = cursor.fetchall()
        
        if not gaps:
            return
        
        logger.info(f"[补缺] {symbol} 发现 {len(gaps)} 个数据缺口")
        
        for gap_start, gap_end, missing_points in gaps:
            if missing_points < 2:
                continue
            
            logger.info(f"[补缺] 填补 {symbol}: {datetime.fromtimestamp(gap_start)} ~ {datetime.fromtimestamp(gap_end)} ({missing_points} 条)")
            
            # 从 SQLite 获取 K 线数据
            df = fetch_klines_aggregated(
                symbol=symbol,
                timeframe="5m",
                limit=int(missing_points) + 100,
                start_time=gap_start,
                end_time=gap_end,
            )
            
            if df is None or len(df) < 50:
                logger.warning(f"[补缺] K线数据不足: {len(df) if df is not None else 0}")
                continue
            
            # 批量预测
            results = model.predict_batch(df, "5m")
            
            if results:
                # 只保存缺口时间范围内的数据
                filtered = [r for r in results if gap_start <= r["time"] <= gap_end]
                if filtered:
                    regime_cache.save_regimes(symbol, "5m", filtered)
                    logger.info(f"[补缺] 已填补 {len(filtered)} 条")
                    
    except Exception as e:
        logger.error(f"[补缺] 检测缺口失败: {e}")
    finally:
        conn.close()


async def update_regime_cache_incremental(symbol: str, timeframe: str):
    """增量更新行情缓存 - 只计算新增的 K 线"""
    model = state.models.get(symbol)
    if not model:
        logger.debug(f"[增量] {symbol} 模型未加载，跳过")
        return
    
    try:
        # 获取缓存中最新的时间戳
        latest_cached = regime_cache.get_latest_timestamp(symbol, timeframe)
        
        # 获取最新的 K 线数据
        tf_normalized = timeframe.lower()
        df = None
        
        # 优先从 SQLite 获取
        if check_sqlite_available():
            df = fetch_klines_aggregated(symbol, tf_normalized, limit=200)
        
        # fallback 到 OKX API
        if df is None or len(df) < 50:
            df = await fetch_okx_klines(symbol, tf_normalized, limit=200)
        
        if df is None or len(df) < 50:
            logger.debug(f"[增量] {symbol} {timeframe} K线数据不足: {len(df) if df is not None else 0}")
            return
        
        # 计算行情（使用该币种的模型）
        # 注意: predict_batch 内部会根据 df 计算特征，第二个参数是模型时间周期
        results = model.predict_batch(df, "5m")
        
        if not results:
            logger.debug(f"[增量] {symbol} {timeframe} 预测结果为空")
            return
        
        # 只保存比缓存新的数据
        if latest_cached:
            new_results = [r for r in results if r["time"] > latest_cached]
        else:
            new_results = results
        
        if new_results:
            regime_cache.save_regimes(symbol, timeframe, new_results)
            logger.info(f"[增量更新] {symbol} {timeframe}: +{len(new_results)} 条 (latest_cached={latest_cached})")
        else:
            logger.debug(f"[增量] {symbol} {timeframe} 无新数据 (latest_cached={latest_cached}, results={len(results)})")
            
    except Exception as e:
        logger.error(f"增量更新行情缓存失败 {symbol} {timeframe}: {e}")


async def get_current_regime(symbol: str) -> Optional[dict]:
    """
    获取当前行情
    
    v4.0 简化版: 只返回 3 种行情
    - BULLISH (上涨/绿色)
    - BEARISH (下跌/红色)
    - SIDEWAYS (震荡/灰色)
    """
    model = state.models.get(symbol)
    if not model:
        return None
    
    df = state.kline_cache.get(symbol)
    if df is None or len(df) < 50:
        return None
    
    try:
        regime, confidence, raw_state, features = model.predict_from_df(df, "5m")
        
        # v4.0: regime 就是 direction
        info = get_regime_info(regime)
        
        return {
            "regime": regime,
            "regime_cn": info["name_cn"],
            "confidence": round(confidence, 4),
            "direction": regime,  # regime 就是 direction
            "timestamp": int(datetime.utcnow().timestamp() * 1000),
            "color": info["color"],
            "features": features,
        }
    except Exception as e:
        logger.error(f"获取行情失败: {e}")
        return None


# FastAPI 生命周期
@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用启动和关闭"""
    logger.info("启动 HMM 行情识别服务...")
    
    # 创建日志目录
    os.makedirs("logs", exist_ok=True)
    
    # 初始化模型
    await init_model()
    
    # 初始化 K 线缓存
    await update_kline_cache("BTC-USDT-SWAP")
    await update_kline_cache("ETH-USDT-SWAP")
    
    # 启动时立即进行一次补缺
    if state.is_ready:
        logger.info("启动时检测并补缺数据...")
        await fill_regime_gaps_all()
    
    # 启动后台更新任务 (增量更新行情缓存)
    update_task = asyncio.create_task(periodic_update())
    
    yield
    
    # 关闭
    update_task.cancel()
    logger.info("HMM 行情识别服务已关闭")


# 创建 FastAPI 应用
app = FastAPI(
    title="Regime Service v4.0",
    description="简化版行情识别服务 - 3 种行情 (BULLISH/BEARISH/SIDEWAYS)",
    version="4.0.0",
    lifespan=lifespan,
)

# CORS 配置
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# API 路由
@app.get("/api/health", response_model=HealthResponse)
async def health_check():
    """健康检查"""
    return HealthResponse(
        status="ok" if state.is_ready else "initializing",
        model_loaded=len(state.models) > 0 and state.is_ready,
        last_update=state.last_update.isoformat() if state.last_update else None,
        cache_size=len(state.kline_cache),
    )


@app.get("/api/regime/current", response_model=RegimeResponse)
async def get_regime(
    symbol: str = Query(default="BTC-USDT-SWAP", description="交易对"),
):
    """
    获取当前行情状态 (v4.0 简化版)
    
    返回 3 种行情:
    - BULLISH (上涨): 🟢 绿色 - 做多
    - BEARISH (下跌): 🔴 红色 - 做空
    - SIDEWAYS (震荡): ⚪ 灰色 - 观望
    """
    if not state.is_ready:
        raise HTTPException(status_code=503, detail="服务正在初始化，请稍后重试")
    
    # 确保有最新数据
    if symbol not in state.kline_cache:
        await update_kline_cache(symbol)
    
    result = await get_current_regime(symbol)
    
    if result is None:
        raise HTTPException(status_code=500, detail="无法获取行情数据")
    
    return RegimeResponse(**result)


@app.get("/api/regime/history", response_model=List[RegimeHistoryItem])
async def get_regime_history(
    symbol: str = Query(default="BTC-USDT-SWAP", description="交易对"),
    limit: int = Query(default=100, ge=1, le=500, description="返回数量"),
):
    """获取行情历史"""
    filtered = [
        RegimeHistoryItem(
            timestamp=h["timestamp"],
            regime=h["regime"],
            regime_cn=h["regime_cn"],
            direction=h["direction"],
            confidence=h["confidence"],
        )
        for h in state.regime_history
        if h.get("symbol") == symbol
    ]
    
    return filtered[-limit:]


@app.post("/api/regime/train")
async def trigger_training(background_tasks: BackgroundTasks, symbol: str = Query(default="BTC-USDT-SWAP")):
    """触发某个币种的模型重新训练 (默认 BTC-USDT-SWAP)"""
    logger.info(f"触发模型重新训练: {symbol}")
    
    async def retrain(sym: str):
        try:
            df = await fetch_historical_klines(sym, "5m", days=180)
            if df is None:
                logger.error(f"无法获取训练数据: {sym}")
                return
            
            featured_df = compute_features(df, "5m")
            model = RegimeModel(n_states=5)
            success = model.train(featured_df, get_feature_columns("5m"), "5m")
            
            if success:
                # 保存到专属目录
                from pathlib import Path
                MODEL_BASE = Path(__file__).parent / "models" / sym
                model.save(MODEL_BASE)
                state.models[sym] = model
                state.is_ready = True
                logger.info(f"模型重新训练完成: {sym}")
        except Exception as e:
            logger.error(f"重新训练失败 {sym}: {e}")
    
    background_tasks.add_task(retrain, symbol)
    return {"message": f"训练任务已启动: {symbol}"}


@app.get("/api/regime/info")
async def get_all_regime_info():
    """获取所有行情类型信息"""
    return {
        "regimes": [
            {
                "name": name,
                "name_cn": REGIME_CN_NAMES.get(name, name),
                "color": REGIME_COLORS.get(name, "#64748B"),
            }
            for name in REGIME_CN_NAMES.keys()
        ]
    }


@app.get("/api/regime/batch")
async def get_regime_batch(
    symbol: str = Query(default="BTC-USDT-SWAP", description="交易对"),
    limit: int = Query(default=500, ge=50, le=2000, description="K线数量"),
    timeframe: str = Query(default="5m", description="K线周期 (1m/5m/10m/15m/30m/1h/4h)"),
    startTime: Optional[int] = Query(default=None, description="开始时间戳 (Unix 秒)"),
    endTime: Optional[int] = Query(default=None, description="结束时间戳 (Unix 秒)"),
):
    """
    批量获取历史 K 线的行情状态
    
    数据来源优先级:
    1. 行情缓存 (regime_cache SQLite)
    2. K 线 SQLite (与 Node.js 共享) + 实时计算
    3. OKX API (备用)
    
    支持 startTime/endTime 参数过滤时间范围
    """
    # 确保对应币种模型已加载
    model = state.models.get(symbol)
    if not model:
        # 尝试按需加载
        try:
            from pathlib import Path
            candidate = Path(__file__).parent / "models" / symbol
            temp = RegimeModel(n_states=5)
            if temp.load(candidate):
                state.models[symbol] = temp
                model = temp
            else:
                raise HTTPException(status_code=503, detail=f"模型未加载: {symbol}")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=503, detail=f"模型未加载: {symbol}")
    
    # 规范化时间周期
    tf = timeframe.lower()
    
    try:
        # 1. 先从行情缓存读取
        cached_results = regime_cache.get_regimes(
            symbol, tf, limit=limit,
            start_time=startTime,
            end_time=endTime,
        )
        
        if len(cached_results) >= limit:
            logger.debug(f"从缓存读取 {symbol} {tf} 行情 {len(cached_results)} 条")
            return {
                "symbol": symbol,
                "timeframe": timeframe,
                "count": len(cached_results),
                "regimes": cached_results,
                "source": "cache",
            }
        
        # 2. 缓存不足，需要计算
        logger.info(f"缓存不足 ({len(cached_results)}/{limit})，开始计算 {symbol} {tf} 行情...")
        
        df = None
        data_source = "unknown"
        
        # 2.1 优先从 SQLite 获取 K 线数据 (与 Node.js 共享同一个数据库)
        if check_sqlite_available():
            logger.info(f"从 SQLite 读取 {symbol} {tf} K 线 (startTime={startTime}, endTime={endTime})...")
            df = fetch_klines_aggregated(
                symbol=symbol,
                timeframe=tf,
                limit=limit + 100,
                start_time=startTime,
                end_time=endTime,
            )
            if df is not None and len(df) >= 50:
                data_source = "sqlite"
                logger.info(f"SQLite 获取成功: {len(df)} 条")
        
        # 2.2 SQLite 不可用或数据不足，只有当不是历史数据请求时才 fallback 到 OKX API
        # 注意：OKX API 只能获取最近的数据，无法获取指定历史时间段的数据
        if df is None or len(df) < 50:
            # 检查是否是历史数据请求（startTime 在很久之前）
            is_historical_request = startTime and startTime < (int(datetime.utcnow().timestamp()) - 86400 * 7)
            
            if is_historical_request:
                logger.warning(f"SQLite 没有足够的历史数据 (startTime={startTime})，无法从 OKX API 补充历史数据")
                # 返回缓存中有的部分数据
                if cached_results:
                    return {
                        "symbol": symbol,
                        "timeframe": timeframe,
                        "count": len(cached_results),
                        "regimes": cached_results,
                        "source": "cache_partial",
                    }
            else:
                logger.info(f"SQLite 数据不足，fallback 到 OKX API...")
                
                # 处理 10m 周期 (OKX 不支持，需要从 5m 聚合)
                if tf == "10m":
                    actual_tf = "5m"
                    actual_limit = limit * 2
                else:
                    actual_tf = tf
                    actual_limit = limit
                
                # 计算需要多少天的数据
                bars_per_day = {
                    "1m": 1440, "5m": 288, "10m": 144,
                    "15m": 96, "30m": 48, "1h": 24, "4h": 6,
                }
                needed_bars = actual_limit + 100
                daily_bars = bars_per_day.get(actual_tf, 288)
                needed_days = max(3, (needed_bars // daily_bars) + 1)
                
                if actual_limit <= 300:
                    df = await fetch_okx_klines(symbol, actual_tf, limit=actual_limit + 100)
                else:
                    df = await fetch_historical_klines(symbol, actual_tf, days=needed_days)
                
                if df is not None and len(df) >= 50:
                    data_source = "okx_api"
                    # 如果是 10m 周期，从 5m 聚合
                    if tf == "10m":
                        df = aggregate_to_10m(df)
        
        # 3. 检查数据是否足够
        if df is None or len(df) < 50:
            if cached_results:
                return {
                    "symbol": symbol,
                    "timeframe": timeframe,
                    "count": len(cached_results),
                    "regimes": cached_results,
                    "source": "cache_partial",
                }
            raise HTTPException(status_code=500, detail="获取 K 线数据失败")
        
        # 4. 批量预测（使用对应币种模型）
        results = model.predict_batch(df, "5m")
        
        if not results:
            if cached_results:
                return {
                    "symbol": symbol,
                    "timeframe": timeframe,
                    "count": len(cached_results),
                    "regimes": cached_results,
                    "source": "cache_partial",
                }
            raise HTTPException(status_code=500, detail="行情预测失败")
        
        # 5. 存入缓存
        regime_cache.save_regimes(symbol, tf, results)
        logger.info(f"计算并缓存 {symbol} {tf} 行情 {len(results)} 条 (来源: {data_source})")
        
        # 只返回请求的数量
        if len(results) > limit:
            results = results[-limit:]
        
        return {
            "symbol": symbol,
            "timeframe": timeframe,
            "count": len(results),
            "regimes": results,
            "source": f"computed_{data_source}",
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"批量行情预测失败: {e}")
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/regime/cache/stats")
async def get_cache_stats():
    """获取行情缓存统计信息"""
    return regime_cache.get_cache_stats()


@app.post("/api/regime/cache/clear")
async def clear_cache(
    symbol: Optional[str] = Query(default=None),
    timeframe: Optional[str] = Query(default=None),
):
    """清除行情缓存"""
    deleted = regime_cache.clear_cache(symbol, timeframe)
    return {"deleted": deleted}


@app.post("/api/regime/fill-gaps")
async def fill_gaps_api(
    background_tasks: BackgroundTasks,
    symbol: Optional[str] = Query(default=None, description="币种 (不填则补缺所有)"),
):
    """
    手动触发智能补缺
    
    检测并填补最近 7 天内的数据缺口
    """
    async def do_fill(sym: Optional[str]):
        if sym:
            await fill_regime_gaps(sym, max_gaps=20)
        else:
            await fill_regime_gaps_all()
    
    background_tasks.add_task(do_fill, symbol)
    return {"message": f"补缺任务已启动: {symbol or '所有币种'}"}


@app.post("/api/regime/precompute")
async def precompute_history(
    background_tasks: BackgroundTasks,
    symbol: str = Query(default="BTC-USDT-SWAP"),
    timeframe: str = Query(default="5m"),
    days: int = Query(default=30, ge=1, le=180, description="计算多少天的历史数据"),
):
    """
    预计算历史行情数据
    
    从 SQLite 读取历史 K 线，计算行情状态，存入缓存
    这是一个后台任务，立即返回
    """
    model = state.models.get(symbol)
    if not model:
        raise HTTPException(status_code=503, detail=f"模型未加载: {symbol}")
    
    async def do_precompute(sym: str, tf: str, num_days: int):
        """后台预计算任务"""
        import time
        start_time = time.time()
        
        try:
            logger.info(f"开始预计算 {sym} {tf} 历史行情 (最近 {num_days} 天)...")
            
            # 计算时间范围
            now = int(datetime.utcnow().timestamp())
            start_ts = now - num_days * 86400
            
            # 计算需要多少 K 线
            tf_seconds = {
                "1m": 60, "5m": 300, "10m": 600,
                "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400,
            }
            seconds_per_bar = tf_seconds.get(tf.lower(), 300)
            total_bars = (num_days * 86400) // seconds_per_bar
            
            # 分块处理（每块 500 条 K 线）
            chunk_size = 500
            processed = 0
            saved_total = 0
            
            model = state.models.get(sym)
            if not model:
                logger.error(f"模型未加载: {sym}")
                return
            
            # 从最早的时间开始，逐块处理
            current_start = start_ts
            
            while current_start < now:
                chunk_end = min(current_start + chunk_size * seconds_per_bar, now)
                
                # 从 SQLite 获取 K 线
                df = fetch_klines_aggregated(
                    symbol=sym,
                    timeframe=tf.lower(),
                    limit=chunk_size + 200,  # 多取一些用于特征计算
                    start_time=current_start,
                    end_time=chunk_end,
                )
                
                if df is not None and len(df) >= 50:
                    # 批量预测
                    results = model.predict_batch(df, "5m")
                    
                    if results:
                        # 存入缓存
                        saved = regime_cache.save_regimes(sym, tf.lower(), results)
                        saved_total += saved
                
                processed += chunk_size
                current_start = chunk_end
                
                if processed % 2000 == 0:
                    logger.info(f"预计算进度: {sym} {tf} - {processed}/{total_bars} ({100*processed/total_bars:.1f}%)")
            
            elapsed = time.time() - start_time
            logger.info(f"预计算完成: {sym} {tf}，保存 {saved_total} 条，耗时 {elapsed:.1f}s")
            
        except Exception as e:
            logger.error(f"预计算失败: {e}")
            import traceback
            traceback.print_exc()
    
    background_tasks.add_task(do_precompute, symbol, timeframe, days)
    return {"message": f"预计算任务已启动: {symbol} {timeframe} (最近 {days} 天)"}


def aggregate_to_10m(df: pd.DataFrame) -> pd.DataFrame:
    """
    将 5m K线聚合为 10m K线
    """
    if df is None or len(df) < 2:
        return df
    
    # 确保 timestamp 是 datetime 类型
    if not pd.api.types.is_datetime64_any_dtype(df['timestamp']):
        df['timestamp'] = pd.to_datetime(df['timestamp'])
    
    # 设置 timestamp 为索引
    df = df.set_index('timestamp')
    
    # 按 10 分钟重采样
    agg_dict = {
        'open': 'first',
        'high': 'max',
        'low': 'min',
        'close': 'last',
        'volume': 'sum',
    }
    
    df_10m = df.resample('10min', label='left', closed='left').agg(agg_dict)
    df_10m = df_10m.dropna().reset_index()
    
    logger.info(f"聚合 10m K线: {len(df)} -> {len(df_10m)} 条")
    return df_10m


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=3010)
