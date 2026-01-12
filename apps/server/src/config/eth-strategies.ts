/**
 * ETH 独立策略配置
 * 
 * 基于 3 个月历史网格回测 (2026-01-11 更新)
 * 使用与服务器 RegimeService 一致的行情判断逻辑
 * 筛选胜率 >= 66% 且信号数 >= 20 的因子组合
 * 所有策略使用 10 分钟持仓周期
 */

export interface EthStrategyConfig {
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

// ETH 高胜率策略 (胜率 >= 66%, 信号数 >= 20)
// 基于 2026-01-11 服务器行情逻辑的 3 个月回测结果
export const ETH_ELITE_STRATEGIES: EthStrategyConfig[] = [
  // ===== ⭐ 高胜率策略 (75-80%) =====
  {
    id: 'eth_deep_ema_uptrend_volatile_europe_short',
    name: '深EMA上+上涨趋势空(波动欧盘)',
    description: '高于EMA20>0.5% + 上涨趋势 + VOLATILE行情 + 欧盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 78.6,
    historicalTrades: 28,
    factors: ['deep_above_ema20', 'uptrend', 'volatile', 'europe_session'],
    stats: { totalTrades: 28, wins: 22, losses: 6, winRate: 78.6, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_above_uptrend_volatile_europe_short',
    name: 'BB上轨上+上涨趋势空(波动欧盘)',
    description: 'BB上轨上 + 上涨趋势 + VOLATILE行情 + 欧盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 76.0,
    historicalTrades: 25,
    factors: ['bb_above_upper', 'uptrend', 'volatile', 'europe_session'],
    stats: { totalTrades: 25, wins: 19, losses: 6, winRate: 76.0, lastUpdated: 1736589600000 },
  },

  // ===== ✅ 优质策略 (72-75%) =====
  {
    id: 'eth_bb_uptrend_volatile_europe_short',
    name: 'BB上轨+上涨趋势空(波动欧盘)',
    description: 'BB触上轨 + 上涨趋势 + VOLATILE行情 + 欧盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 74.2,
    historicalTrades: 31,
    factors: ['bb_touch_upper', 'uptrend', 'volatile', 'europe_session'],
    stats: { totalTrades: 31, wins: 23, losses: 8, winRate: 74.2, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_deep_ema_uptrend_sideways_late_short',
    name: '深EMA上+上涨趋势空(震荡晚盘)',
    description: '高于EMA20>0.5% + 上涨趋势 + SIDEWAYS行情 + 晚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 74.1,
    historicalTrades: 27,
    factors: ['deep_above_ema20', 'uptrend', 'sideways', 'late_session'],
    stats: { totalTrades: 27, wins: 20, losses: 7, winRate: 74.1, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_above_uptrend_sideways_late_short',
    name: 'BB上轨上+上涨趋势空(震荡晚盘)',
    description: 'BB上轨上 + 上涨趋势 + SIDEWAYS行情 + 晚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 73.3,
    historicalTrades: 45,
    factors: ['bb_above_upper', 'uptrend', 'sideways', 'late_session'],
    stats: { totalTrades: 45, wins: 33, losses: 12, winRate: 73.3, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_uptrend_volatile_late_short',
    name: 'BB上轨+上涨趋势空(波动晚盘)',
    description: 'BB触上轨 + 上涨趋势 + VOLATILE行情 + 晚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 73.0,
    historicalTrades: 63,
    factors: ['bb_touch_upper', 'uptrend', 'volatile', 'late_session'],
    stats: { totalTrades: 63, wins: 46, losses: 17, winRate: 73.0, lastUpdated: 1736589600000 },
  },

  // ===== 🎯 美盘无行情限制策略 (66-73%) =====
  // 这些策略不依赖行情条件，更容易触发
  {
    id: 'eth_hammer_bb_touch_lower_us_long',
    name: '锤子线+BB下轨多(美盘)',
    description: '锤子线形态 + BB触下轨 + 美盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 72.2,
    historicalTrades: 18,
    factors: ['hammer', 'bb_touch_lower', 'us_session'],
    stats: { totalTrades: 18, wins: 13, losses: 5, winRate: 72.2, lastUpdated: Date.now() },
  },
  {
    id: 'eth_hammer_mom5_neg_us_long',
    name: '锤子线+动量跌多(美盘)',
    description: '锤子线形态 + 5期动量<-0.3% + 美盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 71.4,
    historicalTrades: 21,
    factors: ['hammer', 'mom5_neg', 'us_session'],
    stats: { totalTrades: 21, wins: 15, losses: 6, winRate: 71.4, lastUpdated: Date.now() },
  },
  {
    id: 'eth_bb_above_rsi_high_us_short',
    name: 'BB上轨上+RSI高空(美盘)',
    description: 'BB上轨上 + RSI 60-70 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 69.5,
    historicalTrades: 95,
    factors: ['bb_above_upper', 'rsi_high', 'us_session'],
    stats: { totalTrades: 95, wins: 66, losses: 29, winRate: 69.5, lastUpdated: Date.now() },
  },

  // ===== 📈 稳定策略 (70-72%) =====
  {
    name: 'Doji+强动量空(熊市美盘)',
    description: 'Doji形态 + 5期动量>0.5% + BEARISH行情 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 71.4,
    historicalTrades: 21,
    factors: ['doji', 'mom5_strong_pos', 'bearish_regime', 'us_session'],
    stats: { totalTrades: 21, wins: 15, losses: 6, winRate: 71.4, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_doji_mom_bearish_us_short',
    name: 'Doji+动量空(熊市美盘)',
    description: 'Doji形态 + 5期动量>0.3% + BEARISH行情 + 美盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    historicalWinRate: 70.3,
    historicalTrades: 37,
    factors: ['doji', 'mom5_pos', 'bearish_regime', 'us_session'],
    stats: { totalTrades: 37, wins: 26, losses: 11, winRate: 70.3, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_above_sideways_late_short',
    name: 'BB上轨上空(震荡晚盘)',
    description: 'BB上轨上 + SIDEWAYS行情 + 晚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 70.0,
    historicalTrades: 60,
    factors: ['bb_above_upper', 'sideways', 'late_session'],
    stats: { totalTrades: 60, wins: 42, losses: 18, winRate: 70.0, lastUpdated: 1736589600000 },
  },

  // ===== 🔹 可靠策略 (68-70%) =====
  {
    id: 'eth_bb_deep_ema_bearish_europe_long',
    name: 'BB下轨+深EMA下多(熊市欧盘)',
    description: 'BB触下轨 + 低于EMA20>0.5% + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 69.1,
    historicalTrades: 55,
    factors: ['bb_touch_lower', 'deep_below_ema20', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 55, wins: 38, losses: 17, winRate: 69.1, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_mom_vol_bearish_europe_long',
    name: '动量跌+放量多(熊市欧盘)',
    description: '5期动量<-0.5% + 放量下跌 + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 68.8,
    historicalTrades: 32,
    factors: ['mom5_deep_neg', 'vol_spike_down', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 32, wins: 22, losses: 10, winRate: 68.8, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_doji_uptrend_sideways_asia_short',
    name: 'Doji+上涨趋势空(震荡亚盘)',
    description: 'Doji形态 + 上涨趋势 + SIDEWAYS行情 + 亚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia'],
    historicalWinRate: 68.8,
    historicalTrades: 48,
    factors: ['doji', 'uptrend', 'sideways', 'asia_session'],
    stats: { totalTrades: 48, wins: 33, losses: 15, winRate: 68.8, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_doji_mom10_sideways_asia_short',
    name: 'Doji+10期动量空(震荡亚盘)',
    description: 'Doji形态 + 10期动量>0.5% + SIDEWAYS行情 + 亚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia'],
    historicalWinRate: 68.0,
    historicalTrades: 25,
    factors: ['doji', 'mom10_pos', 'sideways', 'asia_session'],
    stats: { totalTrades: 25, wins: 17, losses: 8, winRate: 68.0, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_deep_ema_volatile_late_long',
    name: 'BB下轨+深EMA下多(波动晚盘)',
    description: 'BB触下轨 + 低于EMA20>0.5% + VOLATILE行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 68.0,
    historicalTrades: 50,
    factors: ['bb_touch_lower', 'deep_below_ema20', 'volatile', 'late_session'],
    stats: { totalTrades: 50, wins: 34, losses: 16, winRate: 68.0, lastUpdated: 1736589600000 },
  },

  // ===== 📊 合格策略 (66-68%) =====
  {
    id: 'eth_bb_uptrend_volatile_europe_short2',
    name: 'BB上轨+上涨趋势空(波动欧盘)2',
    description: 'BB触上轨 + 上涨趋势 + VOLATILE行情 + 欧盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 67.6,
    historicalTrades: 74,
    factors: ['bb_touch_upper', 'uptrend', 'volatile', 'europe_session'],
    stats: { totalTrades: 74, wins: 50, losses: 24, winRate: 67.6, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_rsi_downtrend_bearish_europe_long',
    name: 'RSI回升+下跌趋势多(熊市欧盘)',
    description: 'RSI 30-40回升 + 下跌趋势 + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 67.4,
    historicalTrades: 46,
    factors: ['rsi_recovering', 'downtrend', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 46, wins: 31, losses: 15, winRate: 67.4, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_ema_downtrend_bearish_late_long',
    name: 'EMA下+下跌趋势多(熊市晚盘)',
    description: '低于EMA20 + 下跌趋势 + BEARISH行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 66.7,
    historicalTrades: 99,
    factors: ['below_ema20', 'downtrend', 'bearish_regime', 'late_session'],
    stats: { totalTrades: 99, wins: 66, losses: 33, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_deep_neg_bearish_europe_long',
    name: 'BB下轨+深度跌多(熊市欧盘)',
    description: 'BB触下轨 + 5期动量<-0.5% + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 66.7,
    historicalTrades: 66,
    factors: ['bb_touch_lower', 'mom5_deep_neg', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 66, wins: 44, losses: 22, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_below_deep_neg_volatile_late_long',
    name: 'BB下轨下+深度跌多(波动晚盘)',
    description: 'BB下轨下 + 5期动量<-0.5% + VOLATILE行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 66.7,
    historicalTrades: 27,
    factors: ['bb_below_lower', 'mom5_deep_neg', 'volatile', 'late_session'],
    stats: { totalTrades: 27, wins: 18, losses: 9, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_downtrend_bearish_late_long',
    name: 'BB下轨+下跌趋势多(熊市晚盘)',
    description: 'BB触下轨 + 下跌趋势 + BEARISH行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 66.0,
    historicalTrades: 50,
    factors: ['bb_touch_lower', 'downtrend', 'bearish_regime', 'late_session'],
    stats: { totalTrades: 50, wins: 33, losses: 17, winRate: 66.0, lastUpdated: 1736589600000 },
  },

  // ===== 📝 补充策略 (64-66%) - 扩大信号覆盖 =====
  {
    id: 'eth_bb_above_volatile_europe_short',
    name: 'BB上轨上空(波动欧盘)',
    description: 'BB上轨上 + VOLATILE行情 + 欧盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 74.2,
    historicalTrades: 31,
    factors: ['bb_above_upper', 'volatile', 'europe_session'],
    stats: { totalTrades: 31, wins: 23, losses: 8, winRate: 74.2, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_mom_vol_volatile_late_long',
    name: '动量跌+放量多(波动晚盘)',
    description: '5期动量<-0.5% + 放量下跌 + VOLATILE行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 73.7,
    historicalTrades: 19,
    factors: ['mom5_deep_neg', 'vol_spike_down', 'volatile', 'late_session'],
    stats: { totalTrades: 19, wins: 14, losses: 5, winRate: 73.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_ema_hammer_bearish_late_long',
    name: 'EMA下+锤子线多(熊市晚盘)',
    description: '低于EMA20 + 锤子线 + BEARISH行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 68.8,
    historicalTrades: 16,
    factors: ['below_ema20', 'hammer', 'bearish_regime', 'late_session'],
    stats: { totalTrades: 16, wins: 11, losses: 5, winRate: 68.8, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_rsi_bb_bearish_asia_long',
    name: 'RSI回升+BB下轨多(熊市亚盘)',
    description: 'RSI 30-40回升 + BB触下轨 + BEARISH行情 + 亚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia'],
    historicalWinRate: 66.7,
    historicalTrades: 18,
    factors: ['rsi_recovering', 'bb_touch_lower', 'bearish_regime', 'asia_session'],
    stats: { totalTrades: 18, wins: 12, losses: 6, winRate: 66.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_below_deep_neg_bearish_europe_long',
    name: 'BB下轨下+深度跌多(熊市欧盘)',
    description: 'BB下轨下 + 5期动量<-0.5% + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 65.9,
    historicalTrades: 41,
    factors: ['bb_below_lower', 'mom5_deep_neg', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 41, wins: 27, losses: 14, winRate: 65.9, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_deep_ema_bearish_asia_long',
    name: 'BB下轨+深EMA下多(熊市亚盘)',
    description: 'BB触下轨 + 低于EMA20>0.5% + BEARISH行情 + 亚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia'],
    historicalWinRate: 65.8,
    historicalTrades: 79,
    factors: ['bb_touch_lower', 'deep_below_ema20', 'bearish_regime', 'asia_session'],
    stats: { totalTrades: 79, wins: 52, losses: 27, winRate: 65.8, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_deep_neg_bearish_late_long',
    name: 'BB下轨+深度跌多(熊市晚盘)',
    description: 'BB触下轨 + 5期动量<-0.5% + BEARISH行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 65.7,
    historicalTrades: 35,
    factors: ['bb_touch_lower', 'mom5_deep_neg', 'bearish_regime', 'late_session'],
    stats: { totalTrades: 35, wins: 23, losses: 12, winRate: 65.7, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_volatile_late_short',
    name: 'BB上轨空(波动晚盘)',
    description: 'BB触上轨 + VOLATILE行情 + 晚盘时段做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 65.2,
    historicalTrades: 138,
    factors: ['bb_touch_upper', 'volatile', 'late_session'],
    stats: { totalTrades: 138, wins: 90, losses: 48, winRate: 65.2, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_downtrend_bearish_europe_long',
    name: 'BB下轨+下跌趋势多(熊市欧盘)',
    description: 'BB触下轨 + 下跌趋势 + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 64.9,
    historicalTrades: 57,
    factors: ['bb_touch_lower', 'downtrend', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 57, wins: 37, losses: 20, winRate: 64.9, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_ema_downtrend_bearish_europe_long',
    name: 'EMA下+下跌趋势多(熊市欧盘)',
    description: '低于EMA20 + 下跌趋势 + BEARISH行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 64.6,
    historicalTrades: 65,
    factors: ['below_ema20', 'downtrend', 'bearish_regime', 'europe_session'],
    stats: { totalTrades: 65, wins: 42, losses: 23, winRate: 64.6, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_downtrend_volatile_late_long',
    name: 'BB下轨+下跌趋势多(波动晚盘)',
    description: 'BB触下轨 + 下跌趋势 + VOLATILE行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 64.5,
    historicalTrades: 31,
    factors: ['bb_touch_lower', 'downtrend', 'volatile', 'late_session'],
    stats: { totalTrades: 31, wins: 20, losses: 11, winRate: 64.5, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_ema_downtrend_volatile_late_long',
    name: 'EMA下+下跌趋势多(波动晚盘)',
    description: '低于EMA20 + 下跌趋势 + VOLATILE行情 + 晚盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    historicalWinRate: 64.3,
    historicalTrades: 42,
    factors: ['below_ema20', 'downtrend', 'volatile', 'late_session'],
    stats: { totalTrades: 42, wins: 27, losses: 15, winRate: 64.3, lastUpdated: 1736589600000 },
  },
  {
    id: 'eth_bb_deep_ema_volatile_europe_long',
    name: 'BB下轨+深EMA下多(波动欧盘)',
    description: 'BB触下轨 + 低于EMA20>0.5% + VOLATILE行情 + 欧盘时段做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe'],
    historicalWinRate: 64.2,
    historicalTrades: 53,
    factors: ['bb_touch_lower', 'deep_below_ema20', 'volatile', 'europe_session'],
    stats: { totalTrades: 53, wins: 34, losses: 19, winRate: 64.2, lastUpdated: 1736589600000 },
  },
];

// ETH 策略管理器
class EthStrategyManager {
  private strategies: Map<string, EthStrategyConfig> = new Map();
  
  constructor() {
    for (const strategy of ETH_ELITE_STRATEGIES) {
      this.strategies.set(strategy.id, { ...strategy });
    }
  }
  
  getAllStrategies(): EthStrategyConfig[] {
    return Array.from(this.strategies.values());
  }
  
  getEnabledStrategies(): EthStrategyConfig[] {
    return this.getAllStrategies().filter(s => s.enabled);
  }
  
  getStrategy(id: string): EthStrategyConfig | undefined {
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

export const ethStrategyManager = new EthStrategyManager();

// ETH 策略名称映射
export const ETH_STRATEGY_NAMES: Record<string, string> = {};
for (const s of ETH_ELITE_STRATEGIES) {
  ETH_STRATEGY_NAMES[s.id] = s.name;
  ETH_STRATEGY_NAMES[s.name] = s.name;
}
