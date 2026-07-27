/**
 * Regime config (indicator-first)
 */

export type RegimeMethod = 'indicator' | 'llm';

export const REGIME_CONFIG = {
  method: (process.env.REGIME_METHOD as RegimeMethod) || 'indicator',
  lookbackDaysForQuantile: 14,  // 回看窗口 14 天
  minDwellBars: 3,              // 最短驻留 3 根 1h (保持灵敏)
  voteWindow: 5,                // 投票窗口 5 根
  voteThreshold: 3,             // 需要 3/5 票才能确认趋势
  highVolPct: 0.75,             // 高波动阈值
  lowVolPct: 0.25,
  trendUpPct: 0.55,             // 上涨趋势阈值 (55%)
  trendDownPct: 0.45,           // 下跌趋势阈值 (45%)
  extremeUpPct: 0.85,           // 极端上涨阈值
  extremeDownPct: 0.15,         // 极端下跌阈值
  fourHourOpposePct: 0.55,      // 4h 反向降级阈值
  // 业界最佳实践: 平滑 + 趋势延续确认
  useVoting: true,              // 启用投票平滑
  trendContinuation: true,      // 趋势延续模式: 趋势中小回调不切换
} as const;

export type RegimeConfig = typeof REGIME_CONFIG;
