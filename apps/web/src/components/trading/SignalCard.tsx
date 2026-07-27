'use client';

import { useState, useEffect, useCallback } from 'react';
import { useMarketStore } from '@/stores/marketStore';
import { Card, Badge, Progress, Button } from '@/components/ui';
import { signalTypeMap, formatPrice, formatTime, cn } from '@/lib/utils';
import { ArrowUp, ArrowDown, Minus, Clock, Target, Zap, Timer, AlertCircle, Activity, TrendingUp, Calendar } from 'lucide-react';
import type { Signal } from '@/types';

// 信号图标映射
const signalIcons = {
  STRONG_CALL: ArrowUp,
  CALL: ArrowUp,
  NEUTRAL: Minus,
  PUT: ArrowDown,
  STRONG_PUT: ArrowDown,
};

// 信号显示有效期 (秒)
const SIGNAL_DISPLAY_DURATION = 30;

// 时段配置
const sessionConfig: Record<string, { label: string; color: string; bg: string }> = {
  asia: { label: '亚洲', color: 'text-yellow-600', bg: 'bg-yellow-500/10' },
  europe: { label: '欧洲', color: 'text-blue-600', bg: 'bg-blue-500/10' },
  us: { label: '美盘', color: 'text-purple-600', bg: 'bg-purple-500/10' },
  late: { label: '晚盘', color: 'text-gray-600', bg: 'bg-gray-500/10' },
  unknown: { label: '--', color: 'text-muted-foreground', bg: 'bg-muted' },
};

// v4.0 行情配置 - 简化为3种
const regimeConfig: Record<string, { label: string; color: string; bg: string }> = {
  BULLISH: { label: '看涨', color: 'text-bull', bg: 'bg-bull-muted' },
  BEARISH: { label: '看跌', color: 'text-bear', bg: 'bg-bear-muted' },
  SIDEWAYS: { label: '震荡', color: 'text-neutral', bg: 'bg-neutral/10' },
  unknown: { label: '--', color: 'text-muted-foreground', bg: 'bg-muted' },
};

interface SignalCardProps {
  signal?: Signal | null;
  symbol?: string;
}

export function SignalCard({ signal: propSignal, symbol }: SignalCardProps) {
  const storeSignal = useMarketStore((s) => s.currentSignal);
  const setCurrentSignal = useMarketStore((s) => s.setCurrentSignal);
  
  // 如果指定了 symbol，只显示该 symbol 的信号
  const filteredStoreSignal = storeSignal && (!symbol || storeSignal.symbol === symbol) ? storeSignal : null;
  const signal = propSignal ?? filteredStoreSignal;
  
  // 显示倒计时 (秒)
  const [displayCountdown, setDisplayCountdown] = useState(SIGNAL_DISPLAY_DURATION);
  // 是否过期 (超过30秒)
  const [isExpired, setIsExpired] = useState(false);
  
  // 计算倒计时
  useEffect(() => {
    if (!signal) {
      setDisplayCountdown(SIGNAL_DISPLAY_DURATION);
      setIsExpired(false);
      return;
    }
    
    const signalTime = signal.time;
    
    const updateCountdown = () => {
      const now = Date.now();
      const elapsed = Math.floor((now - signalTime) / 1000);
      const remaining = SIGNAL_DISPLAY_DURATION - elapsed;
      
      if (remaining <= 0) {
        setDisplayCountdown(0);
        setIsExpired(true);
        // 30秒后清除当前信号显示
        if (!propSignal) {
          setCurrentSignal(null);
        }
      } else {
        setDisplayCountdown(remaining);
        setIsExpired(false);
      }
    };
    
    // 立即更新一次
    updateCountdown();
    
    // 每秒更新
    const interval = setInterval(updateCountdown, 1000);
    
    return () => clearInterval(interval);
  }, [signal?.time, propSignal, setCurrentSignal]);

  if (!signal || isExpired) {
    return (
      <Card className="p-4">
        <div className="text-center py-8">
          <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mx-auto mb-3">
            <Target className="h-6 w-6 text-muted-foreground" />
          </div>
          <p className="text-sm text-muted-foreground">等待信号生成...</p>
        </div>
      </Card>
    );
  }

  const config = signalTypeMap[signal.type];
  const Icon = signalIcons[signal.type];
  const isBullish = signal.type.includes('CALL');
  const isBearish = signal.type.includes('PUT');
  const isStrong = signal.type.includes('STRONG');
  
  // 获取持续时间
  const duration = signal.duration || '10m';

  // 计算显示倒计时进度 (0-100)
  const displayProgress = (displayCountdown / SIGNAL_DISPLAY_DURATION) * 100;
  
  // 是否紧急 (小于10秒)
  const isUrgent = displayCountdown <= 10;

  return (
    <Card
      variant={isBullish ? 'signal-bull' : isBearish ? 'signal-bear' : 'signal-neutral'}
      className={cn(
        'p-4 transition-all duration-base relative overflow-hidden',
        isStrong && 'animate-signal-glow',
        isUrgent && 'animate-pulse'
      )}
    >
      {/* 顶部倒计时条 */}
      <div className="absolute top-0 left-0 right-0 h-1 bg-muted">
        <div 
          className={cn(
            'h-full transition-all duration-1000 ease-linear',
            isUrgent ? 'bg-bear' : 'bg-accent'
          )}
          style={{ width: `${displayProgress}%` }}
        />
      </div>
      
      {/* 头部: 信号类型 + 倒计时 */}
      <div className="flex items-center justify-between mb-3 mt-1">
        <div className="flex items-center gap-2">
          <div
            className={cn(
              'w-10 h-10 rounded-lg flex items-center justify-center',
              isBullish && 'bg-bull-muted',
              isBearish && 'bg-bear-muted',
              !isBullish && !isBearish && 'bg-muted'
            )}
          >
            <Icon
              className={cn(
                'h-5 w-5',
                isBullish && 'text-bull',
                isBearish && 'text-bear',
                !isBullish && !isBearish && 'text-neutral'
              )}
            />
          </div>
          <div>
            <p
              className={cn(
                'text-lg font-semibold',
                isBullish && 'text-bull',
                isBearish && 'text-bear'
              )}
            >
              {config.label}
            </p>
            <p className="text-xs text-muted-foreground">{signal.symbol}</p>
          </div>
        </div>
        
        {/* 右上角: 倒计时 + 持续时间 */}
        <div className="flex flex-col items-end gap-1">
          {/* 显示倒计时 */}
          <div className={cn(
            'flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-mono font-medium',
            isUrgent ? 'bg-bear-muted text-bear' : 'bg-accent/10 text-accent'
          )}>
            <Timer className="h-3 w-3" />
            <span>{displayCountdown}s</span>
          </div>
          {/* 持续时间 */}
          <Badge variant={duration === '30m' ? 'accent' : duration === '5m' ? 'default' : 'default'} size="sm">
            {duration === '5m' ? '5分钟' : duration === '30m' ? '30分钟' : '10分钟'}
          </Badge>
        </div>
      </div>

      {/* 时段 / 策略 / 行情 */}
      <div className="grid grid-cols-3 gap-2 mb-3">
        {/* 时段 */}
        <div className="bg-muted rounded-md p-2">
          <p className="text-[10px] text-muted-foreground mb-0.5 flex items-center gap-1">
            <Calendar className="h-3 w-3" />时段
          </p>
          {(() => {
            const sess = signal.session || 'unknown';
            const conf = sessionConfig[sess] || sessionConfig.unknown;
            return (
              <span className={cn('text-xs font-medium px-1.5 py-0.5 rounded', conf.bg, conf.color)}>
                {conf.label}
              </span>
            );
          })()}
        </div>
        
        {/* 策略 */}
        <div className="bg-muted rounded-md p-2">
          <p className="text-[10px] text-muted-foreground mb-0.5 flex items-center gap-1">
            <Activity className="h-3 w-3" />策略
          </p>
          <span className="text-xs font-medium text-foreground truncate block" title={signal.strategyId}>
            {signal.strategyId || '--'}
          </span>
        </div>
        
        {/* 行情 */}
        <div className="bg-muted rounded-md p-2">
          <p className="text-[10px] text-muted-foreground mb-0.5 flex items-center gap-1">
            <TrendingUp className="h-3 w-3" />行情
          </p>
          {(() => {
            const regime = signal.regime || 'unknown';
            const conf = regimeConfig[regime] || regimeConfig.unknown;
            return (
              <span className={cn('text-xs font-medium px-1.5 py-0.5 rounded', conf.bg, conf.color)}>
                {conf.label}
              </span>
            );
          })()}
        </div>
      </div>
      
      {/* 价格信息 */}
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div className="bg-muted rounded-md p-2">
          <p className="text-xs text-muted-foreground mb-1">入场价格</p>
          <p className="font-mono font-semibold tabular-nums">
            {formatPrice(signal.price)}
          </p>
        </div>
        <div className="bg-muted rounded-md p-2">
          <p className="text-xs text-muted-foreground mb-1">信号时间</p>
          <p className="font-mono text-sm tabular-nums">
            {formatTime(signal.time)}
          </p>
        </div>
      </div>
      
      {/* AI 决策信息 */}
      {signal.aiDecision && (
        <div className={cn(
          'mb-3 p-2 rounded-md text-xs',
          signal.aiApproved ? 'bg-bull-muted' : 'bg-bear-muted'
        )}>
          <div className="flex items-center gap-1 mb-1">
            <AlertCircle className="h-3 w-3" />
            <span className="font-medium">
              AI {signal.aiApproved ? '✅ 建议执行' : '❌ 不建议'}
            </span>
            <span className="text-muted-foreground ml-auto">
              置信度: {signal.aiDecision.confidence}%
            </span>
          </div>
          <p className="text-muted-foreground">{signal.aiDecision.reason}</p>
          {signal.aiDecision.similarCases !== undefined && (
            <p className="text-muted-foreground mt-1">
              相似案例: {signal.aiDecision.similarCases}个 | 
              历史胜率: {signal.aiDecision.historicalWinRate}%
            </p>
          )}
        </div>
      )}

      {/* 置信度 */}
      <div className="mb-3">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-xs text-muted-foreground">置信度</span>
          <span className="text-xs font-medium">
            {(signal.confidence * 100).toFixed(0)}%
          </span>
        </div>
        <Progress
          value={signal.confidence * 100}
          variant={isBullish ? 'bull' : isBearish ? 'bear' : 'default'}
          size="sm"
        />
      </div>

      {/* 信号理由 */}
      <div className="space-y-1.5 mb-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          <Zap className="h-3 w-3" />
          信号依据
        </p>
        {signal.reasons.slice(0, 3).map((reason, i) => (
          <div
            key={i}
            className="text-xs bg-muted/50 rounded px-2 py-1 text-muted-foreground"
          >
            • {reason}
          </div>
        ))}
      </div>

      {/* 操作按钮 - 根据 AI 建议调整 */}
      <div className="grid grid-cols-2 gap-2">
        <Button 
          variant={signal.aiApproved ? (isBullish ? 'bull' : 'bear') : 'secondary'} 
          size="sm" 
          className="w-full"
          disabled={!signal.aiApproved}
        >
          {signal.aiApproved ? '执行交易' : '不建议'}
        </Button>
        <Button variant="ghost" size="sm" className="w-full">
          忽略
        </Button>
      </div>
    </Card>
  );
}
