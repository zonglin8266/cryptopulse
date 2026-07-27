/**
 * 通用异动策略配置
 * 
 * 适用于所有币种的通用策略
 * 当 MarketScanner 检测到价格/成交量异动时，使用这些策略判断是否开仓
 * 
 * 设计原则:
 * - 结合异动方向 (价格急涨/急跌) 与技术指标
 * - 做反向操作 (价格暴跌 + 超卖 = 做多反弹)
 * - 要求多个条件同时满足，提高胜率
 */

import type { DynamicIndicators } from '../services/DynamicKlineService.js';
import type { SymbolTicker } from '../services/MarketScanner.js';

// ============================================================
// 类型定义
// ============================================================
export interface AnomalyStrategyMatch {
  matched: boolean;
  strategy?: AnomalyStrategy;
  side?: 'LONG' | 'SHORT';
  confidence?: number;
  reason?: string;
}

export interface AnomalyStrategy {
  id: string;
  name: string;
  description: string;
  direction: 'long' | 'short';
  enabled: boolean;
  
  // 预期胜率 (用于置信度计算)
  expectedWinRate: number;
  
  // 匹配条件
  conditions: AnomalyConditions;
  
  // 风控参数
  maxLeverage: number;      // 最大杠杆
  tpAtrMultiple: number;    // 止盈 ATR 倍数
  slAtrMultiple: number;    // 止损 ATR 倍数
}

export interface AnomalyConditions {
  // 价格异动条件
  priceChange1m?: { min?: number; max?: number };  // 1 分钟价格变化 (%)
  priceChange5m?: { min?: number; max?: number };  // 5 分钟价格变化 (%)
  
  // RSI 条件
  rsi?: { min?: number; max?: number };
  
  // 布林带条件
  bbPosition?: 'above_upper' | 'below_lower' | 'middle';
  bbWidth?: { min?: number; max?: number };
  
  // 动量条件
  mom5?: { min?: number; max?: number };
  mom10?: { min?: number; max?: number };
  
  // 趋势条件
  trend?: 'up' | 'down' | 'sideways';
  priceVsEma20?: { min?: number; max?: number };
  
  // 成交量条件
  volumeSpike?: { min?: number };
  
  // MACD 条件
  macdHistUp?: boolean;
}

// ============================================================
// 策略定义
// ============================================================
export const ANOMALY_STRATEGIES: AnomalyStrategy[] = [
  // ========== 做多策略 ==========
  {
    id: 'anomaly_rsi_oversold_bounce',
    name: 'RSI超卖反弹',
    description: '价格急跌 + RSI 超卖 → 做多反弹',
    direction: 'long',
    enabled: true,
    expectedWinRate: 62,
    conditions: {
      priceChange5m: { max: -0.5 },   // 5分钟跌幅 > 0.5% (放宽)
      rsi: { max: 45 },               // RSI < 45 (放宽)
      mom5: { max: -0.3 },            // 近期动量为负 (放宽)
    },
    maxLeverage: 5,
    tpAtrMultiple: 2,
    slAtrMultiple: 1.5,
  },
  {
    id: 'anomaly_bb_lower_bounce',
    name: 'BB下轨反弹',
    description: '价格触及布林带下轨 → 做多',
    direction: 'long',
    enabled: true,
    expectedWinRate: 60,
    conditions: {
      bbPosition: 'below_lower',
      rsi: { max: 50 },               // RSI 不太高 (放宽)
    },
    maxLeverage: 5,
    tpAtrMultiple: 2,
    slAtrMultiple: 1.5,
  },
  {
    id: 'anomaly_momentum_reversal_long',
    name: '动量反转做多',
    description: '价格下跌 + 动量开始恢复 → 做多',
    direction: 'long',
    enabled: true,
    expectedWinRate: 58,
    conditions: {
      priceChange5m: { max: -0.8 },   // 5分钟跌幅 > 0.8% (放宽)
      rsi: { min: 25, max: 50 },      // RSI 在超卖恢复区 (放宽)
      macdHistUp: true,               // MACD 柱开始上升
    },
    maxLeverage: 5,
    tpAtrMultiple: 2.5,
    slAtrMultiple: 1.5,
  },
  {
    id: 'anomaly_deep_oversold',
    name: '深度超卖反弹',
    description: 'RSI 极度超卖 → 强力反弹',
    direction: 'long',
    enabled: true,
    expectedWinRate: 65,
    conditions: {
      rsi: { max: 30 },               // RSI < 30 (放宽)
      priceVsEma20: { max: -1.0 },    // 价格低于 EMA20 1%+ (放宽)
    },
    maxLeverage: 5,
    tpAtrMultiple: 3,
    slAtrMultiple: 2,
  },
  {
    id: 'anomaly_volume_spike_dip',
    name: '放量急跌抄底',
    description: '成交量增 + 价格下跌 → 做多抄底',
    direction: 'long',
    enabled: true,
    expectedWinRate: 55,
    conditions: {
      volumeSpike: { min: 1.5 },      // 成交量 > 1.5x (放宽)
      priceChange1m: { max: -0.3 },   // 1分钟跌幅 > 0.3% (放宽)
      rsi: { max: 50 },
    },
    maxLeverage: 3,
    tpAtrMultiple: 1.5,
    slAtrMultiple: 1,
  },
  // 简化策略: 只看 RSI
  {
    id: 'anomaly_simple_rsi_low',
    name: 'RSI低位反弹',
    description: 'RSI 偏低 → 做多',
    direction: 'long',
    enabled: true,
    expectedWinRate: 62,              // 提高到 62%
    conditions: {
      rsi: { max: 42 },               // RSI < 42 (比较低)
    },
    maxLeverage: 3,
    tpAtrMultiple: 1.5,
    slAtrMultiple: 1,
  },
  // 轻度超卖: RSI 稍低且价格下跌
  {
    id: 'anomaly_mild_oversold',
    name: '轻度超卖反弹',
    description: 'RSI 稍低 + 价格下跌 → 做多',
    direction: 'long',
    enabled: true,
    expectedWinRate: 62,              // 提高到 62%
    conditions: {
      rsi: { max: 48 },               // RSI < 48
      priceChange1m: { max: -0.2 },   // 1分钟跌幅 > 0.2%
    },
    maxLeverage: 3,
    tpAtrMultiple: 1.5,
    slAtrMultiple: 1,
  },
  
  // ========== 做空策略 ==========
  {
    id: 'anomaly_rsi_overbought_top',
    name: 'RSI超买回落',
    description: '价格急涨 + RSI 超买 → 做空回落',
    direction: 'short',
    enabled: true,
    expectedWinRate: 62,
    conditions: {
      priceChange5m: { min: 0.5 },    // 5分钟涨幅 > 0.5% (放宽)
      rsi: { min: 55 },               // RSI > 55 (放宽)
      mom5: { min: 0.3 },             // 近期动量为正 (放宽)
    },
    maxLeverage: 5,
    tpAtrMultiple: 2,
    slAtrMultiple: 1.5,
  },
  {
    id: 'anomaly_bb_upper_rejection',
    name: 'BB上轨压制',
    description: '价格触及布林带上轨 → 做空',
    direction: 'short',
    enabled: true,
    expectedWinRate: 60,
    conditions: {
      bbPosition: 'above_upper',
      rsi: { min: 50 },               // RSI 不太低 (放宽)
    },
    maxLeverage: 5,
    tpAtrMultiple: 2,
    slAtrMultiple: 1.5,
  },
  // 新增: 价格上涨后轻度回落
  {
    id: 'anomaly_pump_fade',
    name: '上涨回落',
    description: '价格轻度上涨 + RSI 偏高 → 做空',
    direction: 'short',
    enabled: true,
    expectedWinRate: 55,
    conditions: {
      priceChange1m: { min: 0.3 },    // 1分钟涨幅 > 0.3%
      rsi: { min: 50 },               // RSI > 50
    },
    maxLeverage: 3,
    tpAtrMultiple: 1.5,
    slAtrMultiple: 1,
  },
  {
    id: 'anomaly_momentum_reversal_short',
    name: '动量反转做空',
    description: '5分钟暴涨后出现滞涨信号 → 做空',
    direction: 'short',
    enabled: true,
    expectedWinRate: 60,
    conditions: {
      priceChange5m: { min: 1.5 },
      rsi: { min: 55, max: 75 },
      macdHistUp: false,              // MACD 柱开始下降
    },
    maxLeverage: 5,
    tpAtrMultiple: 2.5,
    slAtrMultiple: 1.5,
  },
  {
    id: 'anomaly_deep_overbought',
    name: '深度超买回落',
    description: 'RSI 极度超买 + 价格远超 EMA → 强力回调',
    direction: 'short',
    enabled: true,
    expectedWinRate: 68,
    conditions: {
      rsi: { min: 75 },               // RSI > 75
      priceVsEma20: { min: 1.5 },     // 价格高于 EMA20 1.5%+
      mom10: { min: 1.0 },
    },
    maxLeverage: 5,
    tpAtrMultiple: 3,
    slAtrMultiple: 2,
  },
  {
    id: 'anomaly_volume_spike_pump',
    name: '放量急涨逃顶',
    description: '成交量暴增 + 价格急涨 → 做空逃顶',
    direction: 'short',
    enabled: true,
    expectedWinRate: 58,
    conditions: {
      volumeSpike: { min: 3 },
      priceChange1m: { min: 0.5 },
      rsi: { min: 50 },
    },
    maxLeverage: 3,
    tpAtrMultiple: 1.5,
    slAtrMultiple: 1,
  },
];

// ============================================================
// 策略匹配逻辑
// ============================================================

/**
 * 匹配异动策略
 * @param ticker MarketScanner 的 Ticker 数据
 * @param indicators DynamicKlineService 计算的指标
 */
export function matchAnomalyStrategies(
  ticker: SymbolTicker,
  indicators: DynamicIndicators
): AnomalyStrategyMatch {
  for (const strategy of ANOMALY_STRATEGIES) {
    if (!strategy.enabled) continue;
    
    const match = evaluateStrategy(strategy, ticker, indicators);
    if (match) {
      return {
        matched: true,
        strategy,
        side: strategy.direction === 'long' ? 'LONG' : 'SHORT',
        confidence: strategy.expectedWinRate,
        reason: `${strategy.name}: ${strategy.description}`,
      };
    }
  }
  
  return { matched: false };
}

/**
 * 评估单个策略是否匹配
 */
function evaluateStrategy(
  strategy: AnomalyStrategy,
  ticker: SymbolTicker,
  indicators: DynamicIndicators
): boolean {
  const { conditions } = strategy;
  
  // 检查价格异动条件
  if (conditions.priceChange1m) {
    if (conditions.priceChange1m.min !== undefined && ticker.priceChange1m < conditions.priceChange1m.min) {
      return false;
    }
    if (conditions.priceChange1m.max !== undefined && ticker.priceChange1m > conditions.priceChange1m.max) {
      return false;
    }
  }
  
  if (conditions.priceChange5m) {
    if (conditions.priceChange5m.min !== undefined && ticker.priceChange5m < conditions.priceChange5m.min) {
      return false;
    }
    if (conditions.priceChange5m.max !== undefined && ticker.priceChange5m > conditions.priceChange5m.max) {
      return false;
    }
  }
  
  // 检查 RSI 条件
  if (conditions.rsi) {
    if (conditions.rsi.min !== undefined && indicators.rsi < conditions.rsi.min) {
      return false;
    }
    if (conditions.rsi.max !== undefined && indicators.rsi > conditions.rsi.max) {
      return false;
    }
  }
  
  // 检查布林带位置
  if (conditions.bbPosition && indicators.bbPosition !== conditions.bbPosition) {
    return false;
  }
  
  // 检查布林带宽度
  if (conditions.bbWidth) {
    if (conditions.bbWidth.min !== undefined && indicators.bbWidth < conditions.bbWidth.min) {
      return false;
    }
    if (conditions.bbWidth.max !== undefined && indicators.bbWidth > conditions.bbWidth.max) {
      return false;
    }
  }
  
  // 检查动量条件
  if (conditions.mom5) {
    if (conditions.mom5.min !== undefined && indicators.mom5 < conditions.mom5.min) {
      return false;
    }
    if (conditions.mom5.max !== undefined && indicators.mom5 > conditions.mom5.max) {
      return false;
    }
  }
  
  if (conditions.mom10) {
    if (conditions.mom10.min !== undefined && indicators.mom10 < conditions.mom10.min) {
      return false;
    }
    if (conditions.mom10.max !== undefined && indicators.mom10 > conditions.mom10.max) {
      return false;
    }
  }
  
  // 检查趋势条件
  if (conditions.trend && indicators.trend !== conditions.trend) {
    return false;
  }
  
  // 检查价格相对 EMA 偏离
  if (conditions.priceVsEma20) {
    if (conditions.priceVsEma20.min !== undefined && indicators.priceVsEma20 < conditions.priceVsEma20.min) {
      return false;
    }
    if (conditions.priceVsEma20.max !== undefined && indicators.priceVsEma20 > conditions.priceVsEma20.max) {
      return false;
    }
  }
  
  // 检查成交量飙升
  if (conditions.volumeSpike) {
    if (conditions.volumeSpike.min !== undefined && ticker.volumeSpike < conditions.volumeSpike.min) {
      return false;
    }
  }
  
  // 检查 MACD 条件
  if (conditions.macdHistUp !== undefined && indicators.macdHistUp !== conditions.macdHistUp) {
    return false;
  }
  
  // 所有条件都满足
  return true;
}

/**
 * 获取所有启用的策略
 */
export function getEnabledAnomalyStrategies(): AnomalyStrategy[] {
  return ANOMALY_STRATEGIES.filter(s => s.enabled);
}

/**
 * 获取策略风控参数
 */
export function getStrategyRiskParams(strategyId: string): {
  maxLeverage: number;
  tpAtrMultiple: number;
  slAtrMultiple: number;
} | null {
  const strategy = ANOMALY_STRATEGIES.find(s => s.id === strategyId);
  if (!strategy) return null;
  
  return {
    maxLeverage: strategy.maxLeverage,
    tpAtrMultiple: strategy.tpAtrMultiple,
    slAtrMultiple: strategy.slAtrMultiple,
  };
}
