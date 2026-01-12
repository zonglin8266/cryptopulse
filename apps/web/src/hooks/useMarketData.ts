'use client';

import { useSocket } from './useSocket';
import { useCandleCountdown } from './useCandleCountdown';
import { useTimeframeData } from './useTimeframeData';
import { useMarketStore } from '@/stores/marketStore';

/**
 * 市场数据 Hook
 * 整合 Socket 连接、倒计时和时间周期数据
 */
export function useMarketData() {
  // 建立 Socket 连接
  useSocket();

  // 启动倒计时
  useCandleCountdown();

  // 处理时间周期数据加载
  useTimeframeData();

  // 返回常用数据
  const isConnected = useMarketStore((s) => s.isConnected);
  const symbol = useMarketStore((s) => s.symbol);
  const timeframe = useMarketStore((s) => s.timeframe);
  const klines = useMarketStore((s) => s.klines);
  const currentSignal = useMarketStore((s) => s.currentSignal);
  const marketRegime = useMarketStore((s) => s.marketRegime);
  const candleCountdown = useMarketStore((s) => s.candleCountdown);

  return {
    isConnected,
    symbol,
    timeframe,
    klines,
    currentSignal,
    marketRegime,
    candleCountdown,
    isLoading: !isConnected || klines.length === 0,
  };
}
