'use client';

import { useMarketStore } from '@/stores/marketStore';
import { formatCountdown, cn } from '@/lib/utils';
import { Clock } from 'lucide-react';

export function CandleCountdown() {
  const countdown = useMarketStore((s) => s.candleCountdown);

  // 紧急状态判断
  const isUrgent = countdown <= 10;
  const isWarning = countdown <= 30 && countdown > 10;
  const isCritical = countdown <= 3;

  return (
    <div
      className={cn(
        'flex items-center gap-2 px-3 py-1.5 rounded-md',
        'font-mono text-sm font-medium',
        'transition-all duration-fast',
        // 正常状态
        !isWarning && !isUrgent && 'bg-muted text-foreground',
        // 警告状态 (30s)
        isWarning && 'bg-warning/10 text-warning border border-warning/20',
        // 紧急状态 (10s)
        isUrgent && !isCritical && 'bg-bear-muted text-bear border border-bear/30 animate-urgent-pulse',
        // 临界状态 (3s)
        isCritical && 'bg-bear text-white animate-countdown-blink'
      )}
      role="timer"
      aria-live="polite"
      aria-label={`下根K线倒计时: ${countdown}秒`}
    >
      <Clock className={cn('h-4 w-4', isUrgent && 'animate-spin')} />
      <span className="font-data tabular-nums">
        {formatCountdown(countdown)}
      </span>
    </div>
  );
}
