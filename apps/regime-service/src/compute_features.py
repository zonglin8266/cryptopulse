# src/compute_features.py
"""
技术指标特征计算模块
计算用于 HMM 行情识别的技术指标特征
使用纯 numpy/pandas 实现，无需外部 C 库
"""

import pandas as pd
import numpy as np
from typing import Optional, List, Tuple
from loguru import logger
import nolds
import ta

# 防止除零
EPS = 1e-12

# ============================================================
# 技术指标实现 (使用 ta 库 + nolds)
# ============================================================

def hurst_exponent(close: pd.Series, period: int = 30) -> pd.Series:
    """
    滚动 Hurst 指数估算 (使用 nolds 库 - 精确版本)
    
    H > 0.5: 趋势 (持久性)
    H < 0.5: 均值回归 (反持久性)
    H = 0.5: 随机游走
    """
    hurst = np.zeros(len(close))
    hurst[:] = np.nan
    
    if len(close) < period:
        return pd.Series(hurst, index=close.index)
        
    vals = close.values
    
    # 优化: 每 5 根 K 线计算一次，中间用线性插值
    # 这样可以加速 5 倍同时保持精度
    step = 5
    computed_indices = list(range(period, len(vals), step))
    computed_values = []
    
    for i in computed_indices:
        try:
            window = vals[i-period:i]
            h = nolds.hurst_rs(window)
            computed_values.append(h)
        except Exception:
            computed_values.append(0.5)
    
    # 填充计算点
    for idx, i in enumerate(computed_indices):
        hurst[i] = computed_values[idx]
    
    # 线性插值填充中间值
    result = pd.Series(hurst, index=close.index)
    result = result.interpolate(method='linear')
    
    # 限制范围
    result = result.clip(0.2, 0.9)
    
    return result

def cmf_indicator(high: pd.Series, low: pd.Series, close: pd.Series, volume: pd.Series, period: int = 20) -> pd.Series:
    """
    Chaikin Money Flow (资金流向)
    替代简单的 OFI
    """
    return ta.volume.ChaikinMoneyFlowIndicator(high, low, close, volume, window=period).chaikin_money_flow()

def compute_features(
    df: pd.DataFrame,
    timeframe: str = "5m",
    dropna: bool = True,
) -> pd.DataFrame:
    """
    计算 Sniper Regime 所需的特征 (v3.0)
    使用 ta 库和 nolds
    """
    result = df.copy()
    suffix = f"_{timeframe}"
    
    # 确保数据类型正确
    close = result["close"].astype(float)
    high = result["high"].astype(float)
    low = result["low"].astype(float)
    open_ = result["open"].astype(float)
    volume = result["volume"].astype(float)
    
    # 1. 赫斯特指数 (核心判据)
    # 注意: nolds 计算较慢，如果是大量历史数据，可能需要等待
    logger.info("正在计算 Hurst 指数 (可能较慢)...")
    result[f"hurst{suffix}"] = hurst_exponent(close, period=30)
    
    # 2. CMF 资金流 (核心判据)
    result[f"ofi{suffix}"] = cmf_indicator(high, low, close, volume, period=20)
    
    # 3. 效率系数 (Efficiency Ratio)
    # KAMA 包含 ER 计算，但 ta 库没有直接暴露 ER。手动计算 ER 比较简单且快。
    # ER = Change / Volatility
    change = abs(close - close.shift(10))
    volatility = abs(close.diff()).rolling(window=10).sum()
    result[f"er_10{suffix}"] = change / (volatility + EPS)
    
    # 4. 帕金森波动率 (Parkinson Volatility)
    # 保持原有实现，简单有效
    log_hl = np.log(high / (low + EPS))
    mean_sq = (log_hl ** 2).rolling(window=14).mean()
    result[f"parkinson_vol{suffix}"] = np.sqrt(mean_sq / (4 * np.log(2)))
    
    # 5. KAMA (均值回归基准)
    kama = ta.momentum.KAMAIndicator(close, window=10, pow1=2, pow2=30).kama()
    result[f"kama_diff{suffix}"] = (close - kama) / (kama + EPS) * 100
    
    # 6. 基础特征 (使用 ta 库)
    adx_ind = ta.trend.ADXIndicator(high, low, close, window=14)
    result[f"adx{suffix}"] = adx_ind.adx()
    
    atr_ind = ta.volatility.AverageTrueRange(high, low, close, window=14)
    atr_val = atr_ind.average_true_range()
    result[f"atr_norm{suffix}"] = atr_val / (close + EPS)
    
    result[f"rsi_14{suffix}"] = ta.momentum.RSIIndicator(close, window=14).rsi()
    
    result[f"mom_6{suffix}"] = (close / close.shift(6) - 1) * 100
    result[f"mom_3{suffix}"] = (close / close.shift(3) - 1) * 100
    
    # 当根K线真实波幅占比
    tr_current = high - low
    result[f"tr_instant{suffix}"] = tr_current / (atr_val + EPS)
    
    # 兼容性字段
    result[f"log_ret_1{suffix}"] = np.log(close / close.shift(1) + EPS)
    vol_mean = volume.rolling(window=50, min_periods=1).mean()
    vol_std = volume.rolling(window=50, min_periods=1).std().replace(0, EPS)
    result[f"volume_zscore_50{suffix}"] = (volume - vol_mean) / vol_std
    
    # 删除 NaN
    if dropna:
        result = result.dropna().reset_index(drop=True)
    
    logger.info(f"特征计算完成 (v3.0 Sniper)，共 {len(result)} 行")
    return result


def get_feature_columns(timeframe: str = "5m") -> List[str]:
    """获取特征列名列表 (v3.0)"""
    suffix = f"_{timeframe}"
    return [
        f"hurst{suffix}",
        f"ofi{suffix}",
        f"er_10{suffix}",
        f"parkinson_vol{suffix}",
        f"mom_6{suffix}",
        f"adx{suffix}",
        f"atr_norm{suffix}",
        f"rsi_14{suffix}",         # 超买超卖
    ]

def get_display_features(timeframe: str = "5m") -> List[str]:
    """获取用于显示的关键特征列"""
    suffix = f"_{timeframe}"
    return [
        f"er_10{suffix}",
        f"parkinson_vol{suffix}",
        f"mom_6{suffix}",
        f"adx{suffix}",
    ]


def compute_quick_features(
    df: pd.DataFrame,
    timeframe: str = "5m",
) -> dict:
    """
    快速计算最新一条数据的特征值（用于实时推理）
    
    Args:
        df: 最近 100 条 K 线数据
        timeframe: 时间帧
        
    Returns:
        特征字典 (包含新增的快速响应特征)
    """
    if len(df) < 50:
        logger.warning(f"数据不足，需要至少 50 条，当前 {len(df)} 条")
        return {}
    
    # 计算特征
    featured_df = compute_features(df, timeframe, dropna=False)
    
    if featured_df.empty:
        return {}
    
    # 获取最后一行
    last_row = featured_df.iloc[-1]
    suffix = f"_{timeframe}"
    
    return {
        # Sniper v3.0 特征
        "hurst": float(last_row.get(f"hurst{suffix}", 0.5)),
        "ofi": float(last_row.get(f"ofi{suffix}", 0)),
        "er_10": float(last_row.get(f"er_10{suffix}", 0)),
        "parkinson_vol": float(last_row.get(f"parkinson_vol{suffix}", 0)),
        "kama_diff": float(last_row.get(f"kama_diff{suffix}", 0)),
        
        # 兼容旧特征
        "atr_norm": float(last_row.get(f"atr_norm{suffix}", 0)),
        "adx": float(last_row.get(f"adx{suffix}", 0)),
        "rsi": float(last_row.get(f"rsi_14{suffix}", 50)),
        "bb_width": float(last_row.get(f"bb_width{suffix}", 0)),
        "ema_ratio": float(last_row.get(f"ema_ratio_9_21{suffix}", 1)),
        "macd_hist": float(last_row.get(f"macd_hist{suffix}", 0)),
        "log_ret": float(last_row.get(f"log_ret_1{suffix}", 0)),
        "volume_zscore": float(last_row.get(f"volume_zscore_50{suffix}", 0)),
        "mom_3": float(last_row.get(f"mom_3{suffix}", 0)),
        "mom_6": float(last_row.get(f"mom_6{suffix}", 0)),
        "tr_instant": float(last_row.get(f"tr_instant{suffix}", 1)),
    }


if __name__ == "__main__":
    # 测试
    import asyncio
    from data_fetcher import fetch_okx_klines
    
    async def test():
        df = await fetch_okx_klines("BTC-USDT-SWAP", "5m", 200)
        if df is not None:
            featured = compute_features(df, "5m")
            print(featured.head())
            print(f"\nFeature columns: {get_feature_columns('5m')}")
            
            quick = compute_quick_features(df, "5m")
            print(f"\nQuick features: {quick}")
    
    asyncio.run(test())
