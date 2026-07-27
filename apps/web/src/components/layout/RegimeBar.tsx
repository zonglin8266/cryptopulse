'use client';

import { useState, useEffect, useCallback } from 'react';
import { useMarketStore } from '@/stores/marketStore';
import { regimeMap, signalTypeMap, formatPrice, type MarketRegime } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { TrendingUp, TrendingDown, Minus, Zap, ArrowUp, ArrowDown, Activity, Layers, Gauge, AlertCircle, RefreshCw } from 'lucide-react';
import type { RegimeType } from '@/lib/utils';

// API 基础地址
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// v4.0 只有3种行情的图标映射
const regimeIcons: Record<string, typeof TrendingUp> = {
  BULLISH: TrendingUp,
  BEARISH: TrendingDown,
  SIDEWAYS: Minus,
};

// 信号显示时长 (30秒)
const SIGNAL_DISPLAY_DURATION = 30 * 1000;

export function RegimeBar() {
  const signalHistory = useMarketStore((s) => s.signalHistory);
  const [marketRegime, setMarketRegime] = useState<MarketRegime>('SIDEWAYS');
  const [hmmAvailable, setHmmAvailable] = useState(false);
  const regime = regimeMap[marketRegime] || regimeMap['SIDEWAYS'];
  const Icon = regimeIcons[marketRegime] || Minus;

  // v4.0: 不再需要高波动状态
  const isVolatile = false;

  // 从后端获取 HMM/Sniper 行情状态
  const fetchRegime = useCallback(async () => {
    try {
      // 统一从 SQLite 缓存读取（与触发一致）：取 5m 最新 1 条
      const res = await fetch(`${API_BASE}/api/regime/multi-timeframe?symbol=BTCUSDT&timeframe=5m&limit=1`);
      const data = await res.json();
      if (data?.success && Array.isArray(data.regimes) && data.regimes.length > 0) {
        const last = data.regimes[data.regimes.length - 1];
        if (last?.regime) {
          setMarketRegime(last.regime as MarketRegime);
          setHmmAvailable(false);
          return;
        }
      }
      
      // 回退：使用旧状态接口
      const fb = await fetch(`${API_BASE}/api/regime/status`);
      const fbJson = await fb.json();
      if (fbJson?.currentRegime) {
        setMarketRegime(fbJson.currentRegime as MarketRegime);
        setHmmAvailable(false);
      }
    } catch { /* ignore */ }
  }, []);

  // 定期刷新行情状态 (每 10 秒)
  useEffect(() => {
    fetchRegime();
    const interval = setInterval(fetchRegime, 10000);
    return () => clearInterval(interval);
  }, [fetchRegime]);

  // 获取最新信号
  const latestSignal = signalHistory[0];
  
  // 计算信号是否在 30 秒内
  const [showSignal, setShowSignal] = useState(false);
  const [countdown, setCountdown] = useState(0);

  useEffect(() => {
    if (!latestSignal) {
      setShowSignal(false);
      return;
    }

    const updateCountdown = () => {
      const elapsed = Date.now() - latestSignal.time;
      const remaining = SIGNAL_DISPLAY_DURATION - elapsed;
      
      if (remaining > 0) {
        setShowSignal(true);
        setCountdown(Math.ceil(remaining / 1000));
      } else {
        setShowSignal(false);
        setCountdown(0);
      }
    };

    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);
    return () => clearInterval(interval);
  }, [latestSignal?.time]);

  // 信号类型配置
  const signalConfig = latestSignal ? signalTypeMap[latestSignal.type] : null;
  const isBullish = latestSignal?.type.includes('CALL');
  const isBearish = latestSignal?.type.includes('PUT');

  // 如果有新信号，显示信号信息
  if (showSignal && latestSignal && signalConfig) {
    return (
      <div
        className={cn(
          'w-full h-10 flex items-center justify-center gap-4',
          'bg-gradient-to-r',
          isBullish && 'from-green-600 to-green-500',
          isBearish && 'from-red-600 to-red-500',
          !isBullish && !isBearish && 'from-gray-600 to-gray-500',
          'text-white',
          'font-medium text-sm',
          'border-b border-black/10',
          'animate-pulse'
        )}
        role="alert"
        aria-live="assertive"
      >
        {/* 信号图标 */}
        {isBullish && <ArrowUp className="h-5 w-5 animate-bounce" />}
        {isBearish && <ArrowDown className="h-5 w-5 animate-bounce" />}
        
        {/* 信号内容 */}
        <span className="font-bold">
          🚨 新信号: {latestSignal.symbol?.replace('USDT', '')} {signalConfig.label}
        </span>
        
        {/* 价格 */}
        <span className="font-mono">
          @ {formatPrice(latestSignal.price)}
        </span>
        
        {/* AI 状态 */}
        <span className={cn(
          'px-2 py-0.5 rounded text-xs font-medium',
          latestSignal.aiApproved ? 'bg-white/30' : 'bg-black/30'
        )}>
          AI: {latestSignal.aiApproved ? '✅ 执行' : '❌ 拒绝'}
        </span>
        
        {/* 倒计时 */}
        <span className="px-2 py-0.5 bg-white/20 rounded text-xs font-mono">
          {countdown}s
        </span>
      </div>
    );
  }

  // 默认显示市场状态
  return (
    <div
      className={cn(
        'w-full h-10 flex items-center justify-center gap-3',
        'bg-gradient-to-r',
        regime.color,
        regime.textColor,
        'font-medium text-sm',
        'border-b border-black/10',
        'transition-all duration-slow',
        isVolatile && 'animate-regime-gradient'
      )}
      role="status"
      aria-live="polite"
    >
      {/* 图标 */}
      <Icon className={cn('h-4 w-4', isVolatile && 'animate-urgent-pulse')} />

      {/* 状态文字 */}
      <span className="font-semibold tracking-wide">
        当前行情: {regime.label}
      </span>

      {/* Emoji */}
      <span className="text-base">{regime.icon}</span>

      {/* 高波动警告 */}
      {isVolatile && (
        <span className="ml-2 px-2 py-0.5 bg-white/20 rounded text-xs animate-countdown-blink">
          ⚠️ 高波动警告
        </span>
      )}
    </div>
  );
}
