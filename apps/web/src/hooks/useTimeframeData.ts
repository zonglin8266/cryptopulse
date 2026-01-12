'use client';

import { useEffect, useCallback } from 'react';
import { useMarketStore } from '@/stores/marketStore';
import type { Candle } from '@/types';

// 时间周期转换为 Binance 格式
const timeframeToBinanceInterval: Record<string, string> = {
  '1m': '1m',
  '5m': '5m',
  '10m': '15m', // Binance 没有 10m，用 15m 替代显示
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '4h': '4h',
  '1d': '1d',
};

// 从 Binance 获取 K 线数据
async function fetchKlinesFromBinance(symbol: string, interval: string, limit = 500): Promise<Candle[]> {
  try {
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    const res = await fetch(url);
    const data = await res.json();
    
    if (!Array.isArray(data)) {
      console.error('Invalid response from Binance:', data);
      return [];
    }
    
    return data.map((k: any[]) => ({
      time: Math.floor(k[0] / 1000),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));
  } catch (error) {
    console.error('Failed to fetch klines from Binance:', error);
    return [];
  }
}

/**
 * 处理时间周期数据加载
 */
export function useTimeframeData() {
  const { 
    timeframe, 
    symbol, 
    klinesCache, 
    setKlines,
    setKlinesForTimeframe,
  } = useMarketStore();

  // 加载指定时间周期的数据
  const loadTimeframeData = useCallback(async (tf: string, forceReload = false) => {
    // 检查缓存（非强制刷新时）
    if (!forceReload && klinesCache[tf]?.length > 0) {
      console.log(`📊 Using cached data for ${symbol} ${tf}`);
      setKlines(klinesCache[tf]);
      return;
    }

    // 从 Binance 获取
    console.log(`📊 Fetching ${symbol} ${tf} data from Binance...`);
    const binanceInterval = timeframeToBinanceInterval[tf] || tf;
    const klines = await fetchKlinesFromBinance(symbol, binanceInterval, 500);
    
    if (klines.length > 0) {
      console.log(`📊 Loaded ${klines.length} candles for ${symbol} ${tf}`);
      setKlinesForTimeframe(tf, klines);
      setKlines(klines);
    }
  }, [symbol, klinesCache, setKlines, setKlinesForTimeframe]);

  // 当时间周期或 symbol 变化时加载数据
  useEffect(() => {
    // symbol 变化时，klinesCache 已被清空，会自动从 Binance 加载
    loadTimeframeData(timeframe);
  }, [timeframe, symbol, loadTimeframeData]);

  return { loadTimeframeData };
}
