'use client';

import { useMarketStore } from '@/stores/marketStore';
import { Progress } from '@/components/ui';
import { formatPrice, formatCompactNumber, cn } from '@/lib/utils';
import { Activity, BarChart3, TrendingUp, TrendingDown } from 'lucide-react';

interface MetricCardProps {
  label: string;
  value: string | number;
  icon: typeof Activity;
  status?: 'bull' | 'bear' | 'neutral';
  subValue?: string;
}

function MetricCard({ label, value, icon: Icon, status, subValue }: MetricCardProps) {
  return (
    <div className="bg-muted/50 rounded-lg p-3">
      <div className="flex items-center gap-2 mb-2">
        <Icon className="h-4 w-4 text-muted-foreground" />
        <span className="text-xs text-muted-foreground">{label}</span>
      </div>
      <div className="flex items-baseline gap-2">
        <span
          className={cn(
            'font-mono text-lg font-semibold tabular-nums',
            status === 'bull' && 'text-bull',
            status === 'bear' && 'text-bear',
            status === 'neutral' && 'text-muted-foreground'
          )}
        >
          {value}
        </span>
        {subValue && (
          <span className="text-xs text-muted-foreground">{subValue}</span>
        )}
      </div>
    </div>
  );
}

export function IndicatorPanel() {
  const rsi = useMarketStore((s) => s.rsi);
  const bollinger = useMarketStore((s) => s.bollinger);
  const currentCvd = useMarketStore((s) => s.currentCvd);
  const klines = useMarketStore((s) => s.klines);

  const lastCandle = klines[klines.length - 1];
  const currentPrice = lastCandle?.close ?? 0;

  // RSI 状态判断
  const rsiStatus = rsi !== null ? (rsi < 30 ? 'bull' : rsi > 70 ? 'bear' : 'neutral') : 'neutral';
  const rsiLabel = rsi !== null ? (rsi < 30 ? '超卖' : rsi > 70 ? '超买' : '中性') : '-';

  // 布林带状态
  const bbStatus =
    bollinger && currentPrice
      ? currentPrice < bollinger.lower
        ? 'bull'
        : currentPrice > bollinger.upper
        ? 'bear'
        : 'neutral'
      : 'neutral';

  // CVD 状态
  const cvdStatus = currentCvd.value > 0 ? 'bull' : currentCvd.value < 0 ? 'bear' : 'neutral';

  return (
    <div className="p-4 border-t border-border">
      <h3 className="text-sm font-medium mb-3">技术指标</h3>

      <div className="space-y-3">
        {/* RSI */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs text-muted-foreground">RSI (14)</span>
            <span
              className={cn(
                'text-xs font-medium',
                rsiStatus === 'bull' && 'text-bull',
                rsiStatus === 'bear' && 'text-bear'
              )}
            >
              {rsiLabel}
            </span>
          </div>
          <div className="relative">
            <Progress
              value={rsi ?? 50}
              variant={rsiStatus === 'bull' ? 'bull' : rsiStatus === 'bear' ? 'bear' : 'default'}
              size="sm"
            />
            <div className="flex justify-between mt-1">
              <span className="text-[10px] text-muted-foreground">30</span>
              <span className="text-xs font-mono font-medium tabular-nums">
                {rsi?.toFixed(1) ?? '-'}
              </span>
              <span className="text-[10px] text-muted-foreground">70</span>
            </div>
          </div>
        </div>

        {/* 布林带 */}
        {bollinger && (
          <div className="bg-muted/30 rounded-lg p-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs text-muted-foreground">布林带</span>
              <span
                className={cn(
                  'text-xs font-medium',
                  bbStatus === 'bull' && 'text-bull',
                  bbStatus === 'bear' && 'text-bear'
                )}
              >
                {bbStatus === 'bull'
                  ? '触及下轨'
                  : bbStatus === 'bear'
                  ? '触及上轨'
                  : '区间内'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div>
                <p className="text-[10px] text-muted-foreground">上轨</p>
                <p className="text-xs font-mono tabular-nums text-bear">
                  {formatPrice(bollinger.upper)}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-muted-foreground">中轨</p>
                <p className="text-xs font-mono tabular-nums">
                  {formatPrice(bollinger.middle)}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-muted-foreground">下轨</p>
                <p className="text-xs font-mono tabular-nums text-bull">
                  {formatPrice(bollinger.lower)}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* CVD 指标 */}
        <div className="grid grid-cols-2 gap-2">
          <MetricCard
            label="CVD 当前"
            value={formatCompactNumber(currentCvd.value)}
            icon={cvdStatus === 'bull' ? TrendingUp : TrendingDown}
            status={cvdStatus}
          />
          <MetricCard
            label="CVD 累计"
            value={formatCompactNumber(currentCvd.cumulative)}
            icon={BarChart3}
            status={currentCvd.cumulative > 0 ? 'bull' : 'bear'}
          />
        </div>
      </div>
    </div>
  );
}
