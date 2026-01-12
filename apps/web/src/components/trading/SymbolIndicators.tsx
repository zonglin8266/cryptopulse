'use client';

/**
 * SymbolIndicators - 独立获取并显示指定币种的详细技术指标
 * 
 * 显示:
 * - RSI (14)
 * - 布林带 (上/中/下轨 + 宽度%)
 * - EMA (9/20/50)
 * - MACD (柱状图/信号线)
 * - ATR (14)
 * - 动量 (5/10/20)
 * - 成交量比率
 * - 当前行情状态
 */

import { useEffect, useState, useCallback } from 'react';
import { cn, formatPrice } from '@/lib/utils';
import { Activity, TrendingUp, TrendingDown, Minus, BarChart3, Zap, Volume2 } from 'lucide-react';

interface DetailedIndicators {
  rsi: number | null;
  bollinger: {
    upper: number;
    middle: number;
    lower: number;
    pb?: number;
  } | null;
  ema: {
    ema9: number | null;
    ema20: number | null;
    ema50: number | null;
  };
  macd: {
    macd: number | null;
    signal: number | null;
    histogram: number | null;
  };
  atr: number | null;
  momentum: {
    mom5: number | null;
    mom10: number | null;
    mom20: number | null;
  };
  volume: {
    current: number;
    avg20: number | null;
    ratio: number | null;
  };
  bbWidth: number | null;
}

interface SymbolIndicatorsProps {
  symbol: string;
  className?: string;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

export function SymbolIndicators({ symbol, className }: SymbolIndicatorsProps) {
  const [indicators, setIndicators] = useState<DetailedIndicators | null>(null);
  const [currentPrice, setCurrentPrice] = useState<number>(0);
  const [regime, setRegime] = useState<string>('SIDEWAYS');
  const [loading, setLoading] = useState(true);

  // 获取详细指标数据
  const fetchIndicators = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/indicators?symbol=${symbol}&timeframe=10m`);
      const data = await res.json();
      
      if (data.indicators) {
        setIndicators(data.indicators);
      }
      if (data.currentPrice) {
        setCurrentPrice(data.currentPrice);
      }
      
      setLoading(false);
    } catch (err) {
      console.error(`Failed to fetch indicators for ${symbol}:`, err);
      setLoading(false);
    }
  }, [symbol]);

  // 获取市场状态
  const fetchRegime = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/regime/status`);
      const data = await res.json();
      if (data.current) {
        setRegime(data.current);
      }
    } catch {
      // 忽略错误
    }
  }, []);

  useEffect(() => {
    fetchIndicators();
    fetchRegime();
    
    // 每 10 秒刷新
    const interval = setInterval(() => {
      fetchIndicators();
      fetchRegime();
    }, 10000);
    
    return () => clearInterval(interval);
  }, [fetchIndicators, fetchRegime]);

  // RSI 状态
  const rsi = indicators?.rsi;
  const rsiStatus = rsi !== null && rsi !== undefined
    ? (rsi < 30 ? 'oversold' : rsi > 70 ? 'overbought' : 'neutral') 
    : 'neutral';
  
  // 布林带位置
  const bb = indicators?.bollinger;
  const bbPosition = bb && currentPrice
    ? currentPrice < bb.lower
      ? 'below'
      : currentPrice > bb.upper
        ? 'above'
        : 'middle'
    : 'middle';

  // MACD 状态
  const macdHist = indicators?.macd?.histogram;
  const macdStatus = macdHist !== null && macdHist !== undefined
    ? (macdHist > 0 ? 'bullish' : macdHist < 0 ? 'bearish' : 'neutral')
    : 'neutral';

  // 动量状态
  const mom5 = indicators?.momentum?.mom5;
  const momStatus = mom5 !== null && mom5 !== undefined
    ? (mom5 > 0.3 ? 'bullish' : mom5 < -0.3 ? 'bearish' : 'neutral')
    : 'neutral';

  // 成交量状态
  const volRatio = indicators?.volume?.ratio;
  const volStatus = volRatio !== null && volRatio !== undefined
    ? (volRatio > 1.5 ? 'high' : volRatio < 0.6 ? 'low' : 'normal')
    : 'normal';

  // 行情状态配色
  const regimeConfig: Record<string, { label: string; color: string; bg: string }> = {
    BULLISH: { label: '牛市', color: 'text-bull', bg: 'bg-bull/10' },
    BEARISH: { label: '熊市', color: 'text-bear', bg: 'bg-bear/10' },
    SIDEWAYS: { label: '震荡', color: 'text-muted-foreground', bg: 'bg-muted/30' },
    VOLATILE: { label: '剧烈波动', color: 'text-orange-400', bg: 'bg-orange-500/10' },
  };

  const currentRegime = regimeConfig[regime] || regimeConfig.SIDEWAYS;

  if (loading) {
    return (
      <div className={cn('bg-card border border-border rounded-lg p-3', className)}>
        <div className="flex items-center justify-center h-16">
          <div className="animate-spin w-4 h-4 border-2 border-accent border-t-transparent rounded-full" />
        </div>
      </div>
    );
  }

  return (
    <div className={cn('bg-card border border-border rounded-lg', className)}>
      {/* 标题 + 行情状态 */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <div className="flex items-center gap-2">
          <Activity className="w-3.5 h-3.5 text-accent" />
          <span className="text-xs font-medium text-muted-foreground">技术指标 (10m)</span>
        </div>
        <div className={cn('px-2 py-0.5 rounded text-xs font-medium', currentRegime.bg, currentRegime.color)}>
          {currentRegime.label}
        </div>
      </div>
      
      {/* 指标网格 */}
      <div className="p-2.5 space-y-2.5">
        {/* 第一行: RSI + MACD */}
        <div className="grid grid-cols-2 gap-2">
          {/* RSI */}
          <div className="bg-muted/20 rounded-md p-2">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] text-muted-foreground">RSI (14)</span>
              <span className={cn(
                'text-[9px] px-1 py-0.5 rounded',
                rsiStatus === 'oversold' && 'bg-bull/20 text-bull',
                rsiStatus === 'overbought' && 'bg-bear/20 text-bear',
                rsiStatus === 'neutral' && 'bg-muted text-muted-foreground'
              )}>
                {rsiStatus === 'oversold' ? '超卖' : rsiStatus === 'overbought' ? '超买' : '中性'}
              </span>
            </div>
            <div className={cn(
              'font-mono text-lg font-semibold tabular-nums',
              rsiStatus === 'oversold' && 'text-bull',
              rsiStatus === 'overbought' && 'text-bear',
              rsiStatus === 'neutral' && 'text-foreground'
            )}>
              {rsi?.toFixed(1) ?? '-'}
            </div>
          </div>

          {/* MACD */}
          <div className="bg-muted/20 rounded-md p-2">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] text-muted-foreground">MACD</span>
              <span className={cn(
                'text-[9px] px-1 py-0.5 rounded',
                macdStatus === 'bullish' && 'bg-bull/20 text-bull',
                macdStatus === 'bearish' && 'bg-bear/20 text-bear',
                macdStatus === 'neutral' && 'bg-muted text-muted-foreground'
              )}>
                {macdStatus === 'bullish' ? '多头' : macdStatus === 'bearish' ? '空头' : '中性'}
              </span>
            </div>
            <div className={cn(
              'font-mono text-lg font-semibold tabular-nums',
              macdStatus === 'bullish' && 'text-bull',
              macdStatus === 'bearish' && 'text-bear',
              macdStatus === 'neutral' && 'text-foreground'
            )}>
              {macdHist !== null && macdHist !== undefined ? macdHist.toFixed(2) : '-'}
            </div>
          </div>
        </div>

        {/* 第二行: 动量 + 成交量 */}
        <div className="grid grid-cols-2 gap-2">
          {/* 动量 */}
          <div className="bg-muted/20 rounded-md p-2">
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-1">
                <Zap className="w-3 h-3 text-muted-foreground" />
                <span className="text-[10px] text-muted-foreground">动量 (5)</span>
              </div>
              <span className={cn(
                'text-[9px] px-1 py-0.5 rounded',
                momStatus === 'bullish' && 'bg-bull/20 text-bull',
                momStatus === 'bearish' && 'bg-bear/20 text-bear',
                momStatus === 'neutral' && 'bg-muted text-muted-foreground'
              )}>
                {momStatus === 'bullish' ? '上涨' : momStatus === 'bearish' ? '下跌' : '平稳'}
              </span>
            </div>
            <div className={cn(
              'font-mono text-base font-semibold tabular-nums',
              momStatus === 'bullish' && 'text-bull',
              momStatus === 'bearish' && 'text-bear',
              momStatus === 'neutral' && 'text-foreground'
            )}>
              {mom5 !== null && mom5 !== undefined ? `${mom5 > 0 ? '+' : ''}${mom5.toFixed(2)}%` : '-'}
            </div>
          </div>

          {/* 成交量 */}
          <div className="bg-muted/20 rounded-md p-2">
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-1">
                <Volume2 className="w-3 h-3 text-muted-foreground" />
                <span className="text-[10px] text-muted-foreground">成交量</span>
              </div>
              <span className={cn(
                'text-[9px] px-1 py-0.5 rounded',
                volStatus === 'high' && 'bg-orange-500/20 text-orange-400',
                volStatus === 'low' && 'bg-blue-500/20 text-blue-400',
                volStatus === 'normal' && 'bg-muted text-muted-foreground'
              )}>
                {volStatus === 'high' ? '放量' : volStatus === 'low' ? '缩量' : '正常'}
              </span>
            </div>
            <div className="font-mono text-base font-semibold tabular-nums">
              {volRatio !== null && volRatio !== undefined ? `${volRatio.toFixed(2)}x` : '-'}
            </div>
          </div>
        </div>

        {/* 布林带 */}
        {bb && (
          <div className="bg-muted/20 rounded-md p-2">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-1">
                <BarChart3 className="w-3 h-3 text-muted-foreground" />
                <span className="text-[10px] text-muted-foreground">布林带 (20,2)</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className={cn(
                  'text-[9px] px-1 py-0.5 rounded',
                  bbPosition === 'below' && 'bg-bull/20 text-bull',
                  bbPosition === 'above' && 'bg-bear/20 text-bear',
                  bbPosition === 'middle' && 'bg-muted text-muted-foreground'
                )}>
                  {bbPosition === 'below' ? '下轨外' : bbPosition === 'above' ? '上轨外' : '区间内'}
                </span>
                {indicators?.bbWidth !== null && indicators?.bbWidth !== undefined && (
                  <span className="text-[9px] text-muted-foreground">
                    宽 {indicators.bbWidth.toFixed(1)}%
                  </span>
                )}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1 text-center">
              <div className="bg-background/50 rounded px-1 py-1">
                <div className="text-[9px] text-bear/80">上轨</div>
                <div className="text-[11px] font-mono tabular-nums text-bear">
                  {formatPrice(bb.upper)}
                </div>
              </div>
              <div className="bg-background/50 rounded px-1 py-1">
                <div className="text-[9px] text-muted-foreground">中轨</div>
                <div className="text-[11px] font-mono tabular-nums">
                  {formatPrice(bb.middle)}
                </div>
              </div>
              <div className="bg-background/50 rounded px-1 py-1">
                <div className="text-[9px] text-bull/80">下轨</div>
                <div className="text-[11px] font-mono tabular-nums text-bull">
                  {formatPrice(bb.lower)}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* EMA + ATR */}
        <div className="grid grid-cols-2 gap-2">
          {/* EMA */}
          <div className="bg-muted/20 rounded-md p-2">
            <div className="text-[10px] text-muted-foreground mb-1.5">EMA</div>
            <div className="space-y-1">
              {indicators?.ema && (
                <>
                  <div className="flex justify-between items-center">
                    <span className="text-[9px] text-muted-foreground">9</span>
                    <span className="text-[10px] font-mono tabular-nums">
                      {indicators.ema.ema9 ? formatPrice(indicators.ema.ema9) : '-'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-[9px] text-muted-foreground">20</span>
                    <span className="text-[10px] font-mono tabular-nums">
                      {indicators.ema.ema20 ? formatPrice(indicators.ema.ema20) : '-'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-[9px] text-muted-foreground">50</span>
                    <span className="text-[10px] font-mono tabular-nums">
                      {indicators.ema.ema50 ? formatPrice(indicators.ema.ema50) : '-'}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* ATR + 更多动量 */}
          <div className="bg-muted/20 rounded-md p-2">
            <div className="text-[10px] text-muted-foreground mb-1.5">ATR / 动量</div>
            <div className="space-y-1">
              <div className="flex justify-between items-center">
                <span className="text-[9px] text-muted-foreground">ATR(14)</span>
                <span className="text-[10px] font-mono tabular-nums">
                  {indicators?.atr ? formatPrice(indicators.atr) : '-'}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[9px] text-muted-foreground">Mom10</span>
                <span className={cn(
                  'text-[10px] font-mono tabular-nums',
                  indicators?.momentum?.mom10 && indicators.momentum.mom10 > 0 && 'text-bull',
                  indicators?.momentum?.mom10 && indicators.momentum.mom10 < 0 && 'text-bear'
                )}>
                  {indicators?.momentum?.mom10 !== null && indicators?.momentum?.mom10 !== undefined
                    ? `${indicators.momentum.mom10 > 0 ? '+' : ''}${indicators.momentum.mom10.toFixed(2)}%`
                    : '-'}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[9px] text-muted-foreground">Mom20</span>
                <span className={cn(
                  'text-[10px] font-mono tabular-nums',
                  indicators?.momentum?.mom20 && indicators.momentum.mom20 > 0 && 'text-bull',
                  indicators?.momentum?.mom20 && indicators.momentum.mom20 < 0 && 'text-bear'
                )}>
                  {indicators?.momentum?.mom20 !== null && indicators?.momentum?.mom20 !== undefined
                    ? `${indicators.momentum.mom20 > 0 ? '+' : ''}${indicators.momentum.mom20.toFixed(2)}%`
                    : '-'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* MACD 详情 */}
        {indicators?.macd && (
          <div className="flex items-center justify-between text-[10px] px-1 text-muted-foreground">
            <span>MACD线: {indicators.macd.macd?.toFixed(2) ?? '-'}</span>
            <span>信号线: {indicators.macd.signal?.toFixed(2) ?? '-'}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export default SymbolIndicators;
