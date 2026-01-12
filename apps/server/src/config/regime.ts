/**
 * Regime config (indicator-first)
 */

export type RegimeMethod = 'indicator' | 'llm';

export const REGIME_CONFIG = {
  method: (process.env.REGIME_METHOD as RegimeMethod) || 'indicator',
  lookbackDaysForQuantile: 14,  // 缩短回看窗口，更敏感于近期趋势
  minDwellBars: 2,              // 最短驻留 2 根 1h
  voteWindow: 3,                // 最近 3 根 1h 需 >=2 票
  highVolPct: 0.75,             // 降低高波动阈值
  lowVolPct: 0.25,
  trendUpPct: 0.55,             // 降低上涨趋势阈值 (55% -> 更容易触发)
  trendDownPct: 0.45,           // 提高下跌趋势阈值 (45% -> 更容易触发)
  extremeUpPct: 0.85,           // 降低极端阈值
  extremeDownPct: 0.15,
  fourHourOpposePct: 0.6,       // 降低 4h 反向降级阈值
} as const;

export type RegimeConfig = typeof REGIME_CONFIG;
