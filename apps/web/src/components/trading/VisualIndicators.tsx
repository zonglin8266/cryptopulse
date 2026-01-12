'use client';

/**
 * VisualIndicators - 可视化技术指标面板
 * 
 * 设计原则:
 * - 保留仪表盘和图形可视化
 * - 统一的网格布局，减少视觉杂乱
 * - 清晰的信息层次
 */

import { useEffect, useState, useCallback } from 'react';
import { cn, formatPrice } from '@/lib/utils';
import { Activity, TrendingUp, TrendingDown } from 'lucide-react';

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
    histogramHistory?: number[];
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

interface VisualIndicatorsProps {
  symbol: string;
  className?: string;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// ========== 可视化组件 ==========

// RSI 圆弧仪表
function RSIGauge({ value }: { value: number | null }) {
  if (value === null) return <div className="h-20 flex items-center justify-center text-muted-foreground/50">--</div>;
  
  const angle = ((value / 100) * 180) - 90;
  const status = value < 30 ? 'oversold' : value > 70 ? 'overbought' : 'neutral';
  
  return (
    <div className="relative h-20 flex flex-col items-center justify-center">
      <svg viewBox="0 0 100 52" className="w-28 h-14">
        {/* 超卖区 */}
        <path d="M 10 50 A 40 40 0 0 1 37 14.8" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" className="text-bull/30" />
        {/* 中性区 */}
        <path d="M 37 14.8 A 40 40 0 0 1 63 14.8" fill="none" stroke="currentColor" strokeWidth="5" className="text-muted/30" />
        {/* 超买区 */}
        <path d="M 63 14.8 A 40 40 0 0 1 90 50" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" className="text-bear/30" />
        {/* 指针 */}
        <g transform={`rotate(${angle}, 50, 50)`}>
          <line x1="50" y1="50" x2="50" y2="20" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
            className={cn(status === 'oversold' && 'text-bull', status === 'overbought' && 'text-bear', status === 'neutral' && 'text-accent')} />
          <circle cx="50" cy="50" r="3" fill="currentColor" className="text-foreground" />
        </g>
      </svg>
      <div className="text-center -mt-1">
        <span className={cn(
          'text-xl font-bold font-mono',
          status === 'oversold' && 'text-bull',
          status === 'overbought' && 'text-bear',
          status === 'neutral' && 'text-foreground'
        )}>{value.toFixed(1)}</span>
      </div>
    </div>
  );
}

// MACD 柱状图 - 显示真实历史数据
function MACDHistogram({ histogram, histogramHistory }: { histogram: number | null; macd: number | null; signal: number | null; histogramHistory?: number[] }) {
  if (histogram === null) return <div className="h-20 flex items-center justify-center text-muted-foreground/50">--</div>;
  
  // 使用真实历史数据，没有则退化为单值
  const bars = histogramHistory && histogramHistory.length > 0 ? histogramHistory : [histogram];
  const maxAbs = Math.max(...bars.map(v => Math.abs(v)), 1);
  
  return (
    <div className="h-20 flex flex-col items-center justify-center">
      {/* 柱状图区域 */}
      <div className="relative h-10 w-full flex items-end justify-center gap-px px-1">
        {/* 零线 */}
        <div className="absolute left-2 right-2 top-1/2 h-px bg-border" />
        {/* 柱子 */}
        {bars.map((val, i) => {
          const isPositive = val > 0;
          const height = (Math.abs(val) / maxAbs) * 18;
          const isLast = i === bars.length - 1;
          return (
            <div key={i} className="relative flex-1 max-w-2 h-full flex items-center">
              <div 
                className={cn(
                  'absolute w-full rounded-[1px]',
                  isPositive ? 'bg-bull bottom-1/2' : 'bg-bear top-1/2',
                  isLast ? 'opacity-100' : 'opacity-50'
                )}
                style={{ height: `${Math.max(height, 1)}px` }}
              />
            </div>
          );
        })}
      </div>
      {/* 数值 */}
      <div className="text-center mt-1">
        <span className={cn('text-lg font-bold font-mono', histogram > 0 ? 'text-bull' : 'text-bear')}>
          {histogram.toFixed(1)}
        </span>
      </div>
    </div>
  );
}

// 布林带位置条
function BBPositionBar({ price, upper, middle, lower }: { price: number; upper: number; middle: number; lower: number }) {
  const range = upper - lower;
  const position = range > 0 ? ((price - lower) / range) * 100 : 50;
  const clampedPos = Math.max(0, Math.min(100, position));
  const status = price < lower ? 'below' : price > upper ? 'above' : 'inside';
  
  return (
    <div className="space-y-1.5">
      {/* 主体条 */}
      <div className="relative h-4">
        {/* 背景横线 - 更粗更亮 */}
        <div className="absolute left-0 right-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/40" />
        
        {/* 下轨标记 */}
        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-1.5 h-4 rounded-full bg-bull" />
        {/* 中轨标记 */}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-4 rounded-full bg-white" />
        {/* 上轨标记 */}
        <div className="absolute right-0 top-1/2 -translate-y-1/2 w-1.5 h-4 rounded-full bg-bear" />
        
        {/* 价格位置指示器 */}
        <div 
          className={cn(
            'absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full transition-all duration-300 ring-2 ring-card shadow-lg',
            status === 'below' ? 'bg-bull' : status === 'above' ? 'bg-bear' : 'bg-accent'
          )}
          style={{ left: `calc(${clampedPos}% - 6px)` }}
        />
      </div>
      
      {/* 价格标签 */}
      <div className="flex justify-between text-[10px] font-mono">
        <span className="text-bull">{formatPrice(lower)}</span>
        <span className="text-white">{formatPrice(middle)}</span>
        <span className="text-bear">{formatPrice(upper)}</span>
      </div>
    </div>
  );
}

// 成交量环形图
function VolumeRing({ ratio }: { ratio: number | null }) {
  if (ratio === null) return <div className="h-16 flex items-center justify-center text-muted-foreground/50">--</div>;
  
  const percentage = Math.min(ratio / 2, 1) * 100;
  const status = ratio > 1.5 ? 'high' : ratio < 0.6 ? 'low' : 'normal';
  const circumference = 2 * Math.PI * 18;
  const dashOffset = circumference - (percentage / 100) * circumference;
  
  return (
    <div className="h-16 flex flex-col items-center justify-center">
      <div className="relative w-12 h-12">
        <svg viewBox="0 0 44 44" className="w-full h-full -rotate-90">
          <circle cx="22" cy="22" r="18" fill="none" stroke="currentColor" strokeWidth="4" className="text-muted/20" />
          <circle cx="22" cy="22" r="18" fill="none" strokeWidth="4" strokeLinecap="round"
            strokeDasharray={circumference} strokeDashoffset={dashOffset}
            className={cn(status === 'high' && 'stroke-orange-500', status === 'low' && 'stroke-blue-500', status === 'normal' && 'stroke-muted-foreground')} />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span className={cn('text-sm font-bold font-mono',
            status === 'high' && 'text-orange-400', status === 'low' && 'text-blue-400', status === 'normal' && 'text-foreground'
          )}>{ratio.toFixed(1)}x</span>
        </div>
      </div>
    </div>
  );
}

// 动量指标 - 箭头+数字
function MomentumDisplay({ mom5, mom10, mom20 }: { mom5: number | null; mom10: number | null; mom20: number | null }) {
  const items = [
    { label: '5期', value: mom5 },
    { label: '10期', value: mom10 },
    { label: '20期', value: mom20 },
  ];
  
  return (
    <div className="space-y-1">
      {items.map(({ label, value }) => {
        if (value === null) return (
          <div key={label} className="flex items-center justify-between text-[10px]">
            <span className="text-muted-foreground/50">{label}</span>
            <span className="text-muted-foreground/30">--</span>
          </div>
        );
        const isPositive = value > 0;
        return (
          <div key={label} className="flex items-center justify-between text-[10px]">
            <span className="text-muted-foreground/70">{label}</span>
            <div className="flex items-center gap-1">
              {isPositive ? (
                <TrendingUp className="w-3 h-3 text-bull" />
              ) : (
                <TrendingDown className="w-3 h-3 text-bear" />
              )}
              <span className={cn('font-mono font-medium', isPositive ? 'text-bull' : 'text-bear')}>
                {value > 0 ? '+' : ''}{value.toFixed(2)}%
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// EMA 趋势 - 箭头+数字
function EMADisplay({ ema, price }: { ema: { ema9: number | null; ema20: number | null; ema50: number | null }; price: number }) {
  const items = [
    { label: 'EMA9', value: ema.ema9 },
    { label: 'EMA20', value: ema.ema20 },
    { label: 'EMA50', value: ema.ema50 },
  ];
  
  return (
    <div className="space-y-1">
      {items.map(({ label, value }) => {
        if (value === null) return (
          <div key={label} className="flex items-center justify-between text-[10px]">
            <span className="text-muted-foreground/50">{label}</span>
            <span className="text-muted-foreground/30">--</span>
          </div>
        );
        const isAbove = price > value;
        return (
          <div key={label} className="flex items-center justify-between text-[10px]">
            <span className="text-muted-foreground/70">{label}</span>
            <div className="flex items-center gap-1">
              {isAbove ? (
                <TrendingUp className="w-3 h-3 text-bull" />
              ) : (
                <TrendingDown className="w-3 h-3 text-bear" />
              )}
              <span className={cn('font-mono', isAbove ? 'text-bull' : 'text-bear')}>
                {formatPrice(value)}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// CVD 显示
function CVDDisplay({ cvd }: { cvd: number | null }) {
  if (cvd === null) return <div className="text-muted-foreground/30 text-sm">--</div>;
  
  const isPositive = cvd > 0;
  const absValue = Math.abs(cvd);
  const formatted = absValue >= 1000000 
    ? `${(absValue / 1000000).toFixed(1)}M` 
    : absValue >= 1000 
      ? `${(absValue / 1000).toFixed(1)}K` 
      : absValue.toFixed(0);
  
  return (
    <div className="flex items-center gap-1.5">
      {isPositive ? (
        <TrendingUp className="w-4 h-4 text-bull" />
      ) : (
        <TrendingDown className="w-4 h-4 text-bear" />
      )}
      <span className={cn('text-lg font-bold font-mono', isPositive ? 'text-bull' : 'text-bear')}>
        {isPositive ? '+' : '-'}{formatted}
      </span>
    </div>
  );
}

// ATR 波动率指示器
function ATRDisplay({ atr, price }: { atr: number | null; price: number }) {
  if (atr === null || price === 0) return <span className="text-muted-foreground/30">--</span>;
  
  const atrPercent = (atr / price) * 100;
  const status = atrPercent > 2 ? 'high' : atrPercent < 0.5 ? 'low' : 'normal';
  
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm font-mono">{formatPrice(atr)}</span>
      <span className={cn(
        'text-[10px] px-1.5 py-0.5 rounded',
        status === 'high' && 'bg-orange-500/20 text-orange-400',
        status === 'low' && 'bg-blue-500/20 text-blue-400',
        status === 'normal' && 'bg-muted/50 text-muted-foreground'
      )}>
        {atrPercent.toFixed(2)}%
      </span>
    </div>
  );
}

export function VisualIndicators({ symbol, className }: VisualIndicatorsProps) {
  const [indicators, setIndicators] = useState<DetailedIndicators | null>(null);
  const [currentPrice, setCurrentPrice] = useState<number>(0);
  const [regime, setRegime] = useState<string>('SIDEWAYS');
  const [cvd, setCvd] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchIndicators = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/indicators?symbol=${symbol}&timeframe=10m`);
      const data = await res.json();
      if (data.indicators) setIndicators(data.indicators);
      if (data.currentPrice) setCurrentPrice(data.currentPrice);
      setLoading(false);
    } catch (err) {
      console.error(`Failed to fetch indicators for ${symbol}:`, err);
      setLoading(false);
    }
  }, [symbol]);

  const fetchRegime = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/regime/status`);
      const data = await res.json();
      if (data.current) setRegime(data.current);
    } catch { /* ignore */ }
  }, []);

  const fetchCVD = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/cvd/current?symbol=${symbol}`);
      const data = await res.json();
      if (data.cumulative !== undefined) setCvd(data.cumulative);
    } catch { /* ignore */ }
  }, [symbol]);

  useEffect(() => {
    fetchIndicators();
    fetchRegime();
    fetchCVD();
    const interval = setInterval(() => { fetchIndicators(); fetchRegime(); fetchCVD(); }, 10000);
    return () => clearInterval(interval);
  }, [fetchIndicators, fetchRegime, fetchCVD]);

  const regimeConfig: Record<string, { label: string; color: string; bg: string }> = {
    BULLISH: { label: '看涨', color: 'text-bull', bg: 'bg-bull/10' },
    BEARISH: { label: '看跌', color: 'text-bear', bg: 'bg-bear/10' },
    SIDEWAYS: { label: '震荡', color: 'text-muted-foreground', bg: 'bg-muted/30' },
    VOLATILE: { label: '波动', color: 'text-orange-400', bg: 'bg-orange-500/10' },
  };
  const currentRegime = regimeConfig[regime] || regimeConfig.SIDEWAYS;

  if (loading) {
    return (
      <div className={cn('bg-card border border-border rounded-lg', className)}>
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin w-5 h-5 border-2 border-accent border-t-transparent rounded-full" />
        </div>
      </div>
    );
  }

  return (
    <div className={cn('bg-card border border-border rounded-lg', className)}>
      {/* 标题 */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <div className="flex items-center gap-2">
          <Activity className="w-3.5 h-3.5 text-accent" />
          <span className="text-xs font-medium">技术指标</span>
          <span className="text-[10px] text-muted-foreground">(10m)</span>
        </div>
        <div className={cn('px-1.5 py-0.5 rounded text-[10px] font-medium', currentRegime.bg, currentRegime.color)}>
          {currentRegime.label}
        </div>
      </div>
      
      <div className="p-3">
        {/* 第一行: RSI + MACD - 2列等宽 */}
        <div className="grid grid-cols-2 gap-3 mb-3">
          <div className="text-center">
            <div className="text-[10px] text-muted-foreground mb-1">RSI</div>
            <RSIGauge value={indicators?.rsi ?? null} />
          </div>
          <div className="text-center">
            <div className="text-[10px] text-muted-foreground mb-1">MACD</div>
            <MACDHistogram 
              histogram={indicators?.macd?.histogram ?? null}
              macd={indicators?.macd?.macd ?? null}
              signal={indicators?.macd?.signal ?? null}
              histogramHistory={indicators?.macd?.histogramHistory}
            />
          </div>
        </div>
        
        {/* 第二行: 布林带位置 - 全宽 */}
        {indicators?.bollinger && (
          <div className="mb-3">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] text-muted-foreground">布林带位置</span>
              <span className="text-[10px] font-mono text-foreground">{formatPrice(currentPrice)}</span>
            </div>
            <BBPositionBar 
              price={currentPrice}
              upper={indicators.bollinger.upper}
              middle={indicators.bollinger.middle}
              lower={indicators.bollinger.lower}
            />
            {indicators.bbWidth !== null && (
              <div className="text-[10px] text-center mt-1">
                <span className="text-muted-foreground">带宽: </span>
                <span className={cn('font-mono', indicators.bbWidth < 2 ? 'text-orange-400' : 'text-foreground')}>
                  {indicators.bbWidth.toFixed(2)}%
                </span>
              </div>
            )}
          </div>
        )}
        
        {/* 第三行: CVD + 成交量 - 2列 */}
        <div className="grid grid-cols-2 gap-3 mb-3">
          <div>
            <div className="text-[10px] text-muted-foreground mb-1">CVD 累计</div>
            <div className="h-12 flex items-center justify-center">
              <CVDDisplay cvd={cvd} />
            </div>
          </div>
          <div>
            <div className="text-[10px] text-muted-foreground mb-1">成交量</div>
            <div className="h-12 flex items-center justify-center">
              <VolumeRing ratio={indicators?.volume?.ratio ?? null} />
            </div>
          </div>
        </div>
        
        {/* 第四行: 动量 + EMA - 2列 */}
        <div className="grid grid-cols-2 gap-3 mb-3">
          <div>
            <div className="text-[10px] text-muted-foreground mb-1">动量</div>
            <MomentumDisplay 
              mom5={indicators?.momentum?.mom5 ?? null}
              mom10={indicators?.momentum?.mom10 ?? null}
              mom20={indicators?.momentum?.mom20 ?? null}
            />
          </div>
          <div>
            <div className="text-[10px] text-muted-foreground mb-1">EMA趋势</div>
            {indicators?.ema && currentPrice > 0 ? (
              <EMADisplay ema={indicators.ema} price={currentPrice} />
            ) : (
              <span className="text-muted-foreground/50">--</span>
            )}
          </div>
        </div>
        
        {/* 底部: ATR */}
        <div className="pt-2 border-t border-border/50 flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground">ATR (14)</span>
          <ATRDisplay atr={indicators?.atr ?? null} price={currentPrice} />
        </div>
      </div>
    </div>
  );
}

export default VisualIndicators;
