'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useMarketStore } from '@/stores/marketStore';
import { signalTypeMap, formatPrice, formatDateTime, cn } from '@/lib/utils';
import { fetchTradeHistory, tradeRecordToSignal } from '@/lib/api';
import { 
  ArrowUp, ArrowDown, Minus, CheckCircle, XCircle, Timer, Ban,
  ThumbsUp, ThumbsDown, MinusCircle, Play, Square, ChevronDown, ChevronUp,
  Clock, RefreshCw, Database, BarChart3, X, ChevronLeft, ChevronRight,
  TrendingUp, TrendingDown, Activity, PieChart, Target, Zap
} from 'lucide-react';
import type { Signal } from '@/types';

const PAGE_SIZE = 30;

// 计算倒计时
function useCountdown(signal: Signal, optionExpiry: number) {
  const [countdown, setCountdown] = useState<string | null>(null);
  const [isExpired, setIsExpired] = useState(false);

  useEffect(() => {
    // 如果已经有结果，不需要倒计时
    if (signal.result && signal.result !== 'pending') {
      setCountdown(null);
      setIsExpired(true);
      return;
    }

    // 解析 duration: 可能是数字(10)或字符串('10m'/'30m')
    let durationMins = optionExpiry;
    if (signal.duration) {
      if (typeof signal.duration === 'number') {
        durationMins = signal.duration;
      } else if (typeof signal.duration === 'string') {
        // '10m' -> 10, '30m' -> 30
        durationMins = parseInt(signal.duration.replace('m', '')) || optionExpiry;
      }
    }
    
    const expiryTime = signal.time + durationMins * 60 * 1000;

    const updateCountdown = () => {
      const now = Date.now();
      const remaining = expiryTime - now;

      if (remaining <= 0) {
        setCountdown(null);
        setIsExpired(true);
        return;
      }

      const mins = Math.floor(remaining / 60000);
      const secs = Math.floor((remaining % 60000) / 1000);
      setCountdown(`${mins}:${secs.toString().padStart(2, '0')}`);
      setIsExpired(false);
    };

    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);

    return () => clearInterval(interval);
  }, [signal.time, signal.result, signal.duration, optionExpiry]);

  return { countdown, isExpired };
}

// 结果配置
const resultConfig = {
  pending: { icon: Timer, color: 'text-muted-foreground', bg: 'bg-muted', label: '等待中' },
  win: { icon: CheckCircle, color: 'text-bull', bg: 'bg-bull-muted', label: '盈利' },
  loss: { icon: XCircle, color: 'text-bear', bg: 'bg-bear-muted', label: '亏损' },
  expired: { icon: Ban, color: 'text-neutral', bg: 'bg-muted', label: '已过期' },
};

// AI 看法配置
const aiOpinionConfig = {
  agree: { icon: ThumbsUp, color: 'text-bull', label: '同意' },
  disagree: { icon: ThumbsDown, color: 'text-bear', label: '反对' },
  neutral: { icon: MinusCircle, color: 'text-muted-foreground', label: '中立' },
};

// 交易时段配置
const sessionConfig = {
  asia: { label: '亚盘', color: 'text-yellow-500', bg: 'bg-yellow-500/10' },
  europe: { label: '欧盘', color: 'text-blue-400', bg: 'bg-blue-400/10' },
  us: { label: '美盘', color: 'text-purple-400', bg: 'bg-purple-400/10' },
  late: { label: '晚盘', color: 'text-orange-400', bg: 'bg-orange-400/10' },
  america: { label: '美盘', color: 'text-purple-400', bg: 'bg-purple-400/10' },
  unknown: { label: '--', color: 'text-muted-foreground', bg: 'bg-muted' },
};

// 行情配置
const regimeConfig = {
  BULLISH: { label: '牛市', color: 'text-bull', bg: 'bg-bull-muted' },
  BEARISH: { label: '熊市', color: 'text-bear', bg: 'bg-bear-muted' },
  SIDEWAYS: { label: '震荡', color: 'text-muted-foreground', bg: 'bg-muted' },
  VOLATILE: { label: '波动', color: 'text-orange-400', bg: 'bg-orange-400/10' },
  unknown: { label: '--', color: 'text-muted-foreground', bg: 'bg-muted' },
};

// 方向图标
const directionIcons = {
  STRONG_CALL: ArrowUp,
  CALL: ArrowUp,
  NEUTRAL: Minus,
  PUT: ArrowDown,
  STRONG_PUT: ArrowDown,
};

interface SignalRowProps {
  signal: Signal;
  index: number;
}

function SignalRow({ signal, index }: SignalRowProps) {
  const [expanded, setExpanded] = useState(false);
  const optionExpiry = useMarketStore((s) => s.optionExpiry);
  const symbolPrices = useMarketStore((s) => s.symbolPrices);
  const { countdown, isExpired } = useCountdown(signal, optionExpiry);
  
  // 获取当前 signal 对应 symbol 的实时价格
  const realtimePrice = signal.symbol ? symbolPrices[signal.symbol] : null;
  
  const config = signalTypeMap[signal.type];
  const DirectionIcon = directionIcons[signal.type];
  const isBullish = signal.type.includes('CALL');
  const isBearish = signal.type.includes('PUT');
  
  const result = signal.result || 'pending';
  const ResultIcon = resultConfig[result].icon;
  
  // AI 看法: 从 aiApproved 或 aiDecision.approved 获取
  const getAiOpinion = () => {
    if (signal.aiApproved !== undefined) {
      return signal.aiApproved ? 'agree' : 'disagree';
    }
    if (signal.aiDecision?.approved !== undefined) {
      return signal.aiDecision.approved ? 'agree' : 'disagree';
    }
    return signal.aiOpinion || 'neutral';
  };
  const aiOpinion = getAiOpinion();
  const AiOpinionIcon = aiOpinionConfig[aiOpinion].icon;
  
  // AI 总结: 优先显示复盘结果 (aiReview), 其次显示交易前的 AI 判断理由
  const isTradeCompleted = result !== 'pending';
  // aiReview 是交易结束后的 AI 复盘, aiDecision.reason 是交易前的 AI 判断理由
  const aiReviewSummary = signal.aiReview?.summary;
  const aiReviewLessons = signal.aiReview?.lessonsLearned;
  const hasRealReview = aiReviewSummary && aiReviewSummary !== '交易成功' && aiReviewSummary !== '交易失败';

  return (
    <>
      {/* 主行 */}
      <tr 
        className={cn(
          'border-b border-border/50 hover:bg-muted/30 transition-colors cursor-pointer',
          result === 'win' && 'bg-bull-muted/20',
          result === 'loss' && 'bg-bear-muted/20'
        )}
        onClick={() => setExpanded(!expanded)}
      >
        {/* 项次 */}
        <td className="py-3 px-3 text-center">
          <span className="text-sm text-muted-foreground font-mono">
            #{index + 1}
          </span>
        </td>
        
        {/* 开始时间 */}
        <td className="py-3 px-3">
          <span className="text-sm font-mono text-muted-foreground">
            {formatDateTime(signal.time)}
          </span>
        </td>
        
        {/* 币种 */}
        <td className="py-3 px-2">
          <span className="text-xs font-medium text-foreground">
            {signal.symbol?.replace('USDT', '') || 'BTC'}
          </span>
        </td>
        
        {/* 方向 */}
        <td className="py-3 px-2">
          <div className="flex items-center gap-1.5">
            <div
              className={cn(
                'w-5 h-5 rounded flex items-center justify-center',
                isBullish && 'bg-bull-muted',
                isBearish && 'bg-bear-muted',
                !isBullish && !isBearish && 'bg-muted'
              )}
            >
              <DirectionIcon
                className={cn(
                  'h-3 w-3',
                  isBullish && 'text-bull',
                  isBearish && 'text-bear',
                  !isBullish && !isBearish && 'text-neutral'
                )}
              />
            </div>
            <span
              className={cn(
                'text-sm font-medium',
                isBullish && 'text-bull',
                isBearish && 'text-bear'
              )}
            >
              {config.label}
            </span>
          </div>
        </td>
        
        {/* 持仓时间 */}
        <td className="py-3 px-2">
          <span className="text-xs font-mono text-muted-foreground">
            {typeof signal.duration === 'string' ? signal.duration : `${signal.duration || 10}m`}
          </span>
        </td>
        
        {/* 交易时段 */}
        <td className="py-3 px-2">
          {(() => {
            const sess = signal.session || 'unknown';
            const sessConf = sessionConfig[sess as keyof typeof sessionConfig] || sessionConfig.unknown;
            return (
              <span className={cn('text-xs px-1.5 py-0.5 rounded', sessConf.bg, sessConf.color)}>
                {sessConf.label}
              </span>
            );
          })()}
        </td>
        
        {/* 策略 */}
        <td className="py-3 px-2">
          <span className="text-xs text-muted-foreground truncate max-w-[60px] block" title={signal.strategyId}>
            {signal.strategyId || '--'}
          </span>
        </td>
        
        {/* 行情 */}
        <td className="py-3 px-2">
          {(() => {
            const regime = signal.regime || 'unknown';
            const regimeConf = regimeConfig[regime as keyof typeof regimeConfig] || regimeConfig.unknown;
            return (
              <span className={cn('text-xs px-1.5 py-0.5 rounded', regimeConf.bg, regimeConf.color)}>
                {regimeConf.label}
              </span>
            );
          })()}
        </td>
        
        {/* 开始价格 */}
        <td className="py-3 px-2">
          <span className="text-xs font-mono tabular-nums">
            {formatPrice(signal.price)}
          </span>
        </td>
        
        {/* 结束时间 / 倒计时 */}
        <td className="py-3 px-2">
          {signal.exitTime ? (
            <span className="text-xs font-mono text-muted-foreground">
              {formatDateTime(signal.exitTime)}
            </span>
          ) : countdown ? (
            <div className="flex items-center gap-1">
              <Clock className="h-3 w-3 text-accent animate-pulse" />
              <span className="text-xs font-mono text-accent font-medium tabular-nums">
                {countdown}
              </span>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">--</span>
          )}
        </td>
        
        {/* 结束价格 */}
        <td className="py-3 px-2">
          {signal.exitPrice ? (
            <span className="text-xs font-mono tabular-nums">
              {formatPrice(signal.exitPrice)}
            </span>
          ) : realtimePrice && result === 'pending' ? (
            <span className="text-xs font-mono tabular-nums text-accent animate-pulse">
              {formatPrice(realtimePrice)}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">--</span>
          )}
        </td>
        
        {/* AI 看法 */}
        <td className="py-3 px-2">
          <div className={cn(
            'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium',
            aiOpinionConfig[aiOpinion].color
          )}>
            <AiOpinionIcon className="h-3 w-3" />
            <span>{aiOpinionConfig[aiOpinion].label}</span>
          </div>
        </td>
        
        {/* 是否执行 */}
        <td className="py-3 px-2 text-center">
          {(() => {
            // 从 executed 或 aiDecision.approved 获取执行状态
            const isExecuted = signal.executed ?? signal.aiDecision?.approved ?? signal.aiApproved;
            if (isExecuted === undefined) {
              return <span className="text-xs text-muted-foreground">--</span>;
            }
            return isExecuted ? (
              <div className="inline-flex items-center gap-1 text-bull">
                <Play className="h-3 w-3 fill-current" />
                <span className="text-xs">执行</span>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1 text-muted-foreground">
                <Square className="h-3 w-3" />
                <span className="text-xs">未执行</span>
              </div>
            );
          })()}
        </td>
        
        {/* 结果 */}
        <td className="py-3 px-2">
          <div className={cn(
            'inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium',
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
        </td>
        
        {/* 展开按钮 */}
        <td className="py-3 px-2 text-center">
          {expanded ? (
            <ChevronUp className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          )}
        </td>
      </tr>
      
      {/* 展开详情行 */}
      {expanded && (
        <tr className="bg-muted/20">
          <td colSpan={15} className="py-3 px-4">
            <div className="grid grid-cols-2 gap-4">
              {/* 信号原因 */}
              <div>
                <h4 className="text-xs font-medium text-muted-foreground mb-1">信号原因</h4>
                <ul className="text-sm space-y-0.5">
                  {signal.reasons.map((reason, i) => (
                    <li key={i} className="text-foreground">• {reason}</li>
                  ))}
                </ul>
              </div>
              
              {/* AI 复盘总结 */}
              <div>
                <h4 className="text-xs font-medium text-muted-foreground mb-1">AI 复盘</h4>
                {isTradeCompleted ? (
                  hasRealReview ? (
                    <>
                      <p className="text-sm text-foreground font-medium">
                        {aiReviewSummary}
                      </p>
                      {aiReviewLessons && (
                        <p className="text-sm text-muted-foreground mt-1">
                          💡 {aiReviewLessons}
                        </p>
                      )}
                      {signal.aiDecision && (
                        <div className="mt-2 text-xs text-muted-foreground space-y-0.5">
                          {signal.aiDecision.similarCases !== undefined && signal.aiDecision.similarCases > 0 && (
                            <div>相似案例: {signal.aiDecision.similarCases} 条</div>
                          )}
                          {signal.aiDecision.historicalWinRate !== undefined && signal.aiDecision.historicalWinRate > 0 && (
                            <div>历史胜率: {signal.aiDecision.historicalWinRate}%</div>
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground italic">等待 AI 复盘中...</p>
                  )
                ) : (
                  <p className="text-sm text-muted-foreground italic">交易结束后显示 AI 复盘</p>
                )}
              </div>
              
              {/* 额外信息 */}
              <div className="col-span-2 flex items-center gap-6 pt-2 border-t border-border/50">
                <div>
                  <span className="text-xs text-muted-foreground">置信度: </span>
                  <span className="text-sm font-medium">{(signal.confidence * 100).toFixed(0)}%</span>
                </div>
                <div>
                  <span className="text-xs text-muted-foreground">交易对: </span>
                  <span className="text-sm font-medium">{signal.symbol}</span>
                </div>
                <div>
                  <span className="text-xs text-muted-foreground">时间周期: </span>
                  <span className="text-sm font-medium">{signal.timeframe}</span>
                </div>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// 统计分析弹窗组件
function StatisticsModal({ 
  isOpen, 
  onClose, 
  signals 
}: { 
  isOpen: boolean; 
  onClose: () => void; 
  signals: Signal[] 
}) {
  if (!isOpen) return null;

  // 只统计有结果的信号
  const completedSignals = signals.filter(s => s.result === 'win' || s.result === 'loss');
  const totalWins = completedSignals.filter(s => s.result === 'win').length;
  const totalLosses = completedSignals.filter(s => s.result === 'loss').length;
  const overallWinRate = completedSignals.length > 0 
    ? (totalWins / completedSignals.length * 100).toFixed(1) 
    : '0';

  // 按币种统计
  const bySymbol = useMemo(() => {
    const map = new Map<string, { wins: number; losses: number }>();
    completedSignals.forEach(s => {
      const sym = s.symbol?.replace('USDT', '') || 'UNKNOWN';
      const curr = map.get(sym) || { wins: 0, losses: 0 };
      if (s.result === 'win') curr.wins++;
      else curr.losses++;
      map.set(sym, curr);
    });
    return Array.from(map.entries()).map(([symbol, data]) => ({
      symbol,
      ...data,
      total: data.wins + data.losses,
      winRate: ((data.wins / (data.wins + data.losses)) * 100).toFixed(1)
    })).sort((a, b) => b.total - a.total);
  }, [completedSignals]);

  // 按方向统计
  const byDirection = useMemo(() => {
    const callSignals = completedSignals.filter(s => s.type.includes('CALL'));
    const putSignals = completedSignals.filter(s => s.type.includes('PUT'));
    const callWins = callSignals.filter(s => s.result === 'win').length;
    const putWins = putSignals.filter(s => s.result === 'win').length;
    return [
      { 
        direction: 'CALL (看涨)', 
        wins: callWins, 
        losses: callSignals.length - callWins,
        total: callSignals.length,
        winRate: callSignals.length > 0 ? (callWins / callSignals.length * 100).toFixed(1) : '0'
      },
      { 
        direction: 'PUT (看跌)', 
        wins: putWins, 
        losses: putSignals.length - putWins,
        total: putSignals.length,
        winRate: putSignals.length > 0 ? (putWins / putSignals.length * 100).toFixed(1) : '0'
      }
    ];
  }, [completedSignals]);

  // 按时段统计
  const bySession = useMemo(() => {
    const sessions = ['asia', 'europe', 'america'] as const;
    return sessions.map(session => {
      const sessionSignals = completedSignals.filter(s => s.session === session);
      const wins = sessionSignals.filter(s => s.result === 'win').length;
      return {
        session,
        label: sessionConfig[session].label,
        wins,
        losses: sessionSignals.length - wins,
        total: sessionSignals.length,
        winRate: sessionSignals.length > 0 ? (wins / sessionSignals.length * 100).toFixed(1) : '0'
      };
    }).filter(s => s.total > 0);
  }, [completedSignals]);

  // 按行情统计
  const byRegime = useMemo(() => {
    const regimes = ['BULLISH', 'BEARISH', 'SIDEWAYS', 'VOLATILE'] as const;
    return regimes.map(regime => {
      const regimeSignals = completedSignals.filter(s => s.regime === regime);
      const wins = regimeSignals.filter(s => s.result === 'win').length;
      return {
        regime,
        label: regimeConfig[regime].label,
        color: regimeConfig[regime].color,
        wins,
        losses: regimeSignals.length - wins,
        total: regimeSignals.length,
        winRate: regimeSignals.length > 0 ? (wins / regimeSignals.length * 100).toFixed(1) : '0'
      };
    }).filter(s => s.total > 0);
  }, [completedSignals]);

  // 按策略统计 (Top 10)
  const byStrategy = useMemo(() => {
    const map = new Map<string, { wins: number; losses: number }>();
    completedSignals.forEach(s => {
      const strategyId = s.strategyId || 'UNKNOWN';
      const curr = map.get(strategyId) || { wins: 0, losses: 0 };
      if (s.result === 'win') curr.wins++;
      else curr.losses++;
      map.set(strategyId, curr);
    });
    return Array.from(map.entries())
      .map(([strategy, data]) => ({
        strategy,
        ...data,
        total: data.wins + data.losses,
        winRate: ((data.wins / (data.wins + data.losses)) * 100).toFixed(1)
      }))
      .sort((a, b) => parseFloat(b.winRate) - parseFloat(a.winRate))
      .slice(0, 10);
  }, [completedSignals]);

  // 按持仓时间统计
  const byDuration = useMemo(() => {
    const map = new Map<string, { wins: number; losses: number }>();
    completedSignals.forEach(s => {
      const dur = typeof s.duration === 'string' ? s.duration : `${s.duration || 10}m`;
      const curr = map.get(dur) || { wins: 0, losses: 0 };
      if (s.result === 'win') curr.wins++;
      else curr.losses++;
      map.set(dur, curr);
    });
    return Array.from(map.entries())
      .map(([duration, data]) => ({
        duration,
        ...data,
        total: data.wins + data.losses,
        winRate: ((data.wins / (data.wins + data.losses)) * 100).toFixed(1)
      }))
      .sort((a, b) => parseInt(a.duration) - parseInt(b.duration));
  }, [completedSignals]);

  // AI 决策分析
  const aiAnalysis = useMemo(() => {
    const approved = completedSignals.filter(s => s.aiApproved === true || s.aiDecision?.approved === true);
    const rejected = completedSignals.filter(s => s.aiApproved === false || s.aiDecision?.approved === false);
    const approvedWins = approved.filter(s => s.result === 'win').length;
    const rejectedWins = rejected.filter(s => s.result === 'win').length;
    return {
      approved: {
        total: approved.length,
        wins: approvedWins,
        winRate: approved.length > 0 ? (approvedWins / approved.length * 100).toFixed(1) : '0'
      },
      rejected: {
        total: rejected.length,
        wins: rejectedWins,
        winRate: rejected.length > 0 ? (rejectedWins / rejected.length * 100).toFixed(1) : '0'
      }
    };
  }, [completedSignals]);

  // 最佳和最差表现
  const bestWorst = useMemo(() => {
    const strategyStats = byStrategy;
    const best = strategyStats.filter(s => s.total >= 3).slice(0, 3);
    const worst = strategyStats.filter(s => s.total >= 3).slice(-3).reverse();
    return { best, worst };
  }, [byStrategy]);

  // 渲染进度条
  const renderWinRateBar = (winRate: string, wins: number, losses: number) => {
    const rate = parseFloat(winRate);
    return (
      <div className="flex items-center gap-2">
        <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
          <div 
            className={cn(
              'h-full transition-all',
              rate >= 60 ? 'bg-bull' : rate >= 50 ? 'bg-accent' : 'bg-bear'
            )}
            style={{ width: `${rate}%` }}
          />
        </div>
        <span className={cn(
          'text-sm font-mono font-medium min-w-[48px] text-right',
          rate >= 60 ? 'text-bull' : rate >= 50 ? 'text-accent' : 'text-bear'
        )}>
          {winRate}%
        </span>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-card border border-border rounded-xl shadow-xl max-w-4xl w-full max-h-[85vh] overflow-hidden flex flex-col">
        {/* 头部 */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center">
              <BarChart3 className="h-5 w-5 text-accent" />
            </div>
            <div>
              <h2 className="text-lg font-semibold">数据统计分析</h2>
              <p className="text-sm text-muted-foreground">共 {completedSignals.length} 条已完成交易</p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-2 hover:bg-muted rounded-lg transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* 总览卡片 */}
          <div className="grid grid-cols-4 gap-4">
            <div className="bg-muted/30 rounded-lg p-4">
              <div className="flex items-center gap-2 mb-2">
                <Target className="h-4 w-4 text-accent" />
                <span className="text-sm text-muted-foreground">总体胜率</span>
              </div>
              <div className="text-2xl font-bold text-accent">{overallWinRate}%</div>
              <div className="text-xs text-muted-foreground mt-1">
                {totalWins} 胜 / {totalLosses} 负
              </div>
            </div>
            <div className="bg-bull-muted rounded-lg p-4">
              <div className="flex items-center gap-2 mb-2">
                <TrendingUp className="h-4 w-4 text-bull" />
                <span className="text-sm text-muted-foreground">盈利交易</span>
              </div>
              <div className="text-2xl font-bold text-bull">{totalWins}</div>
              <div className="text-xs text-muted-foreground mt-1">占比 {(totalWins / completedSignals.length * 100).toFixed(1)}%</div>
            </div>
            <div className="bg-bear-muted rounded-lg p-4">
              <div className="flex items-center gap-2 mb-2">
                <TrendingDown className="h-4 w-4 text-bear" />
                <span className="text-sm text-muted-foreground">亏损交易</span>
              </div>
              <div className="text-2xl font-bold text-bear">{totalLosses}</div>
              <div className="text-xs text-muted-foreground mt-1">占比 {(totalLosses / completedSignals.length * 100).toFixed(1)}%</div>
            </div>
            <div className="bg-muted/30 rounded-lg p-4">
              <div className="flex items-center gap-2 mb-2">
                <Activity className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm text-muted-foreground">信号频率</span>
              </div>
              <div className="text-2xl font-bold">{(completedSignals.length / 7).toFixed(1)}</div>
              <div className="text-xs text-muted-foreground mt-1">条/天 (按7天计算)</div>
            </div>
          </div>

          {/* 两列布局 */}
          <div className="grid grid-cols-2 gap-6">
            {/* 左列 */}
            <div className="space-y-6">
              {/* 按币种 */}
              <div className="bg-muted/20 rounded-lg p-4">
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  <PieChart className="h-4 w-4 text-accent" />
                  按币种
                </h3>
                <div className="space-y-3">
                  {bySymbol.map(item => (
                    <div key={item.symbol}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-sm font-medium">{item.symbol}</span>
                        <span className="text-xs text-muted-foreground">
                          {item.wins}W / {item.losses}L ({item.total})
                        </span>
                      </div>
                      {renderWinRateBar(item.winRate, item.wins, item.losses)}
                    </div>
                  ))}
                </div>
              </div>

              {/* 按方向 */}
              <div className="bg-muted/20 rounded-lg p-4">
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  <ArrowUp className="h-4 w-4 text-bull" />
                  <ArrowDown className="h-4 w-4 text-bear" />
                  按方向
                </h3>
                <div className="space-y-3">
                  {byDirection.map(item => (
                    <div key={item.direction}>
                      <div className="flex items-center justify-between mb-1">
                        <span className={cn(
                          'text-sm font-medium',
                          item.direction.includes('CALL') ? 'text-bull' : 'text-bear'
                        )}>
                          {item.direction}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {item.wins}W / {item.losses}L ({item.total})
                        </span>
                      </div>
                      {renderWinRateBar(item.winRate, item.wins, item.losses)}
                    </div>
                  ))}
                </div>
              </div>

              {/* 按时段 */}
              <div className="bg-muted/20 rounded-lg p-4">
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  <Clock className="h-4 w-4 text-accent" />
                  按交易时段
                </h3>
                <div className="space-y-3">
                  {bySession.map(item => (
                    <div key={item.session}>
                      <div className="flex items-center justify-between mb-1">
                        <span className={cn('text-sm font-medium', sessionConfig[item.session as keyof typeof sessionConfig]?.color)}>
                          {item.label}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {item.wins}W / {item.losses}L ({item.total})
                        </span>
                      </div>
                      {renderWinRateBar(item.winRate, item.wins, item.losses)}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* 右列 */}
            <div className="space-y-6">
              {/* 按行情 */}
              <div className="bg-muted/20 rounded-lg p-4">
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  <Activity className="h-4 w-4 text-accent" />
                  按市场行情
                </h3>
                <div className="space-y-3">
                  {byRegime.map(item => (
                    <div key={item.regime}>
                      <div className="flex items-center justify-between mb-1">
                        <span className={cn('text-sm font-medium', item.color)}>
                          {item.label}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {item.wins}W / {item.losses}L ({item.total})
                        </span>
                      </div>
                      {renderWinRateBar(item.winRate, item.wins, item.losses)}
                    </div>
                  ))}
                </div>
              </div>

              {/* 按持仓时间 */}
              <div className="bg-muted/20 rounded-lg p-4">
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  <Timer className="h-4 w-4 text-accent" />
                  按持仓时间
                </h3>
                <div className="space-y-3">
                  {byDuration.map(item => (
                    <div key={item.duration}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-sm font-medium">{item.duration}</span>
                        <span className="text-xs text-muted-foreground">
                          {item.wins}W / {item.losses}L ({item.total})
                        </span>
                      </div>
                      {renderWinRateBar(item.winRate, item.wins, item.losses)}
                    </div>
                  ))}
                </div>
              </div>

              {/* AI 决策分析 */}
              <div className="bg-muted/20 rounded-lg p-4">
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  <Zap className="h-4 w-4 text-accent" />
                  AI 决策分析
                </h3>
                <div className="space-y-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-sm font-medium text-bull">AI 同意执行</span>
                      <span className="text-xs text-muted-foreground">
                        {aiAnalysis.approved.wins}W / {aiAnalysis.approved.total - aiAnalysis.approved.wins}L ({aiAnalysis.approved.total})
                      </span>
                    </div>
                    {renderWinRateBar(aiAnalysis.approved.winRate, aiAnalysis.approved.wins, aiAnalysis.approved.total - aiAnalysis.approved.wins)}
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-sm font-medium text-bear">AI 拒绝执行</span>
                      <span className="text-xs text-muted-foreground">
                        {aiAnalysis.rejected.wins}W / {aiAnalysis.rejected.total - aiAnalysis.rejected.wins}L ({aiAnalysis.rejected.total})
                      </span>
                    </div>
                    {renderWinRateBar(aiAnalysis.rejected.winRate, aiAnalysis.rejected.wins, aiAnalysis.rejected.total - aiAnalysis.rejected.wins)}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 策略表现 Top 10 */}
          <div className="bg-muted/20 rounded-lg p-4">
            <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
              <Target className="h-4 w-4 text-accent" />
              策略表现排名 (Top 10)
            </h3>
            <div className="grid grid-cols-2 gap-4">
              {byStrategy.map((item, idx) => (
                <div key={item.strategy} className="flex items-center gap-3">
                  <span className={cn(
                    'w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold',
                    idx < 3 ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground'
                  )}>
                    {idx + 1}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium truncate" title={item.strategy}>
                      {item.strategy}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {item.wins}W / {item.losses}L
                    </div>
                  </div>
                  <span className={cn(
                    'text-sm font-mono font-semibold',
                    parseFloat(item.winRate) >= 60 ? 'text-bull' : 
                    parseFloat(item.winRate) >= 50 ? 'text-accent' : 'text-bear'
                  )}>
                    {item.winRate}%
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 数据洞察 */}
          <div className="bg-accent/5 border border-accent/20 rounded-lg p-4">
            <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
              <Zap className="h-4 w-4 text-accent" />
              数据洞察
            </h3>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <span className="text-muted-foreground">最佳币种: </span>
                <span className="font-medium text-bull">
                  {bySymbol[0]?.symbol || '-'} ({bySymbol[0]?.winRate || 0}%)
                </span>
              </div>
              <div>
                <span className="text-muted-foreground">最佳时段: </span>
                <span className="font-medium text-bull">
                  {bySession.sort((a, b) => parseFloat(b.winRate) - parseFloat(a.winRate))[0]?.label || '-'} ({bySession[0]?.winRate || 0}%)
                </span>
              </div>
              <div>
                <span className="text-muted-foreground">最佳行情: </span>
                <span className="font-medium text-bull">
                  {byRegime.sort((a, b) => parseFloat(b.winRate) - parseFloat(a.winRate))[0]?.label || '-'} ({byRegime[0]?.winRate || 0}%)
                </span>
              </div>
              <div>
                <span className="text-muted-foreground">AI 准确率: </span>
                <span className="font-medium">
                  {aiAnalysis.approved.total > 0 && aiAnalysis.rejected.total > 0 ? (
                    parseFloat(aiAnalysis.approved.winRate) > parseFloat(aiAnalysis.rejected.winRate) ? (
                      <span className="text-bull">AI 同意信号更优 (+{(parseFloat(aiAnalysis.approved.winRate) - parseFloat(aiAnalysis.rejected.winRate)).toFixed(1)}%)</span>
                    ) : (
                      <span className="text-bear">AI 拒绝信号更优</span>
                    )
                  ) : (
                    <span className="text-muted-foreground">数据不足</span>
                  )}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* 底部 */}
        <div className="px-6 py-4 border-t border-border bg-muted/30">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>数据来源: 回测历史记录</span>
            <button 
              onClick={onClose}
              className="px-4 py-2 bg-accent text-accent-foreground rounded-lg text-sm font-medium hover:bg-accent/90 transition-colors"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function SignalHistoryTable() {
  const signalHistory = useMarketStore((s) => s.signalHistory);
  const setSignalHistory = useMarketStore((s) => s.setSignalHistory);
  const optionExpiry = useMarketStore((s) => s.optionExpiry);
  const [loading, setLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [showStats, setShowStats] = useState(false);

  // 加载后端回测数据
  const loadBacktestData = useCallback(async () => {
    setLoading(true);
    try {
      const trades = await fetchTradeHistory(100);
      if (trades.length > 0) {
        const signals = trades.map(tradeRecordToSignal);
        setSignalHistory(signals);
        console.log(`✅ 加载了 ${signals.length} 条回测记录`);
      }
    } catch (error) {
      console.error('加载回测数据失败:', error);
    } finally {
      setLoading(false);
    }
  }, [setSignalHistory]);

  // 分页计算
  const totalPages = Math.ceil(signalHistory.length / PAGE_SIZE);
  const paginatedSignals = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    const end = start + PAGE_SIZE;
    return signalHistory.slice(start, end);
  }, [signalHistory, currentPage]);

  // 当数据变化时重置到第一页
  useEffect(() => {
    setCurrentPage(1);
  }, [signalHistory.length]);

  // 统计
  const wins = signalHistory.filter(s => s.result === 'win').length;
  const losses = signalHistory.filter(s => s.result === 'loss').length;
  const pending = signalHistory.filter(s => !s.result || s.result === 'pending').length;
  const executed = signalHistory.filter(s => s.executed).length;
  const winRate = wins + losses > 0 ? ((wins / (wins + losses)) * 100).toFixed(1) : '0';

  if (signalHistory.length === 0) {
    return (
      <div className="p-6">
        <div className="flex items-center gap-3 mb-4">
          <h3 className="text-lg font-medium">信号历史记录</h3>
          <button
            onClick={loadBacktestData}
            disabled={loading}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors',
              'bg-accent/10 text-accent hover:bg-accent/20 border border-accent/30',
              loading && 'opacity-50 cursor-not-allowed'
            )}
          >
            {loading ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Database className="h-3.5 w-3.5" />
            )}
            {loading ? '加载中...' : '加载回测数据'}
          </button>
        </div>
        <div className="text-center py-12 bg-muted/30 rounded-lg">
          <p className="text-muted-foreground">暂无历史信号数据</p>
          <p className="text-sm text-muted-foreground mt-1">点击上方按钮加载回测数据</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4">
      {/* 标题和统计 */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <h3 className="text-lg font-medium">信号历史记录</h3>
          <button
            onClick={loadBacktestData}
            disabled={loading}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors',
              'bg-accent/10 text-accent hover:bg-accent/20 border border-accent/30',
              loading && 'opacity-50 cursor-not-allowed'
            )}
          >
            {loading ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Database className="h-3.5 w-3.5" />
            )}
            {loading ? '加载中...' : '加载回测数据'}
          </button>
          <button
            onClick={() => setShowStats(true)}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors',
              'bg-bull/10 text-bull hover:bg-bull/20 border border-bull/30'
            )}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            统计分析
          </button>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <span className="text-muted-foreground">
            共 <span className="text-foreground font-medium">{signalHistory.length}</span> 条
          </span>
          <span className="text-bull">{wins} 盈</span>
          <span className="text-muted-foreground">/</span>
          <span className="text-bear">{losses} 亏</span>
          <span className="text-muted-foreground">/</span>
          <span className="text-muted-foreground">{pending} 待定</span>
          <span className="text-muted-foreground">|</span>
          <span className="text-accent font-medium">胜率 {winRate}%</span>
          <span className="text-muted-foreground">|</span>
          <span className="text-muted-foreground">
            已执行 <span className="text-foreground">{executed}</span>
          </span>
        </div>
      </div>

      {/* 到期时间提示 */}
      <div className="text-xs text-muted-foreground mb-3 bg-muted/30 rounded px-3 py-2">
        二元期权到期时间: <span className="text-accent font-medium">{optionExpiry} 分钟</span>
        <span className="mx-2">•</span>
        点击行可展开查看详细信息
      </div>

      {/* 表格 */}
      <div className="border border-border rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="bg-muted/50 border-b border-border">
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground w-10">#</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">时间</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">币种</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">方向</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">持仓</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">时段</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">策略</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">行情</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">开仓价</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">到期</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">平仓价</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">AI</th>
                <th className="py-2 px-2 text-center text-xs font-medium text-muted-foreground">执行</th>
                <th className="py-2 px-2 text-left text-xs font-medium text-muted-foreground">结果</th>
                <th className="py-2 px-2 text-center text-xs font-medium text-muted-foreground w-6"></th>
              </tr>
            </thead>
            <tbody>
              {paginatedSignals.map((signal, index) => (
                <SignalRow 
                  key={`${signal.time}-${index}`} 
                  signal={signal} 
                  index={signalHistory.length - ((currentPage - 1) * PAGE_SIZE + index) - 1}
                />
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 分页控件 */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between mt-4 px-2">
          <div className="text-sm text-muted-foreground">
            显示 {(currentPage - 1) * PAGE_SIZE + 1}-{Math.min(currentPage * PAGE_SIZE, signalHistory.length)} 条，共 {signalHistory.length} 条
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className={cn(
                'flex items-center gap-1 px-3 py-1.5 rounded-md text-sm font-medium transition-colors',
                'border border-border hover:bg-muted',
                currentPage === 1 && 'opacity-50 cursor-not-allowed'
              )}
            >
              <ChevronLeft className="h-4 w-4" />
              上一页
            </button>
            
            <div className="flex items-center gap-1">
              {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                let pageNum: number;
                if (totalPages <= 5) {
                  pageNum = i + 1;
                } else if (currentPage <= 3) {
                  pageNum = i + 1;
                } else if (currentPage >= totalPages - 2) {
                  pageNum = totalPages - 4 + i;
                } else {
                  pageNum = currentPage - 2 + i;
                }
                return (
                  <button
                    key={pageNum}
                    onClick={() => setCurrentPage(pageNum)}
                    className={cn(
                      'w-8 h-8 rounded-md text-sm font-medium transition-colors',
                      currentPage === pageNum
                        ? 'bg-accent text-accent-foreground'
                        : 'hover:bg-muted'
                    )}
                  >
                    {pageNum}
                  </button>
                );
              })}
              {totalPages > 5 && currentPage < totalPages - 2 && (
                <>
                  <span className="text-muted-foreground">...</span>
                  <button
                    onClick={() => setCurrentPage(totalPages)}
                    className="w-8 h-8 rounded-md text-sm font-medium hover:bg-muted transition-colors"
                  >
                    {totalPages}
                  </button>
                </>
              )}
            </div>
            
            <button
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className={cn(
                'flex items-center gap-1 px-3 py-1.5 rounded-md text-sm font-medium transition-colors',
                'border border-border hover:bg-muted',
                currentPage === totalPages && 'opacity-50 cursor-not-allowed'
              )}
            >
              下一页
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* 统计分析弹窗 */}
      <StatisticsModal 
        isOpen={showStats} 
        onClose={() => setShowStats(false)} 
        signals={signalHistory} 
      />
    </div>
  );
}
