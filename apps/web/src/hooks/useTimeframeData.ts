'use client';

import { useEffect, useCallback } from 'react';
import { useMarketStore } from '@/stores/marketStore';
import type { Candle } from '@/types';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// 从后端 API 获取 K 线数据
async function fetchKlinesFromBackend(symbol: string, timeframe: string, limit = 500): Promise<Candle[]> {
  try {
    const url = `${API_URL}/api/history?symbol=${symbol}&timeframe=${timeframe}&limit=${limit}`;
    const res = await fetch(url);
    const data = await res.json();
    
    if (!Array.isArray(data.klines)) {
      console.error('Invalid response from backend:', data);
      return [];
    }
    
    return data.klines;
  } catch (error) {
    console.error('Failed to fetch klines from backend:', error);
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

    // 从后端 API 获取
    console.log(`📊 Fetching ${symbol} ${tf} data from backend...`);
    const klines = await fetchKlinesFromBackend(symbol, tf, 500);
    
    if (klines.length > 0) {
      console.log(`📊 Loaded ${klines.length} candles for ${symbol} ${tf}`);
      setKlinesForTimeframe(tf, klines);
      setKlines(klines);
    }
  }, [symbol, klinesCache, setKlines, setKlinesForTimeframe]);

  // 当时间周期或 symbol 变化时加载数据
  useEffect(() => {
    loadTimeframeData(timeframe);
  }, [timeframe, symbol, loadTimeframeData]);

  return { loadTimeframeData };
}
