'use client';

import { useMarketStore } from '@/stores/marketStore';
import { timeframeMap, type Timeframe } from '@/lib/utils';
import { cn } from '@/lib/utils';

// 所有支持的时间周期
const timeframes: Timeframe[] = ['1m', '5m', '10m', '15m', '30m', '1h', '4h', '1d'];

export function TimeframeSelector() {
  const { timeframe, switchTimeframe, klinesCache } = useMarketStore();

  const handleTimeframeChange = (tf: Timeframe) => {
    switchTimeframe(tf);
  };

  return (
    <div className="flex items-center gap-1 p-1 bg-muted rounded-lg border border-border">
      {timeframes.map((tf) => {
        const isActive = timeframe === tf;
        const hasCachedData = (klinesCache[tf]?.length || 0) > 0;
        
        return (
          <button
            key={tf}
            onClick={() => handleTimeframeChange(tf)}
            className={cn(
              'px-2.5 py-1.5 text-xs font-medium rounded-md transition-all duration-150',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              isActive
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground hover:bg-card/50'
            )}
          >
            {timeframeMap[tf].label}
            {hasCachedData && !isActive && (
              <span className="ml-1 w-1 h-1 rounded-full bg-bull inline-block" />
            )}
          </button>
        );
      })}
    </div>
  );
}
