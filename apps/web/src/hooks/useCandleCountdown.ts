'use client';

import { useEffect, useRef } from 'react';
import { useMarketStore } from '@/stores/marketStore';
import { timeframeMap } from '@/lib/utils';

/**
 * K线倒计时 Hook
 * 根据当前时间周期计算距离下根K线的剩余秒数
 */
export function useCandleCountdown() {
  const timeframe = useMarketStore((s) => s.timeframe);
  const setCandleCountdown = useMarketStore((s) => s.setCandleCountdown);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const periodSeconds = timeframeMap[timeframe]?.seconds ?? 60;

    const updateCountdown = () => {
      const now = Date.now();
      const currentPeriodStart = Math.floor(now / (periodSeconds * 1000)) * periodSeconds * 1000;
      const nextPeriodStart = currentPeriodStart + periodSeconds * 1000;
      const remainingMs = nextPeriodStart - now;
      const remainingSeconds = Math.max(0, Math.ceil(remainingMs / 1000));

      setCandleCountdown(remainingSeconds);
    };

    // 立即更新一次
    updateCountdown();

    // 每秒更新
    intervalRef.current = setInterval(updateCountdown, 1000);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [timeframe, setCandleCountdown]);
}
