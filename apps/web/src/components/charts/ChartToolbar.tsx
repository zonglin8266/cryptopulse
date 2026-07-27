'use client';

import { useMarketStore } from '@/stores/marketStore';
import { formatPrice, cn } from '@/lib/utils';
import { TrendingUp, TrendingDown } from 'lucide-react';

export function ChartToolbar() {
  const klines = useMarketStore((s) => s.klines);
  const symbol = useMarketStore((s) => s.symbol);

  // 获取最新价格和变化
  const lastCandle = klines[klines.length - 1];
  const prevCandle = klines[klines.length - 2];

  const currentPrice = lastCandle?.close ?? 0;
  const priceChange = lastCandle && prevCandle 
    ? ((lastCandle.close - prevCandle.close) / prevCandle.close) * 100 
    : 0;
  const isPositive = priceChange >= 0;

  return (
    <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-card/50">
      {/* 左侧: 交易对信息 */}
      <div className="flex items-center gap-4">
        {/* 交易对 */}
        <div className="flex items-center gap-2">
          <span className="text-lg font-semibold">{symbol}</span>
          <span className="text-xs text-muted-foreground">永续合约</span>
        </div>

        {/* 价格 */}
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'font-mono text-xl font-semibold tabular-nums',
              isPositive ? 'text-bull' : 'text-bear'
            )}
          >
            {formatPrice(currentPrice)}
          </span>
          
          {/* 价格变化 */}
          <div
            className={cn(
              'flex items-center gap-0.5 px-1.5 py-0.5 rounded text-xs font-medium',
              isPositive ? 'bg-bull-muted text-bull' : 'bg-bear-muted text-bear'
            )}
          >
            {isPositive ? (
              <TrendingUp className="h-3 w-3" />
            ) : (
              <TrendingDown className="h-3 w-3" />
            )}
            <span className="tabular-nums">
              {isPositive ? '+' : ''}{priceChange.toFixed(2)}%
            </span>
          </div>
        </div>
      </div>

    </div>
  );
}
