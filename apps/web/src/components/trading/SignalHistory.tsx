'use client';

import { useMarketStore } from '@/stores/marketStore';
import { signalTypeMap, formatPrice, formatTime, cn } from '@/lib/utils';
import { ArrowUp, ArrowDown, Minus, Clock, CheckCircle, XCircle, Timer, Ban } from 'lucide-react';
import type { Signal } from '@/types';

// 信号图标映射
const signalIcons = {
  STRONG_CALL: ArrowUp,
  CALL: ArrowUp,
  NEUTRAL: Minus,
  PUT: ArrowDown,
  STRONG_PUT: ArrowDown,
};

// 结果图标和颜色
const resultConfig = {
  pending: { icon: Timer, color: 'text-muted-foreground', bg: 'bg-muted', label: '等待中' },
  win: { icon: CheckCircle, color: 'text-bull', bg: 'bg-bull-muted', label: '盈利' },
  loss: { icon: XCircle, color: 'text-bear', bg: 'bg-bear-muted', label: '亏损' },
  expired: { icon: Ban, color: 'text-neutral', bg: 'bg-muted', label: '已过期' },
};

interface SignalHistoryItemProps {
  signal: Signal;
}

function SignalHistoryItem({ signal }: SignalHistoryItemProps) {
  const config = signalTypeMap[signal.type];
  const Icon = signalIcons[signal.type];
  const isBullish = signal.type.includes('CALL');
  const isBearish = signal.type.includes('PUT');
  
  const result = signal.result || 'pending';
  const ResultIcon = resultConfig[result].icon;
  
  // 获取持续时间
  const duration = signal.duration || '10m';

  return (
    <div
      className={cn(
        'p-3 rounded-lg',
        'bg-muted/30 hover:bg-muted/50 transition-colors cursor-pointer',
        'border-l-2',
        // 根据结果改变边框颜色
        result === 'win' && 'border-l-bull',
        result === 'loss' && 'border-l-bear',
        result === 'pending' && isBullish && 'border-l-bull/50',
        result === 'pending' && isBearish && 'border-l-bear/50',
        result === 'pending' && !isBullish && !isBearish && 'border-l-neutral',
        result === 'expired' && 'border-l-neutral opacity-60'
      )}
    >
      {/* 上半部: 信号信息 */}
      <div className="flex items-center gap-3">
        {/* 信号方向图标 */}
        <div
          className={cn(
            'w-8 h-8 rounded flex items-center justify-center flex-shrink-0',
            isBullish && 'bg-bull-muted',
            isBearish && 'bg-bear-muted',
            !isBullish && !isBearish && 'bg-muted'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4',
              isBullish && 'text-bull',
              isBearish && 'text-bear',
              !isBullish && !isBearish && 'text-neutral'
            )}
          />
        </div>

        {/* 信息 */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  'text-sm font-medium',
                  isBullish && 'text-bull',
                  isBearish && 'text-bear'
                )}
              >
                {config.label}
              </span>
              {/* 持续时间标签 */}
              <span className={cn(
                'text-xs px-1.5 py-0.5 rounded',
                duration === '30m' ? 'bg-accent/10 text-accent' : 'bg-muted text-muted-foreground'
              )}>
                {duration === '30m' ? '30分钟' : '10分钟'}
              </span>
            </div>
            <span className="font-mono text-sm tabular-nums text-muted-foreground">
              {formatPrice(signal.price)}
            </span>
          </div>
          <div className="flex items-center justify-between mt-1">
            <div className="flex items-center gap-1.5">
              <Clock className="h-3 w-3 text-muted-foreground" />
              <span className="text-xs text-muted-foreground">
                {formatTime(signal.time)}
              </span>
              <span className="text-xs text-muted-foreground">•</span>
              <span className="text-xs text-muted-foreground">
                {(signal.confidence * 100).toFixed(0)}%
              </span>
              {/* AI 批准状态 */}
              {signal.aiApproved !== undefined && (
                <>
                  <span className="text-xs text-muted-foreground">•</span>
                  <span className={cn(
                    'text-xs',
                    signal.aiApproved ? 'text-bull' : 'text-bear'
                  )}>
                    AI {signal.aiApproved ? '✅' : '❌'}
                  </span>
                </>
              )}
            </div>
            {/* 结果标签 */}
            <div className={cn(
              'flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium',
              resultConfig[result].bg,
              resultConfig[result].color
            )}>
              <ResultIcon className="h-3 w-3" />
              <span>{resultConfig[result].label}</span>
              {signal.pnl !== undefined && signal.pnl !== 0 && (
                <span className="font-mono">
                  ({signal.pnl > 0 ? '+' : ''}{signal.pnl.toFixed(2)}%)
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
      
      {/* AI 总结分析 (到期后) */}
      {signal.aiReview && (
        <div className="mt-2 pt-2 border-t border-border/50">
          <p className="text-xs text-muted-foreground">
            <span className="font-medium">AI 总结:</span> {signal.aiReview.summary || ''}
          </p>
        </div>
      )}
    </div>
  );
}

interface SignalHistoryProps {
  symbol?: string;
}

export function SignalHistory({ symbol }: SignalHistoryProps) {
  const allSignalHistory = useMarketStore((s) => s.signalHistory);
  const optionExpiry = useMarketStore((s) => s.optionExpiry);

  // 按 symbol 过滤
  const signalHistory = symbol 
    ? allSignalHistory.filter(s => s.symbol === symbol)
    : allSignalHistory;

  // 统计
  const wins = signalHistory.filter(s => s.result === 'win').length;
  const losses = signalHistory.filter(s => s.result === 'loss').length;
  const pending = signalHistory.filter(s => !s.result || s.result === 'pending').length;

  if (signalHistory.length === 0) {
    return (
      <div className="p-4">
        <h3 className="text-sm font-medium mb-3">信号历史</h3>
        <div className="text-center py-8">
          <p className="text-sm text-muted-foreground">暂无历史信号</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4">
      {/* 标题和统计 */}
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-medium">信号历史</h3>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-bull">{wins}盈</span>
          <span className="text-muted-foreground">/</span>
          <span className="text-bear">{losses}亏</span>
          <span className="text-muted-foreground">/</span>
          <span className="text-muted-foreground">{pending}待</span>
        </div>
      </div>

      {/* 到期时间提示 */}
      <div className="text-xs text-muted-foreground mb-3 bg-muted/30 rounded px-2 py-1">
        二元期权到期时间: <span className="text-accent font-medium">{optionExpiry} 分钟</span>
      </div>

      {/* 信号列表 - 可滚动 */}
      <div className="space-y-2 max-h-[400px] overflow-y-auto pr-1">
        {signalHistory.map((signal, index) => (
          <SignalHistoryItem key={`${signal.time}-${index}`} signal={signal} />
        ))}
      </div>
    </div>
  );
}
