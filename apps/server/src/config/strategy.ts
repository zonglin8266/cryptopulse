/**
 * CryptoPulse V3 - 策略参数配置
 * 
 * Tasks 8, 10, 11 Integrated: Advanced Intelligence & Strategy Layer
 * 
 * 分层混合架构:
 * 1. AI 负责低频宏观定调 (每 15 分钟)
 * 2. 算法根据定调结果动态切换策略逻辑
 * 3. 提供三种风险偏好供用户选择
 */

// ============================================================
// 风险档位配置 (Risk Profiles)
// ============================================================

/**
 * 风险档位参数
 * - CONSERVATIVE: 保守型 - 更严格的阈值，更少的信号
 * - BALANCED: 均衡型 - 标准参数，适合大多数市场
 * - AGGRESSIVE: 激进型 - 放宽阈值，更多的信号
 */
export interface RiskProfileParams {
  rsiPeriod: number;      // RSI 周期
  bbDev: number;          // 布林带标准差
  rsiOverbought: number;  // RSI 超买阈值
  rsiOversold: number;    // RSI 超卖阈值
}

export const RISK_PROFILES: Record<RiskProfile, RiskProfileParams> = {
  CONSERVATIVE: {
    rsiPeriod: 14,
    bbDev: 2.5,          // 更宽的布林带
    rsiOverbought: 75,   // 更高的超买阈值
    rsiOversold: 25,     // 更低的超卖阈值
  },
  BALANCED: {
    rsiPeriod: 14,
    bbDev: 2.0,          // 标准布林带
    rsiOverbought: 70,   // 标准超买
    rsiOversold: 30,     // 标准超卖
  },
  AGGRESSIVE: {
    rsiPeriod: 7,        // 更短周期，更敏感
    bbDev: 1.8,          // 更窄的布林带
    rsiOverbought: 80,   // 更高才认定超买
    rsiOversold: 20,     // 更低才认定超卖
  },
};

/**
 * 风险档位类型
 */
export type RiskProfile = 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE';

/**
 * 所有风险档位
 */
export const ALL_RISK_PROFILES: RiskProfile[] = ['CONSERVATIVE', 'BALANCED', 'AGGRESSIVE'];

// ============================================================
// 市场状态配置 (Market Regimes)
// ============================================================

/**
 * 市场状态
 * - BULLISH: 单边上涨 - 只做多
 * - BEARISH: 单边下跌 - 只做空
 * - SIDEWAYS: 震荡市 - 高抛低吸
 * - VOLATILE: 熔断/极端风险 - 禁止开单
 */
export const MARKET_REGIMES = {
  BULLISH: 'BULLISH',   // 单边上涨
  BEARISH: 'BEARISH',   // 单边下跌
  SIDEWAYS: 'SIDEWAYS', // 震荡
  VOLATILE: 'VOLATILE', // 熔断/极端风险
} as const;

export type MarketRegime = typeof MARKET_REGIMES[keyof typeof MARKET_REGIMES];

// ============================================================
// 策略信号类型
// ============================================================

/**
 * 策略信号类型
 */
export type StrategySignalType = 'CALL' | 'PUT' | 'NEUTRAL';

/**
 * 单个风险档位的分析结果
 */
export interface ProfileAnalysis {
  signal: StrategySignalType;   // 信号方向
  confidence: number;           // 置信度 (0-100)
  regime: MarketRegime;         // 当前市场状态
  rsi: number | null;           // RSI 值
  bollingerPB: number | null;   // 布林带 %B
  cvdTrend: 'bullish' | 'bearish' | 'neutral';  // CVD 趋势
  reasons: string[];            // 触发原因
}

/**
 * 多风险档位分析结果
 */
export type MultiProfileAnalysis = {
  [key in RiskProfile]: ProfileAnalysis;
};

// ============================================================
// 熔断配置 (Circuit Breaker)
// ============================================================

/**
 * 熔断配置
 */
export const CIRCUIT_BREAKER = {
  /** 触发熔断的振幅阈值 (%) */
  AMPLITUDE_THRESHOLD: 1.5,
  
  /** 熔断持续时间 (毫秒) */
  DURATION_MS: 15 * 60 * 1000,  // 15 分钟
  
  /** Redis Key */
  REDIS_KEY: 'MARKET:REGIME',
  
  /** 熔断 Redis Key */
  CIRCUIT_BREAKER_KEY: 'MARKET:CIRCUIT_BREAKER',
} as const;

// ============================================================
// 宏观分析配置 (Macro Analysis)
// ============================================================

/**
 * 宏观分析配置
 */
export const MACRO_ANALYSIS = {
  /** 分析间隔 (毫秒) */
  INTERVAL_MS: 15 * 60 * 1000,  // 每 15 分钟
  
  /** 1H K线数量 (24根 = 1天) */
  KLINES_1H_COUNT: 24,
  
  /** 4H K线数量 (6根 = 1天) */
  KLINES_4H_COUNT: 6,
  
  /** Redis TTL (秒) */
  REDIS_TTL: 15 * 60,  // 15 分钟
} as const;

// ============================================================
// 策略调整系数 (根据市场状态)
// ============================================================

/**
 * 牛市策略调整
 * - 只做多 (Buy the Dip)
 * - 放宽 RSI 超卖条件
 */
export const BULLISH_ADJUSTMENTS = {
  /** RSI 超卖调整值 (原阈值 + 此值) */
  RSI_OVERSOLD_OFFSET: 15,  // 比如 30 + 15 = 45
  
  /** 只在中轨或下轨附近开多 */
  REQUIRE_LOWER_BB: true,
  
  /** CVD 必须为正 (资金流入) */
  REQUIRE_POSITIVE_CVD: true,
  
  /** 禁止做空 */
  ALLOW_PUT: false,
};

/**
 * 熊市策略调整
 * - 只做空 (Sell the Rally)
 * - 放宽 RSI 超买条件
 */
export const BEARISH_ADJUSTMENTS = {
  /** RSI 超买调整值 (原阈值 - 此值) */
  RSI_OVERBOUGHT_OFFSET: 15,  // 比如 70 - 15 = 55
  
  /** 只在中轨或上轨附近开空 */
  REQUIRE_UPPER_BB: true,
  
  /** CVD 必须为负 (资金流出) */
  REQUIRE_NEGATIVE_CVD: true,
  
  /** 禁止做多 */
  ALLOW_CALL: false,
};

/**
 * 震荡市策略
 * - 高抛低吸
 * - 使用严格的 RSI 阈值
 */
export const SIDEWAYS_ADJUSTMENTS = {
  /** 需要严格触及布林带上下轨 */
  REQUIRE_BB_EXTREMES: true,
  
  /** 允许双向交易 */
  ALLOW_CALL: true,
  ALLOW_PUT: true,
};
