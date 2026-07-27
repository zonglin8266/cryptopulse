'use client';

/**
 * CollapsibleSignal - 可折叠信号容器
 * 
 * 放在 K 线图上方:
 * - 默认收起，仅显示一行状态
 * - 有新信号时自动展开
 * - 30秒后自动收起
 */

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useMarketStore } from '@/stores/marketStore';
import { signalTypeMap, formatPrice, formatTime, cn } from '@/lib/utils';
import { ArrowUp, ArrowDown, Minus, ChevronDown, ChevronUp, Timer, Zap, AlertCircle, Target, BarChart3, X } from 'lucide-react';
import { Badge, Progress, Button } from '@/components/ui';
import { StrategyAnalysisTable } from './StrategyAnalysisTable';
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

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

interface CollapsibleSignalProps {
  symbol: string;
  className?: string;
}

export function CollapsibleSignal({ symbol, className }: CollapsibleSignalProps) {
  const storeSignal = useMarketStore((s) => s.currentSignal);
  const setCurrentSignal = useMarketStore((s) => s.setCurrentSignal);
  
  // 过滤只显示当前 symbol 的信号
  const signal = storeSignal && storeSignal.symbol === symbol ? storeSignal : null;
  
  // 是否展开
  const [isExpanded, setIsExpanded] = useState(false);
  // 显示倒计时 (秒)
  const [displayCountdown, setDisplayCountdown] = useState(SIGNAL_DISPLAY_DURATION);
  // 是否过期
  const [isExpired, setIsExpired] = useState(false);
  // 记录上一次信号的时间，用于检测新信号
  const lastSignalTimeRef = useRef<number | null>(null);
  // 策略分析弹窗
  const [showStrategyTable, setShowStrategyTable] = useState(false);
  // 生产/验证策略计数 (用于无信号时说明现状)
  const [strategyCounts, setStrategyCounts] = useState<{ enabled: number; validating: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/strategies?symbol=${symbol}`);
        const data = await res.json();
        if (cancelled || !data.success) return;
        const list: Array<{ id: string; enabled: boolean }> = data.data.strategies;
        setStrategyCounts({
          enabled: list.filter(s => s.enabled).length,
          validating: list.filter(s => s.id.startsWith('ngwatch_')).length,
        });
      } catch { /* 静默: 仅影响提示文案 */ }
    };
    load();
    const interval = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [symbol]);
  
  // 检测新信号并自动展开
  useEffect(() => {
    if (signal && signal.time !== lastSignalTimeRef.current) {
      lastSignalTimeRef.current = signal.time;
      setIsExpanded(true);
      setIsExpired(false);
    }
  }, [signal?.time]);
  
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
        // 30秒后自动收起并清除信号
        setIsExpanded(false);
        setCurrentSignal(null);
      } else {
        setDisplayCountdown(remaining);
        setIsExpired(false);
      }
    };
    
    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);
    
    return () => clearInterval(interval);
  }, [signal?.time, setCurrentSignal]);
  
  const displayName = symbol.replace('USDT', '');
  
  // 无信号或信号过期时的收起状态
  if (!signal || isExpired) {
    return (
      <div className={cn(
        'bg-card border border-border rounded-lg transition-all duration-300',
        className
      )}>
        <div className="flex items-center justify-between px-3 py-2">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded bg-muted flex items-center justify-center">
              <Target className="w-3.5 h-3.5 text-muted-foreground" />
            </div>
            {strategyCounts && strategyCounts.enabled === 0 ? (
              <span className="text-sm text-muted-foreground">
                {displayName} · 无启用的生产策略
                {strategyCounts.validating > 0 && (
                  <>
                    {' · '}
                    <Link href="/pipeline" className="text-accent hover:underline">
                      {strategyCounts.validating} 个候选验证中 →
                    </Link>
                  </>
                )}
              </span>
            ) : (
              <span className="text-sm text-muted-foreground">
                {displayName} 信号 · 等待中...
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={(e) => { e.stopPropagation(); setShowStrategyTable(true); }}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-accent text-accent-foreground hover:bg-accent/90 transition-colors shadow-sm"
            >
              <BarChart3 className="h-3.5 w-3.5" />
              策略选择
            </button>
          </div>
        </div>
        
        {/* 策略分析表弹窗 */}
        {showStrategyTable && (
          <div className="fixed inset-0 bg-background/80 backdrop-blur-sm flex items-center justify-center z-[100]">
            <div className="bg-card border border-border rounded-lg shadow-xl w-[95vw] max-w-5xl max-h-[90vh] overflow-hidden flex flex-col">
              <div className="flex items-center justify-between p-4 border-b border-border flex-shrink-0">
                <h3 className="font-semibold text-lg">{displayName} 策略分析</h3>
                <button 
                  onClick={() => setShowStrategyTable(false)} 
                  className="text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="flex-1 overflow-auto">
                <StrategyAnalysisTable symbol={symbol} />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
  
  const config = signalTypeMap[signal.type];
  const Icon = signalIcons[signal.type];
  const isBullish = signal.type.includes('CALL');
  const isBearish = signal.type.includes('PUT');
  const isStrong = signal.type.includes('STRONG');
  const duration = signal.duration || '10m';
  const displayProgress = (displayCountdown / SIGNAL_DISPLAY_DURATION) * 100;
  const isUrgent = displayCountdown <= 10;
  
  return (
    <div className={cn(
      'bg-card border rounded-lg overflow-hidden transition-all duration-300',
      isBullish && 'border-bull/50',
      isBearish && 'border-bear/50',
      !isBullish && !isBearish && 'border-border',
      isStrong && 'shadow-lg',
      className
    )}>
      {/* 收起的头部 - 始终显示 */}
      <div 
        className={cn(
          'flex items-center justify-between px-3 py-2 cursor-pointer transition-colors',
          isBullish && 'bg-bull/5 hover:bg-bull/10',
          isBearish && 'bg-bear/5 hover:bg-bear/10',
          !isBullish && !isBearish && 'bg-muted/30 hover:bg-muted/50'
        )}
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <div className="flex items-center gap-2">
          {/* 信号图标 */}
          <div className={cn(
            'w-7 h-7 rounded-md flex items-center justify-center',
            isBullish && 'bg-bull/20',
            isBearish && 'bg-bear/20',
            !isBullish && !isBearish && 'bg-muted'
          )}>
            <Icon className={cn(
              'w-4 h-4',
              isBullish && 'text-bull',
              isBearish && 'text-bear',
              !isBullish && !isBearish && 'text-muted-foreground'
            )} />
          </div>
          
          {/* 信号类型 + 价格 */}
          <div className="flex items-center gap-2">
            <span className={cn(
              'font-semibold',
              isBullish && 'text-bull',
              isBearish && 'text-bear'
            )}>
              {config.label}
            </span>
            <span className="text-sm text-muted-foreground">@</span>
            <span className="font-mono text-sm tabular-nums">
              {formatPrice(signal.price)}
            </span>
            <Badge variant={duration === '30m' ? 'accent' : 'default'} size="sm">
              {duration === '5m' ? '5分钟' : duration === '30m' ? '30分钟' : '10分钟'}
            </Badge>
          </div>
        </div>
        
        {/* 右侧: 策略按钮 + 倒计时 + 展开按钮 */}
        <div className="flex items-center gap-2">
          {/* 策略分析按钮 */}
          <button
            onClick={(e) => { e.stopPropagation(); setShowStrategyTable(true); }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-accent text-accent-foreground hover:bg-accent/90 transition-colors shadow-sm"
          >
            <BarChart3 className="h-3.5 w-3.5" />
            策略选择
          </button>
          
          {/* 倒计时 */}
          <div className={cn(
            'flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-mono font-medium',
            isUrgent ? 'bg-bear/20 text-bear animate-pulse' : 'bg-muted text-muted-foreground'
          )}>
            <Timer className="h-3 w-3" />
            <span>{displayCountdown}s</span>
          </div>
          
          {/* 展开/收起按钮 */}
          <button className="text-muted-foreground hover:text-foreground transition-colors">
            {isExpanded ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>
      
      {/* 倒计时进度条 */}
      <div className="h-0.5 bg-muted">
        <div 
          className={cn(
            'h-full transition-all duration-1000 ease-linear',
            isUrgent ? 'bg-bear' : isBullish ? 'bg-bull' : isBearish ? 'bg-bear' : 'bg-accent'
          )}
          style={{ width: `${displayProgress}%` }}
        />
      </div>
      
      {/* 展开的详情 */}
      {isExpanded && (
        <div className="p-3 space-y-3 border-t border-border/50">
          {/* 价格和时间 */}
          <div className="grid grid-cols-3 gap-2">
            <div className="bg-muted/50 rounded-md p-2">
              <p className="text-[10px] text-muted-foreground mb-0.5">入场价格</p>
              <p className="font-mono font-semibold text-sm tabular-nums">
                {formatPrice(signal.price)}
              </p>
            </div>
            <div className="bg-muted/50 rounded-md p-2">
              <p className="text-[10px] text-muted-foreground mb-0.5">信号时间</p>
              <p className="font-mono text-sm tabular-nums">
                {formatTime(signal.time)}
              </p>
            </div>
            <div className="bg-muted/50 rounded-md p-2">
              <p className="text-[10px] text-muted-foreground mb-0.5">置信度</p>
              <p className="font-mono font-semibold text-sm tabular-nums">
                {(signal.confidence * 100).toFixed(0)}%
              </p>
            </div>
          </div>
          
          {/* AI 决策信息 */}
          {signal.aiDecision && (
            <div className={cn(
              'p-2 rounded-md text-xs',
              signal.aiApproved ? 'bg-bull/10' : 'bg-bear/10'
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
            </div>
          )}
          
          {/* 置信度进度条 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] text-muted-foreground">策略置信度</span>
              <span className="text-[10px] font-medium">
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
          <div>
            <p className="text-[10px] text-muted-foreground flex items-center gap-1 mb-1.5">
              <Zap className="h-3 w-3" />
              信号依据
            </p>
            <div className="flex flex-wrap gap-1">
              {signal.reasons.slice(0, 4).map((reason, i) => (
                <span
                  key={i}
                  className="text-[10px] bg-muted/50 rounded px-1.5 py-0.5 text-muted-foreground"
                >
                  {reason}
                </span>
              ))}
            </div>
          </div>
          
          {/* 操作按钮 */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <Button 
              variant={signal.aiApproved ? (isBullish ? 'bull' : 'bear') : 'secondary'} 
              size="sm" 
              className="w-full"
              disabled={!signal.aiApproved}
            >
              {signal.aiApproved ? '执行交易' : '不建议'}
            </Button>
            <Button 
              variant="ghost" 
              size="sm" 
              className="w-full"
              onClick={(e) => {
                e.stopPropagation();
                setIsExpanded(false);
              }}
            >
              收起
            </Button>
          </div>
        </div>
      )}
      
      {/* 策略分析表弹窗 */}
      {showStrategyTable && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm flex items-center justify-center z-[100]">
          <div className="bg-card border border-border rounded-lg shadow-xl w-[95vw] max-w-5xl max-h-[90vh] overflow-hidden flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-border flex-shrink-0">
              <h3 className="font-semibold text-lg">{displayName} 策略分析</h3>
              <button 
                onClick={() => setShowStrategyTable(false)} 
                className="text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-auto">
              <StrategyAnalysisTable symbol={symbol} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default CollapsibleSignal;
