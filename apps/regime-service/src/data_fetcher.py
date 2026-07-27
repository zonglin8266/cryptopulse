# src/data_fetcher.py
"""
OKX K线数据获取模块
从 OKX API 获取 5m K线数据用于 HMM 行情识别
"""

import pandas as pd
import numpy as np
import httpx
import asyncio
from datetime import datetime, timedelta
from typing import Optional, List, Dict
from loguru import logger

# OKX API 配置
OKX_BASE_URL = "https://www.okx.com"
OKX_KLINE_ENDPOINT = "/api/v5/market/candles"

# 时间帧映射 (OKX 格式)
# 注意: OKX 使用大写的 H 表示小时
TIMEFRAME_MAP = {
    "1m": "1m",
    "5m": "5m",
    "10m": "5m",   # 10m 使用 5m 聚合
    "15m": "15m",
    "30m": "30m",
    "1h": "1H",    # 前端使用小写 h
    "1H": "1H",
    "4h": "4H",    # 前端使用小写 h
    "4H": "4H",
    "1D": "1D",
}


async def fetch_okx_klines(
    symbol: str = "BTC-USDT-SWAP",
    timeframe: str = "5m",
    limit: int = 300,
    start_time_ms: Optional[int] = None,
) -> Optional[pd.DataFrame]:
    """
    从 OKX 获取 K 线数据
    
    Args:
        symbol: 交易对，如 "BTC-USDT-SWAP"
        timeframe: 时间帧，如 "5m"
        limit: 返回数量，最大 300
        start_time_ms: 起始时间戳（毫秒）
        
    Returns:
        DataFrame with columns: [timestamp, open, high, low, close, volume]
    """
    try:
        params = {
            "instId": symbol,
            "bar": TIMEFRAME_MAP.get(timeframe, timeframe),
            "limit": str(min(limit, 300)),
        }
        
        if start_time_ms:
            params["after"] = str(start_time_ms)
        
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(
                f"{OKX_BASE_URL}{OKX_KLINE_ENDPOINT}",
                params=params,
            )
            response.raise_for_status()
            data = response.json()
        
        if data.get("code") != "0" or not data.get("data"):
            logger.warning(f"OKX API 返回错误: {data}")
            return None
        
        # OKX 返回格式: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
        rows = data["data"]
        df = pd.DataFrame(rows, columns=[
            "timestamp", "open", "high", "low", "close", 
            "volume", "volCcy", "volCcyQuote", "confirm"
        ])
        
        # 转换数据类型
        df["timestamp"] = pd.to_datetime(df["timestamp"].astype(int), unit="ms", utc=True)
        for col in ["open", "high", "low", "close", "volume"]:
            df[col] = pd.to_numeric(df[col], errors="coerce")
        
        # 只保留需要的列，按时间升序排列
        df = df[["timestamp", "open", "high", "low", "close", "volume"]]
        df = df.sort_values("timestamp").reset_index(drop=True)
        
        logger.info(f"获取 {symbol} {timeframe} K线 {len(df)} 条")
        return df
        
    except Exception as e:
        logger.error(f"获取 OKX K线失败: {e}")
        return None


async def fetch_historical_klines(
    symbol: str = "BTC-USDT-SWAP",
    timeframe: str = "5m",
    days: int = 200,
) -> Optional[pd.DataFrame]:
    """
    获取历史 K 线数据（多次请求拼接）
    
    Args:
        symbol: 交易对
        timeframe: 时间帧
        days: 历史天数
        
    Returns:
        完整的历史 K 线 DataFrame
    """
    all_data = []
    
    # 计算需要的 K 线数量
    minutes_per_bar = {
        "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1H": 60, "4H": 240, "1D": 1440
    }
    bars_per_day = 1440 // minutes_per_bar.get(timeframe, 5)
    total_bars = bars_per_day * days
    
    logger.info(f"开始获取 {days} 天历史数据，预计 {total_bars} 条 K 线")
    
    # 从最新开始，逐步往前获取
    end_time_ms = None
    fetched = 0
    
    while fetched < total_bars:
        df = await fetch_okx_klines(
            symbol=symbol,
            timeframe=timeframe,
            limit=300,
            start_time_ms=end_time_ms,
        )
        
        if df is None or df.empty:
            logger.warning("无法获取更多数据")
            break
        
        all_data.append(df)
        fetched += len(df)
        
        # 更新 end_time_ms 为最早的时间戳
        earliest_ts = df["timestamp"].min()
        end_time_ms = int(earliest_ts.timestamp() * 1000)
        
        logger.info(f"已获取 {fetched}/{total_bars} 条")
        
        # 避免请求过快
        await asyncio.sleep(0.2)
    
    if not all_data:
        return None
    
    # 合并所有数据
    result = pd.concat(all_data, ignore_index=True)
    result = result.drop_duplicates(subset=["timestamp"])
    result = result.sort_values("timestamp").reset_index(drop=True)
    
    logger.info(f"历史数据获取完成，共 {len(result)} 条")
    return result


def sync_fetch_klines(
    symbol: str = "BTC-USDT-SWAP",
    timeframe: str = "5m",
    limit: int = 300,
) -> Optional[pd.DataFrame]:
    """同步版本的 K 线获取（用于模型训练）"""
    return asyncio.run(fetch_okx_klines(symbol, timeframe, limit))


def sync_fetch_historical(
    symbol: str = "BTC-USDT-SWAP",
    timeframe: str = "5m",
    days: int = 200,
) -> Optional[pd.DataFrame]:
    """同步版本的历史数据获取（用于模型训练）"""
    return asyncio.run(fetch_historical_klines(symbol, timeframe, days))


if __name__ == "__main__":
    # 测试
    import asyncio
    
    async def test():
        df = await fetch_okx_klines("BTC-USDT-SWAP", "5m", 100)
        if df is not None:
            print(df.head())
            print(f"Total rows: {len(df)}")
    
    asyncio.run(test())
