/**
 * 策略配置中心
 * 
 * 所有策略的定义、条件、适用场景和开关
 * 前端可以实时查看和控制策略启用状态
 */

export interface StrategyConfig {
  id: string;                    // 策略唯一ID
  name: string;                  // 策略名称
  description: string;           // 策略描述
  direction: 'long' | 'short';   // 交易方向
  holdingPeriod: '10m' | '30m';  // 持仓周期 (10分钟或30分钟)
  enabled: boolean;              // 是否启用
  
  // 适用条件
  sessions: ('asia' | 'europe' | 'us' | 'late')[];  // 适用时段
  regimes: ('BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE')[];  // 适用行情
  
  // 历史统计
  historicalWinRate: number;     // 历史胜率 (%)
  historicalTrades: number;      // 历史交易数
  
  // 运行时统计 (实时更新)
  stats: {
    totalTrades: number;
    wins: number;
    losses: number;
    winRate: number;
    lastUpdated: number;
  };
  
  // 条件参数 (用于匹配)
  conditions: {
    rsiMin?: number;
    rsiMax?: number;
    momMin?: number;        // 动量最小值
    momMax?: number;        // 动量最大值
    momPeriod?: number;     // 动量周期 (3/5/10/20)
    bbPosition?: 'above_upper' | 'below_lower' | 'middle';
    bbWidthMax?: number;    // BB宽度最大值
    volumeRatioMin?: number;
    volumeRatioMax?: number;
    atrSpike?: boolean;     // ATR放大
    doji?: boolean;         // Doji形态
    belowEma?: boolean;     // 价格在EMA下方
    aboveEma?: boolean;     // 价格在EMA上方
  };
}

// 12个精英策略 (胜率>60%)
export const ELITE_STRATEGIES: StrategyConfig[] = [
  // ===== 核心高胜率策略 (>70%) =====
  {
    id: 'long_cycle_up',
    name: '长周期涨',
    description: '20根K线涨幅>1.5%时做空，利用超涨回调',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia', 'europe', 'us', 'late'],
    regimes: ['BULLISH', 'SIDEWAYS', 'VOLATILE'],
    historicalWinRate: 82,
    historicalTrades: 45,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { momMin: 1.5, momPeriod: 20 },
  },
  {
    id: 'late_drop',
    name: '晚间下跌',
    description: '晚间时段(21:00-08:00 UTC)下跌>0.4%时做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['late'],
    regimes: ['BEARISH', 'SIDEWAYS'],
    historicalWinRate: 71,
    historicalTrades: 38,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { momMax: -0.4, momPeriod: 10 },
  },
  {
    id: 'us_overbought',
    name: '美盘超涨',
    description: '美盘时段涨幅>0.7%时做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    regimes: ['BULLISH', 'VOLATILE'],
    historicalWinRate: 71,
    historicalTrades: 42,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { momMin: 0.7, momPeriod: 10 },
  },
  
  // ===== 高胜率策略 (65-70%) =====
  {
    id: 'doji_long',
    name: 'Doji多',
    description: 'Doji形态+下跌>0.3%时做多(非亚盘)',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe', 'us', 'late'],
    regimes: ['BEARISH', 'SIDEWAYS'],
    historicalWinRate: 69,
    historicalTrades: 35,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { doji: true, momMax: -0.3, momPeriod: 5 },
  },
  {
    id: 'bb_narrow_long',
    name: 'BB收窄多',
    description: 'BB宽度<2%且价格触下轨时做多(非亚盘)',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe', 'us', 'late'],
    regimes: ['SIDEWAYS'],
    historicalWinRate: 67,
    historicalTrades: 48,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { bbPosition: 'below_lower', bbWidthMax: 2 },
  },
  {
    id: 'low_vol_drop',
    name: '缩量跌',
    description: '成交量<60%均值且下跌>0.3%时做多(非亚盘)',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe', 'us', 'late'],
    regimes: ['BEARISH', 'SIDEWAYS'],
    historicalWinRate: 65,
    historicalTrades: 40,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { volumeRatioMax: 0.6, momMax: -0.3, momPeriod: 5 },
  },
  {
    id: 'overbought_pullback',
    name: '超涨回调',
    description: '10根K线涨幅>1%时做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia', 'europe', 'us', 'late'],
    regimes: ['BULLISH', 'VOLATILE'],
    historicalWinRate: 65,
    historicalTrades: 52,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { momMin: 1.0, momPeriod: 10 },
  },
  
  // ===== 中等胜率策略 (60-65%) =====
  {
    id: 'us_rsi_low',
    name: '美盘RSI低',
    description: '美盘时段RSI<30时做多',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['us'],
    regimes: ['BEARISH', 'SIDEWAYS'],
    historicalWinRate: 64,
    historicalTrades: 28,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { rsiMax: 30 },
  },
  {
    id: 'vol_spike_reversal',
    name: '波动反转多',
    description: 'ATR放大+下跌>0.3%时做多(非亚盘)',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe', 'us', 'late'],
    regimes: ['VOLATILE'],
    historicalWinRate: 64,
    historicalTrades: 33,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { atrSpike: true, momMax: -0.3, momPeriod: 5 },
  },
  {
    id: 'below_ema_long',
    name: 'EMA下多',
    description: '价格在EMA20下方+RSI<40+下跌>0.2%时做多(非亚盘)',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe', 'us', 'late'],
    regimes: ['BEARISH', 'SIDEWAYS'],
    historicalWinRate: 64,
    historicalTrades: 36,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { belowEma: true, rsiMax: 40, momMax: -0.2, momPeriod: 5 },
  },
  {
    id: 'bb_rsi_short',
    name: 'BB+RSI空',
    description: '价格突破BB上轨+RSI>68+涨幅>0.2%时做空',
    direction: 'short',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['asia', 'europe', 'us', 'late'],
    regimes: ['BULLISH', 'VOLATILE'],
    historicalWinRate: 62,
    historicalTrades: 44,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { bbPosition: 'above_upper', rsiMin: 68, momMin: 0.2, momPeriod: 5 },
  },
  {
    id: 'bb_rsi_long',
    name: 'BB+RSI多',
    description: '价格触BB下轨+RSI<32+下跌>0.2%时做多(非亚盘)',
    direction: 'long',
    holdingPeriod: '10m',
    enabled: true,
    sessions: ['europe', 'us', 'late'],
    regimes: ['BEARISH', 'SIDEWAYS'],
    historicalWinRate: 61,
    historicalTrades: 41,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: { bbPosition: 'below_lower', rsiMax: 32, momMax: -0.2, momPeriod: 5 },
  },
];

// 策略管理器
class StrategyManager {
  private strategies: Map<string, StrategyConfig> = new Map();
  
  constructor() {
    // 加载所有策略
    for (const strategy of ELITE_STRATEGIES) {
      this.strategies.set(strategy.id, { ...strategy });
    }
  }
  
  // 获取所有策略
  getAllStrategies(): StrategyConfig[] {
    return Array.from(this.strategies.values());
  }
  
  // 获取启用的策略
  getEnabledStrategies(): StrategyConfig[] {
    return this.getAllStrategies().filter(s => s.enabled);
  }
  
  // 获取单个策略
  getStrategy(id: string): StrategyConfig | undefined {
    return this.strategies.get(id);
  }
  
  // 启用/禁用策略
  setStrategyEnabled(id: string, enabled: boolean): boolean {
    const strategy = this.strategies.get(id);
    if (strategy) {
      strategy.enabled = enabled;
      return true;
    }
    return false;
  }
  
  // 批量设置策略状态
  setStrategiesEnabled(ids: string[], enabled: boolean): void {
    for (const id of ids) {
      this.setStrategyEnabled(id, enabled);
    }
  }
  
  // 更新策略统计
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
  
  // 重置策略统计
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
  
  // 获取策略统计摘要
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
  
  // 检查策略是否匹配当前条件
  matchStrategy(
    strategyId: string,
    session: string,
    regime: string,
  ): boolean {
    const strategy = this.strategies.get(strategyId);
    if (!strategy || !strategy.enabled) return false;
    
    // 检查时段
    if (!strategy.sessions.includes(session as any)) return false;
    
    // 检查行情
    if (!strategy.regimes.includes(regime as any)) return false;
    
    return true;
  }
}

// 导出单例 (BTC 策略)
export const strategyManager = new StrategyManager();

// 导出策略ID到名称的映射
export const STRATEGY_NAMES: Record<string, string> = {};
for (const s of ELITE_STRATEGIES) {
  STRATEGY_NAMES[s.id] = s.name;
  STRATEGY_NAMES[s.name] = s.name; // 也支持用名称查找
}

// ===== BTC 因子策略管理器 =====
import { BTC_ELITE_STRATEGIES, type BtcStrategyConfig as BtcFactorStrategy } from './btc-strategies.js';

// 别名兼容
const BTC_FACTOR_STRATEGIES = BTC_ELITE_STRATEGIES;

// 因子到时段的映射
const SESSION_FACTOR_MAP: Record<string, string> = {
  'asia_session': 'asia',
  'europe_session': 'europe',
  'us_session': 'us',
  'late_session': 'late',
};

// 因子到行情的映射
const REGIME_FACTOR_MAP: Record<string, string> = {
  'sideways': 'SIDEWAYS',
  'volatile': 'VOLATILE',
  'bullish_regime': 'BULLISH',
  'bearish_regime': 'BEARISH',
};

// 从因子中提取时段限制
function extractSessionsFromFactors(factors: string[]): string[] {
  const sessions: string[] = [];
  for (const factor of factors) {
    if (SESSION_FACTOR_MAP[factor]) {
      sessions.push(SESSION_FACTOR_MAP[factor]);
    }
  }
  // 如果没有时段因子，则适用所有时段
  return sessions.length > 0 ? sessions : ['asia', 'europe', 'us', 'late'];
}

// 从因子中提取行情限制
function extractRegimesFromFactors(factors: string[]): string[] {
  const regimes: string[] = [];
  for (const factor of factors) {
    if (REGIME_FACTOR_MAP[factor]) {
      regimes.push(REGIME_FACTOR_MAP[factor]);
    }
  }
  // 如果没有行情因子，则适用所有行情
  return regimes.length > 0 ? regimes : ['BULLISH', 'BEARISH', 'SIDEWAYS', 'VOLATILE'];
}

// 将 BTC 因子策略适配为通用 StrategyConfig 格式
function adaptBtcFactorStrategy(btcStrategy: BtcFactorStrategy): StrategyConfig {
  const sessions = extractSessionsFromFactors(btcStrategy.factors);
  const regimes = extractRegimesFromFactors(btcStrategy.factors);
  
  return {
    id: btcStrategy.id,
    name: btcStrategy.name,
    description: `因子: ${btcStrategy.factors.join(' + ')} | 胜率: ${btcStrategy.historicalWinRate}%`,
    direction: btcStrategy.direction,
    holdingPeriod: btcStrategy.holdingPeriod as '10m' | '30m',
    enabled: btcStrategy.enabled,
    sessions, // 从因子中提取
    regimes,  // 从因子中提取
    historicalWinRate: btcStrategy.historicalWinRate,
    historicalTrades: btcStrategy.historicalTrades || 0,
    stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
    conditions: {}, // 因子策略不用 conditions
  };
}

class BtcFactorStrategyManager {
  private strategies: Map<string, StrategyConfig> = new Map();
  private factorStrategies: Map<string, BtcFactorStrategy> = new Map();
  
  constructor() {
    for (const strategy of BTC_FACTOR_STRATEGIES) {
      this.strategies.set(strategy.id, adaptBtcFactorStrategy(strategy));
      this.factorStrategies.set(strategy.id, { ...strategy });
    }
  }
  
  getAllStrategies(): StrategyConfig[] {
    return Array.from(this.strategies.values());
  }
  
  getEnabledStrategies(): StrategyConfig[] {
    return this.getAllStrategies().filter(s => s.enabled);
  }
  
  getEnabledFactorStrategies(): BtcFactorStrategy[] {
    return Array.from(this.factorStrategies.values()).filter(s => s.enabled);
  }
  
  getStrategy(id: string): StrategyConfig | undefined {
    return this.strategies.get(id);
  }
  
  getFactorStrategy(id: string): BtcFactorStrategy | undefined {
    return this.factorStrategies.get(id);
  }
  
  setStrategyEnabled(id: string, enabled: boolean): boolean {
    const strategy = this.strategies.get(id);
    const factorStrategy = this.factorStrategies.get(id);
    if (strategy && factorStrategy) {
      strategy.enabled = enabled;
      factorStrategy.enabled = enabled;
      return true;
    }
    return false;
  }
  
  setStrategiesEnabled(ids: string[], enabled: boolean): void {
    for (const id of ids) {
      this.setStrategyEnabled(id, enabled);
    }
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
    
    const bySession: Record<string, number> = { asia: 0, europe: 0, us: 0, late: 0 };
    const byDirection: Record<string, number> = { long: 0, short: 0 };
    
    for (const s of enabled) {
      // 因子策略适用所有时段
      bySession.asia++;
      bySession.europe++;
      bySession.us++;
      bySession.late++;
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
      avgWinRate: Math.round(avgWinRate * 10) / 10,
    };
  }
}

// BTC 因子策略管理器单例
export const btcFactorStrategyManager = new BtcFactorStrategyManager();

// ===== ETH 策略管理器 =====
import { ETH_ELITE_STRATEGIES, EthStrategyConfig } from './eth-strategies.js';

// 将 ETH 策略适配为通用 StrategyConfig 格式
function adaptEthStrategy(ethStrategy: EthStrategyConfig): StrategyConfig {
  // 从 factors 中提取行情限制
  const regimes = extractRegimesFromFactors(ethStrategy.factors);
  
  return {
    id: ethStrategy.id,
    name: ethStrategy.name,
    description: ethStrategy.description,
    direction: ethStrategy.direction,
    holdingPeriod: ethStrategy.holdingPeriod,
    enabled: ethStrategy.enabled,
    sessions: ethStrategy.sessions,
    regimes, // 从 factors 中提取
    historicalWinRate: ethStrategy.historicalWinRate,
    historicalTrades: ethStrategy.historicalTrades,
    stats: ethStrategy.stats,
    conditions: {}, // ETH策略使用 factors，这里留空
  };
}

class EthStrategyManager {
  private strategies: Map<string, StrategyConfig> = new Map();
  
  constructor() {
    // 加载所有 ETH 策略
    for (const strategy of ETH_ELITE_STRATEGIES) {
      this.strategies.set(strategy.id, adaptEthStrategy(strategy));
    }
  }
  
  getAllStrategies(): StrategyConfig[] {
    return Array.from(this.strategies.values());
  }
  
  getEnabledStrategies(): StrategyConfig[] {
    return this.getAllStrategies().filter(s => s.enabled);
  }
  
  getStrategy(id: string): StrategyConfig | undefined {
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
  
  setStrategiesEnabled(ids: string[], enabled: boolean): void {
    for (const id of ids) {
      this.setStrategyEnabled(id, enabled);
    }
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

// ETH 策略管理器单例
export const ethStrategyManager = new EthStrategyManager();

// 根据 symbol 获取对应的策略管理器
// BTC 现在使用新的因子策略管理器
export function getStrategyManager(symbol?: string) {
  const sym = (symbol || 'BTCUSDT').toUpperCase();
  if (sym.includes('ETH')) {
    return ethStrategyManager;
  }
  // BTC 使用因子策略管理器
  return btcFactorStrategyManager;
}
