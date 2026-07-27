'use client';

import { ChartToolbar } from './ChartToolbar';
import { KlineChart } from './KlineChart';
import { CVDChart } from './CVDChart';
import { useMarketStore } from '@/stores/marketStore';
import { SkeletonChart } from '@/components/ui';
import { formatCompactNumber, cn } from '@/lib/utils';

export function ChartContainer() {
  const klines = useMarketStore((s) => s.klines);
  const currentCvd = useMarketStore((s) => s.currentCvd);
  const isConnected = useMarketStore((s) => s.isConnected);

  const isLoading = klines.length === 0;

  return (
    <div className="h-full flex flex-col">
      {/* 工具栏 - 固定高度 48px */}
      <div className="h-12 flex-shrink-0">
        <ChartToolbar />
      </div>

      {/* K线图 - 70% */}
      <div className="flex-[7] min-h-0">
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center">
            <SkeletonChart className="w-full h-full p-4" />
          </div>
        ) : (
          <KlineChart />
        )}
      </div>

      {/* 分隔线 + CVD 标签 - 32px */}
      <div className="h-8 flex-shrink-0 flex items-center justify-between px-4 border-t border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">CVD</span>
          <span className="text-xs text-muted-foreground">|</span>
          <span className="text-xs text-muted-foreground">
            累计: {formatCompactNumber(currentCvd.cumulative)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-bull" />
            <span className="text-xs text-muted-foreground">买入</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-bear" />
            <span className="text-xs text-muted-foreground">卖出</span>
          </div>
        </div>
      </div>

      {/* CVD 图 - 30% */}
      <div className="flex-[3] min-h-0">
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center">
            <SkeletonChart className="w-full h-full p-4" />
          </div>
        ) : (
          <CVDChart />
        )}
      </div>

      {/* 连接状态提示 */}
      {!isConnected && !isLoading && (
        <div className="absolute inset-0 bg-background/80 backdrop-blur-sm flex items-center justify-center z-10">
          <div className="text-center">
            <div className="animate-spin w-8 h-8 border-2 border-accent border-t-transparent rounded-full mx-auto mb-3" />
            <p className="text-sm text-muted-foreground">正在连接实时数据...</p>
          </div>
        </div>
      )}
    </div>
  );
}
