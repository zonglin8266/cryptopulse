'use client';

import { useEffect } from 'react';
import { useSocket } from './useSocket';
import { useCandleCountdown } from './useCandleCountdown';
import { useTimeframeData } from './useTimeframeData';
import { useMarketStore } from '@/stores/marketStore';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

/** 信号历史 REST 兜底: signalHistory 只靠 socket 一次性 init 灌入,
 *  页面切走期间断线重连 / init 载荷为空时列表会一直空着 —
 *  挂载时与页面重新可见时若发现为空, 从 REST 补拉。 */
function useSignalHistoryRefill() {
  const setSignalHistory = useMarketStore((s) => s.setSignalHistory);

  useEffect(() => {
    let cancelled = false;
    const refill = async () => {
      if (useMarketStore.getState().signalHistory.length > 0) return;
      try {
        const lists = await Promise.all(
          ['BTCUSDT', 'ETHUSDT'].map((sym) =>
            fetch(`${API_URL}/api/signals/history?symbol=${sym}&limit=500`)
              .then((r) => r.json())
              .then((d) => d.signals || [])
              .catch(() => [])
          )
        );
        const merged = lists.flat().sort((a, b) => (b.time || 0) - (a.time || 0));
        // 二次确认仍为空才写入, 避免覆盖期间到达的 socket init 数据
        if (!cancelled && merged.length > 0 &&
            useMarketStore.getState().signalHistory.length === 0) {
          setSignalHistory(
            merged.map((s) => ({
              ...s,
              result: s.result || 'pending',
              executed: s.aiApproved === true,
            }))
          );
          console.log(`📊 REST 兜底补拉 ${merged.length} 条信号历史`);
        }
      } catch {
        /* 静默: socket 恢复后自会灌入 */
      }
    };
    refill();
    const onVisible = () => {
      if (document.visibilityState === 'visible') refill();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [setSignalHistory]);
}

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

  // 信号历史空列表自愈
  useSignalHistoryRefill();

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
