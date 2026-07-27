import type { Signal } from '@/types';
import { strategyMap, type StrategyType } from './utils';

/**
 * 根据策略过滤信号
 */
export function filterSignalByStrategy(
  signal: Signal | null,
  strategy: StrategyType
): Signal | null {
  if (!signal) return null;

  const { minConfidence } = strategyMap[strategy];

  // 检查置信度是否满足策略要求
  if (signal.confidence < minConfidence) {
    return null;
  }

  // 稳健策略只接受 Strong 信号
  if (strategy === 'CONSERVATIVE') {
    if (!signal.type.includes('STRONG')) {
      return null;
    }
  }

  // 平衡策略接受所有非 NEUTRAL 信号
  if (strategy === 'BALANCED') {
    if (signal.type === 'NEUTRAL') {
      return null;
    }
  }

  // 激进策略接受所有信号
  return signal;
}

/**
 * 过滤信号历史列表
 */
export function filterSignalHistory(
  signals: Signal[],
  strategy: StrategyType
): Signal[] {
  return signals.filter((signal) => filterSignalByStrategy(signal, strategy) !== null);
}

/**
 * 判断信号是否应该显示
 */
export function shouldShowSignal(signal: Signal | null, strategy: StrategyType): boolean {
  return filterSignalByStrategy(signal, strategy) !== null;
}

/**
 * 获取信号的显示优先级 (用于排序)
 */
export function getSignalPriority(signal: Signal): number {
  const priorityMap: Record<string, number> = {
    STRONG_CALL: 5,
    STRONG_PUT: 5,
    CALL: 3,
    PUT: 3,
    NEUTRAL: 1,
  };

  const basePriority = priorityMap[signal.type] ?? 0;
  const confidenceBonus = signal.confidence * 2;

  return basePriority + confidenceBonus;
}

/**
 * 判断信号是否为看涨
 */
export function isBullishSignal(signal: Signal | null): boolean {
  return signal?.type.includes('CALL') ?? false;
}

/**
 * 判断信号是否为看跌
 */
export function isBearishSignal(signal: Signal | null): boolean {
  return signal?.type.includes('PUT') ?? false;
}

/**
 * 判断信号是否为强信号
 */
export function isStrongSignal(signal: Signal | null): boolean {
  return signal?.type.includes('STRONG') ?? false;
}
