import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * 合并 Tailwind CSS 类名
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * 格式化价格
 */
export function formatPrice(price: number, decimals = 2): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(price);
}

/**
 * 格式化大数字 (K, M, B)
 */
export function formatCompactNumber(num: number): string {
  return new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 2,
  }).format(num);
}

/**
 * 格式化百分比
 */
export function formatPercent(value: number, decimals = 2): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(decimals)}%`;
}

/**
 * 格式化倒计时 MM:SS
 */
export function formatCountdown(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * 格式化时间戳（固定中国时区）
 */
export function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * 格式化日期时间（固定中国时区）
 */
export function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * 延迟执行
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 防抖函数
 */
export function debounce<T extends (...args: unknown[]) => unknown>(
  fn: T,
  ms: number
): (...args: Parameters<T>) => void {
  let timeoutId: ReturnType<typeof setTimeout>;
  return (...args: Parameters<T>) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), ms);
  };
}

/**
 * 节流函数
 */
export function throttle<T extends (...args: unknown[]) => unknown>(
  fn: T,
  ms: number
): (...args: Parameters<T>) => void {
  let lastTime = 0;
  return (...args: Parameters<T>) => {
    const now = Date.now();
    if (now - lastTime >= ms) {
      lastTime = now;
      fn(...args);
    }
  };
}

/**
 * 信号类型映射
 */
export const signalTypeMap = {
  STRONG_CALL: { label: '强烈看涨', color: 'bull', icon: '🟢' },
  CALL: { label: '看涨', color: 'bull', icon: '🟢' },
  NEUTRAL: { label: '观望', color: 'neutral', icon: '⚪' },
  PUT: { label: '看跌', color: 'bear', icon: '🔴' },
  STRONG_PUT: { label: '强烈看跌', color: 'bear', icon: '🔴' },
} as const;

/**
 * 市场状态映射
 */
export const regimeMap = {
  BULLISH: { label: '牛市', color: 'from-green-600 to-green-500', icon: '🐂', textColor: 'text-white' },
  BEARISH: { label: '熊市', color: 'from-red-600 to-red-500', icon: '🐻', textColor: 'text-white' },
  SIDEWAYS: { label: '震荡', color: 'from-yellow-600 to-yellow-500', icon: '↔️', textColor: 'text-white' },
  VOLATILE: { label: '熔断', color: 'from-purple-600 to-purple-500', icon: '⚡', textColor: 'text-white' },
} as const;

/**
 * 策略类型映射
 */
export const strategyMap = {
  CONSERVATIVE: { label: '稳健', description: '仅 Strong 信号', minConfidence: 0.75 },
  BALANCED: { label: '平衡', description: '中等信号', minConfidence: 0.5 },
  AGGRESSIVE: { label: '激进', description: '所有信号', minConfidence: 0.25 },
} as const;

/**
 * 时间周期映射
 */
export const timeframeMap = {
  '1m': { label: '1分钟', seconds: 60 },
  '5m': { label: '5分钟', seconds: 300 },
  '10m': { label: '10分钟', seconds: 600 },
  '15m': { label: '15分钟', seconds: 900 },
  '30m': { label: '30分钟', seconds: 1800 },
  '1h': { label: '1小时', seconds: 3600 },
  '4h': { label: '4小时', seconds: 14400 },
  '1d': { label: '1天', seconds: 86400 },
} as const;

export type SignalType = keyof typeof signalTypeMap;
export type MarketRegime = keyof typeof regimeMap;
export type StrategyType = keyof typeof strategyMap;
export type Timeframe = keyof typeof timeframeMap;
