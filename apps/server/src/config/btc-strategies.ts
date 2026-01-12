/**
 * BTC 独立策略配置
 * 
 * 基于 3 个月历史网格回测 (2026-01-11 更新)
 * 使用与服务器 RegimeService 一致的行情判断逻辑
 * 筛选胜率 >= 64% 且信号数 >= 15 的因子组合
 * 所有策略使用 10 分钟持仓周期
 */

export interface BtcStrategyConfig {
  id: string;
  name: string;
  description: string;
  direction: 'long' | 'short';
  holdingPeriod: '10m';
  enabled: boolean;
  sessions: ('asia' | 'europe' | 'us' | 'late')[];
  historicalWinRate: number;
  historicalTrades: number;
  factors: string[];  // 因子组合
  stats: {
    totalTrades: number;
    wins: number;
    losses: number;
    winRate: number;
    lastUpdated: number;
  };
}

// BTC 高胜率策略 (胜率 >= 64%, 信号数 >= 15)
// 基于 2026-01-11 服务器行情逻辑的 3 个月回测结果
export const BTC_ELITE_STRATEGIES: BtcStrategyConfig[] = [
  // ===== 🏆 顶级策略 (>=80%) =====
  {
    id: 'btc_bb_above_uptrend_bullish_late_short',
    name: 'BB上轨上+上涨趋势空(牛市晚盘)',
    description: 'BB上轨上 + 上涨趋势 + BULLISH行情 + 晚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 81.3,
    historicalTrades: 16,
    factors: ['bb_above_upper', 'uptrend', 'bullish_regime', 'late_session'],
    stats: { totalTrades: 16, wins: 13, losses: 3, winRate: 81.3, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_doji_uptrend_bullish_asia_short',
    name: 'Doji+上涨趋势空(牛市亚盘)',
    description: 'Doji形态 + 上涨趋势 + BULLISH行情 + 亚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia'],
    historicalWinRate: 80.0,
    historicalTrades: 20,
    factors: ['doji', 'uptrend', 'bullish_regime', 'asia_session'],
    stats: { totalTrades: 20, wins: 16, losses: 4, winRate: 80.0, lastUpdated: 1736589600000 },
  },

  // ===== ⭐ 高胜率策略 (75-80%) =====
  {
    id: 'btc_bb_above_bullish_late_short',
    name: 'BB上轨上空(牛市晚盘)',
    description: 'BB上轨上 + BULLISH行情 + 晚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 78.3,
    historicalTrades: 23,
    factors: ['bb_above_upper', 'bullish_regime', 'late_session'],
    stats: { totalTrades: 23, wins: 18, losses: 5, winRate: 78.3, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_mom_neg_doji_volatile_asia_long',
    name: '动量跌+Doji多(波动亚盘)',
    description: '5期动量<-0.3% + Doji形态 + VOLATILE行情 + 亚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia'],
    historicalWinRate: 76.5,
    historicalTrades: 17,
    factors: ['mom5_neg', 'doji', 'volatile', 'asia_session'],
    stats: { totalTrades: 17, wins: 13, losses: 4, winRate: 76.5, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_bb_deep_ema_bearish_late_long',
    name: 'BB下轨+深EMA下多(熊市晚盘)',
    description: 'BB触下轨 + 低于EMA20>0.5% + BEARISH行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 75.0,
    historicalTrades: 16,
    factors: ['bb_touch_lower', 'deep_below_ema20', 'bearish_regime', 'late_session'],
    stats: { totalTrades: 16, wins: 12, losses: 4, winRate: 75.0, lastUpdated: 1736589600000 },
  },

  // ===== ✅ 优质策略 (72-75%) =====
  {
    id: 'btc_bb_above_uptrend_volatile_europe_short',
    name: 'BB上轨上+上涨趋势空(波动欧盘)',
    description: 'BB上轨上 + 上涨趋势 + VOLATILE行情 + 欧盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 72.7,
    historicalTrades: 33,
    factors: ['bb_above_upper', 'uptrend', 'volatile', 'europe_session'],
    stats: { totalTrades: 33, wins: 24, losses: 9, winRate: 72.7, lastUpdated: 1736589600000 },
  },

  // ===== 📈 稳定策略 (70-72%) =====
  {
    id: 'btc_deep_ema_uptrend_bullish_us_short',
    name: '深EMA上+上涨趋势空(牛市美盘)',
    description: '高于EMA20>0.5% + 上涨趋势 + BULLISH行情 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 71.1,
    historicalTrades: 38,
    factors: ['deep_above_ema20', 'uptrend', 'bullish_regime', 'us_session'],
    stats: { totalTrades: 38, wins: 27, losses: 11, winRate: 71.1, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_mom_pos_uptrend_volatile_europe_short',
    name: '动量涨+上涨趋势空(波动欧盘)',
    description: '5期动量>0.3% + 上涨趋势 + VOLATILE行情 + 欧盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 70.6,
    historicalTrades: 68,
    factors: ['mom5_pos', 'uptrend', 'volatile', 'europe_session'],
    stats: { totalTrades: 68, wins: 48, losses: 20, winRate: 70.6, lastUpdated: 1736589600000 },
  },

  // ===== 🔹 可靠策略 (68-70%) =====
  {
    id: 'btc_bb_above_volatile_europe_short',
    name: 'BB上轨上空(波动欧盘)',
    description: 'BB上轨上 + VOLATILE行情 + 欧盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 69.4,
    historicalTrades: 49,
    factors: ['bb_above_upper', 'volatile', 'europe_session'],
    stats: { totalTrades: 49, wins: 34, losses: 15, winRate: 69.4, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_mom_pos_uptrend_bullish_late_short',
    name: '动量涨+上涨趋势空(牛市晚盘)',
    description: '5期动量>0.3% + 上涨趋势 + BULLISH行情 + 晚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 69.0,
    historicalTrades: 29,
    factors: ['mom5_pos', 'uptrend', 'bullish_regime', 'late_session'],
    stats: { totalTrades: 29, wins: 20, losses: 9, winRate: 69.0, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_bb_above_uptrend_sideways_us_short',
    name: 'BB上轨上+上涨趋势空(震荡美盘)',
    description: 'BB上轨上 + 上涨趋势 + SIDEWAYS行情 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 68.9,
    historicalTrades: 90,
    factors: ['bb_above_upper', 'uptrend', 'sideways', 'us_session'],
    stats: { totalTrades: 90, wins: 62, losses: 28, winRate: 68.9, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_doji_uptrend_bullish_us_short',
    name: 'Doji+上涨趋势空(牛市美盘)',
    description: 'Doji形态 + 上涨趋势 + BULLISH行情 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 68.0,
    historicalTrades: 25,
    factors: ['doji', 'uptrend', 'bullish_regime', 'us_session'],
    stats: { totalTrades: 25, wins: 17, losses: 8, winRate: 68.0, lastUpdated: 1736589600000 },
  },

  // ===== 🎯 美盘无行情限制策略 (61-70%) =====
  // 这些策略不依赖行情条件，更容易触发
  {
    id: 'btc_vol_spike_up_rsi_high_us_short',
    name: '放量涨+RSI高空(美盘)',
    description: '成交量放大 + RSI 60-70 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 69.8,
    historicalTrades: 53,
    factors: ['vol_spike_up', 'rsi_high', 'us_session'],
    stats: { totalTrades: 53, wins: 37, losses: 16, winRate: 69.8, lastUpdated: Date.now() },
  },
  {
    id: 'btc_doji_bb_above_us_short',
    name: 'Doji+BB上轨上空(美盘)',
    description: 'Doji形态 + BB上轨上 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 64.3,
    historicalTrades: 14,
    factors: ['doji', 'bb_above_upper', 'us_session'],
    stats: { totalTrades: 14, wins: 9, losses: 5, winRate: 64.3, lastUpdated: Date.now() },
  },
  {
    id: 'btc_doji_rsi_high_us_short',
    name: 'Doji+RSI高空(美盘)',
    description: 'Doji形态 + RSI 60-70 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 63.4,
    historicalTrades: 41,
    factors: ['doji', 'rsi_high', 'us_session'],
    stats: { totalTrades: 41, wins: 26, losses: 15, winRate: 63.4, lastUpdated: Date.now() },
  },
  {
    id: 'btc_bb_above_rsi_high_us_short',
    name: 'BB上轨上+RSI高空(美盘)',
    description: 'BB上轨上 + RSI 60-70 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 61.3,
    historicalTrades: 106,
    factors: ['bb_above_upper', 'rsi_high', 'us_session'],
    stats: { totalTrades: 106, wins: 65, losses: 41, winRate: 61.3, lastUpdated: Date.now() },
  },

  // ===== 📊 合格策略 (66-68%) =====
  {
    name: 'BB下轨下+深度跌多(熊市欧盘)',
    description: 'BB下轨下 + 5期动量<-0.5% + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 67.9,
    historicalTrades: 28,
    factors: ['bb_below_lower', 'mom5_deep_neg', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 28, wins: 19, losses: 9, winRate: 67.9, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_mom_neg_vol_bearish_europe_long',
    name: '动量跌+放量多(熊市欧盘)',
    description: '5期动量<-0.3% + 放量下跌 + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 67.9,
    historicalTrades: 28,
    factors: ['mom5_neg', 'vol_spike_down', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 28, wins: 19, losses: 9, winRate: 67.9, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_doji_mom_pos_sideways_us_short',
    name: 'Doji+动量涨空(震荡美盘)',
    description: 'Doji形态 + 5期动量>0.3% + SIDEWAYS行情 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 66.7,
    historicalTrades: 18,
    factors: ['doji', 'mom5_pos', 'sideways', 'us_session'],
    stats: { totalTrades: 18, wins: 12, losses: 6, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_doji_mom10_pos_bearish_us_short',
    name: 'Doji+10期动量涨空(熊市美盘)',
    description: 'Doji形态 + 10期动量>0.5% + BEARISH行情 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 66.7,
    historicalTrades: 24,
    factors: ['doji', 'mom10_pos', 'bearish_regime', 'us_session'],
    stats: { totalTrades: 24, wins: 16, losses: 8, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_rsi_bb_bearish_us_long',
    name: 'RSI回升+BB下轨多(熊市美盘)',
    description: 'RSI 30-40回升 + BB触下轨 + BEARISH行情 + 美盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 66.7,
    historicalTrades: 30,
    factors: ['rsi_recovering', 'bb_touch_lower', 'bearish_regime', 'us_session'],
    stats: { totalTrades: 30, wins: 20, losses: 10, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_rsi_recovering_bearish_late_long',
    name: 'RSI回升多(熊市晚盘)',
    description: 'RSI 30-40回升 + BEARISH行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 66.7,
    historicalTrades: 21,
    factors: ['rsi_recovering', 'bearish_regime', 'late_session'],
    stats: { totalTrades: 21, wins: 14, losses: 7, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_rsi_ema_bearish_late_long',
    name: 'RSI回升+EMA下多(熊市晚盘)',
    description: 'RSI 30-40回升 + 低于EMA20 + BEARISH行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 66.7,
    historicalTrades: 21,
    factors: ['rsi_recovering', 'below_ema20', 'bearish_regime', 'late_session'],
    stats: { totalTrades: 21, wins: 14, losses: 7, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_rsi_downtrend_bearish_late_long',
    name: 'RSI回升+下跌趋势多(熊市晚盘)',
    description: 'RSI 30-40回升 + 下跌趋势 + BEARISH行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 66.7,
    historicalTrades: 18,
    factors: ['rsi_recovering', 'downtrend', 'bearish_regime', 'late_session'],
    stats: { totalTrades: 18, wins: 12, losses: 6, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_bb_deep_ema_volatile_europe_long',
    name: 'BB下轨+深EMA下多(波动欧盘)',
    description: 'BB触下轨 + 低于EMA20>0.5% + VOLATILE行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 66.7,
    historicalTrades: 36,
    factors: ['bb_touch_lower', 'deep_below_ema20', 'volatile', 'europe_session'],
    stats: { totalTrades: 36, wins: 24, losses: 12, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_bb_below_deep_neg_volatile_europe_long',
    name: 'BB下轨下+深度跌多(波动欧盘)',
    description: 'BB下轨下 + 5期动量<-0.5% + VOLATILE行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 66.7,
    historicalTrades: 30,
    factors: ['bb_below_lower', 'mom5_deep_neg', 'volatile', 'europe_session'],
    stats: { totalTrades: 30, wins: 20, losses: 10, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'btc_bb_mom10_neg_volatile_europe_long',
    name: 'BB下轨+10期跌多(波动欧盘)',
    description: 'BB触下轨 + 10期动量<-0.5% + VOLATILE行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 66.2,
    historicalTrades: 74,
    factors: ['bb_touch_lower', 'mom10_neg', 'volatile', 'europe_session'],
    stats: { totalTrades: 74, wins: 49, losses: 25, winRate: 66.2, lastUpdated: 1736589600000 },
  },
];

// BTC 策略管理器
class BtcStrategyManager {
  private strategies: Map<string, BtcStrategyConfig> = new Map();
  
  constructor() {
    for (const strategy of BTC_ELITE_STRATEGIES) {
      this.strategies.set(strategy.id, { ...strategy });
    }
  }
  
  getAllStrategies(): BtcStrategyConfig[] {
    return Array.from(this.strategies.values());
  }
  
  getEnabledStrategies(): BtcStrategyConfig[] {
    return this.getAllStrategies().filter(s => s.enabled);
  }
  
  getStrategy(id: string): BtcStrategyConfig | undefined {
    return this.strategies.get(id);
  }
  
  setStrategyEnabled(id: string, enabled: boolean): boolean {
    const strategy = this.strategies.get(id);
    if (strategy) {
      strategy.enabled = enabled;
      return true;
    }
    return false;
  }
  
  updateStrategyStats(id: string, result: 'WIN' | 'LOSS'): void {
    const strategy = this.strategies.get(id);
    if (strategy) {
      strategy.stats.totalTrades++;
      if (result === 'WIN') {
        strategy.stats.wins++;
      } else {
        strategy.stats.losses++;
      }
      strategy.stats.winRate = strategy.stats.totalTrades > 0
        ? (strategy.stats.wins / strategy.stats.totalTrades) * 100
        : 0;
      strategy.stats.lastUpdated = Date.now();
    }
  }
  
  resetStrategyStats(id?: string): void {
    if (id) {
      const strategy = this.strategies.get(id);
      if (strategy) {
        strategy.stats = { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 };
      }
    } else {
      for (const strategy of this.strategies.values()) {
        strategy.stats = { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 };
      }
    }
  }
  
  getStatsSummary(): {
    total: number;
    enabled: number;
    bySession: Record<string, number>;
    byDirection: Record<string, number>;
    avgWinRate: number;
  } {
    const strategies = this.getAllStrategies();
    const enabled = strategies.filter(s => s.enabled);
    
    const bySession: Record<string, number> = {};
    const byDirection: Record<string, number> = { long: 0, short: 0 };
    
    for (const s of enabled) {
      for (const session of s.sessions) {
        bySession[session] = (bySession[session] || 0) + 1;
      }
      byDirection[s.direction]++;
    }
    
    const avgWinRate = enabled.length > 0
      ? enabled.reduce((sum, s) => sum + s.historicalWinRate, 0) / enabled.length
      : 0;
    
    return {
      total: strategies.length,
      enabled: enabled.length,
      bySession,
      byDirection,
      avgWinRate,
    };
  }
}

export const btcStrategyManager = new BtcStrategyManager();

// BTC 策略名称映射
export const BTC_STRATEGY_NAMES: Record<string, string> = {};
for (const s of BTC_ELITE_STRATEGIES) {
  BTC_STRATEGY_NAMES[s.id] = s.name;
  BTC_STRATEGY_NAMES[s.name] = s.name;
}
