/**
 * 策略配置中心
 * 
 * 所有策略的定义、条件、适用场景和开关
 * 前端可以实时查看和控制策略启用状态
 */

// 行情类型 - 支持旧类型和 HMM 类型
export type RegimeType = 
  | 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE'
  | 'Squeeze' | 'Range' | 'Weak Trend' | 'Strong Trend' | 'Choppy High-Vol' | 'Volatility Spike';

// 结构化因子定义 - 用于精确传递因子参数
export interface StructuredFactor {
  id: string;      // 因子ID，如 'PIN_SHORT', 'RSI_OVERBOUGHT'
  value: number;   // 因子参数值，如 2.5, 70
}

export interface StrategyConfig {
  id: string;                    // 策略唯一ID
  name: string;                  // 策略名称
  description: string;           // 策略描述
  direction: 'long' | 'short';   // 交易方向
  holdingPeriod: '3m' | '5m' | '10m' | '15m' | '30m';  // 持仓周期 (3/5/10/15/30分钟)
  enabled: boolean;              // 是否启用
  
  // 适用条件
  sessions: ('asia' | 'europe' | 'us' | 'late')[];  // 适用时段
  regimes: RegimeType[];  // 适用行情 (支持旧类型和 HMM 类型)
  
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
  
  // 条件参数 (用于匹配) - 旧版兼容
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
  
  // 结构化因子列表 - 新版精确参数传递
  // 如: [{ id: 'PIN_SHORT', value: 2.5 }, { id: 'VOL_SHRINK', value: 0.5 }]
  structuredFactors?: StructuredFactor[];
}

// 策略列表 (动态添加，初始为空)
export const ELITE_STRATEGIES: StrategyConfig[] = [];

import { strategyPersistence } from '../services/StrategyPersistence.js';

function persistStrategyEnabled(
  strategy: StrategyConfig,
  symbol: string,
  enabled: boolean,
): boolean {
  const updated = { ...strategy, enabled };
  return strategyPersistence.updateEnabled(strategy.id, enabled)
    || strategyPersistence.saveStrategy(updated, symbol);
}

// 策略管理器
class StrategyManager {
  private strategies: Map<string, StrategyConfig> = new Map();
  private symbol: string;
  private initialized: boolean = false;
  
  constructor(symbol: string = 'BTCUSDT') {
    this.symbol = symbol;
    // 加载硬编码策略
    for (const strategy of ELITE_STRATEGIES) {
      this.strategies.set(strategy.id, { ...strategy });
    }
  }
  
  // 延迟初始化 - 加载持久化策略
  async initialize() {
    if (this.initialized) return;
    
    try {
      const savedStrategies = strategyPersistence.loadStrategies(this.symbol);
      
      for (const strategy of savedStrategies) {
        this.strategies.set(strategy.id, strategy);
      }
      
      this.initialized = true;
      console.log(`[StrategyManager] ${this.symbol} 加载了 ${savedStrategies.length} 个持久化策略`);
    } catch (error) {
      console.error('[StrategyManager] 加载持久化策略失败:', error);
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
      if (!persistStrategyEnabled(strategy, this.symbol, enabled)) {
        return false;
      }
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
  
  // 删除策略
  deleteStrategy(id: string): boolean {
    const deleted = this.strategies.delete(id);
    if (deleted) {
      // 同步删除持久化数据
      strategyPersistence.deleteStrategy(id);
    }
    return deleted;
  }
  
  // 添加新策略 (支持可选 symbol 参数，默认使用管理器的 symbol)
  addStrategy(strategy: StrategyConfig, symbol?: string): boolean {
    // 检查 id 是否已存在
    if (this.strategies.has(strategy.id)) {
      return false;
    }
    this.strategies.set(strategy.id, { ...strategy });
    
    // 同步保存到持久化存储
    strategyPersistence.saveStrategy(strategy, symbol || this.symbol);
    
    return true;
  }
  
  // 启用/禁用策略 (并持久化)
  setStrategyEnabledWithPersist(id: string, enabled: boolean): boolean {
    return this.setStrategyEnabled(id, enabled);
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

// 因子到行情的映射 (HMM 6种行情)
const REGIME_FACTOR_MAP: Record<string, string> = {
  // HMM 行情类型
  'squeeze': 'Squeeze',                 // 挤压盘整
  'range': 'Range',                     // 区间震荡
  'weak_trend': 'Weak Trend',           // 弱势趋势
  'strong_trend': 'Strong Trend',       // 强势趋势
  'choppy_high_vol': 'Choppy High-Vol', // 高波震荡
  'volatility_spike': 'Volatility Spike', // 剧烈波动
};

type SessionType = 'asia' | 'europe' | 'us' | 'late';

// 从因子中提取时段限制
function extractSessionsFromFactors(factors: string[]): SessionType[] {
  const sessions: SessionType[] = [];
  for (const factor of factors) {
    const mapped = SESSION_FACTOR_MAP[factor];
    if (mapped) {
      sessions.push(mapped as SessionType);
    }
  }
  // 如果没有时段因子，则适用所有时段
  return sessions.length > 0 ? sessions : ['asia', 'europe', 'us', 'late'];
}

// 从因子中提取行情限制
function extractRegimesFromFactors(factors: string[]): RegimeType[] {
  const regimes: RegimeType[] = [];
  for (const factor of factors) {
    const mapped = REGIME_FACTOR_MAP[factor];
    if (mapped) {
      regimes.push(mapped as RegimeType);
    }
  }
  // 如果没有行情因子，则适用所有 HMM 行情
  return regimes.length > 0 ? regimes : [
    'Squeeze', 'Range', 'Weak Trend', 'Strong Trend', 'Choppy High-Vol', 'Volatility Spike'
  ];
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
  private initialized: boolean = false;
  
  constructor() {
    for (const strategy of BTC_FACTOR_STRATEGIES) {
      this.strategies.set(strategy.id, adaptBtcFactorStrategy(strategy));
      this.factorStrategies.set(strategy.id, { ...strategy });
    }
  }

  private toFactorStrategy(
    strategy: StrategyConfig & { factors?: string[] },
  ): BtcFactorStrategy | null {
    if (!strategy.factors || strategy.factors.length === 0) {
      return null;
    }
    return {
      id: strategy.id,
      name: strategy.name,
      description: strategy.description,
      direction: strategy.direction,
      holdingPeriod: '10m',
      enabled: strategy.enabled,
      sessions: strategy.sessions as ('asia' | 'europe' | 'us' | 'late')[],
      regimes: strategy.regimes,
      historicalWinRate: strategy.historicalWinRate,
      historicalTrades: strategy.historicalTrades,
      factors: strategy.factors,
      structuredFactors: (strategy as any).structuredFactors,
      stats: strategy.stats,
    };
  }

  private upsertStrategy(strategy: StrategyConfig & { factors?: string[] }): void {
    this.strategies.set(strategy.id, { ...strategy });
    const factorStrategy = this.toFactorStrategy(strategy);
    if (factorStrategy) {
      this.factorStrategies.set(strategy.id, factorStrategy);
    } else {
      this.factorStrategies.delete(strategy.id);
    }
  }
  
  // 延迟初始化 - 加载持久化策略
  async initialize() {
    if (this.initialized) return;
    
    try {
      const savedStrategies = strategyPersistence.loadStrategies('BTCUSDT');
      
      for (const strategy of savedStrategies) {
        this.upsertStrategy(strategy as StrategyConfig & { factors?: string[] });
      }
      
      this.initialized = true;
      console.log(`[BtcFactorStrategyManager] 加载了 ${savedStrategies.length} 个持久化策略 (因子策略: ${this.factorStrategies.size})`);
    } catch (error) {
      console.error('[BtcFactorStrategyManager] 加载持久化策略失败:', error);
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
    if (strategy) {
      if (!persistStrategyEnabled(strategy, 'BTCUSDT', enabled)) {
        return false;
      }
      strategy.enabled = enabled;
      // 也更新 factorStrategies 中的状态
      const factorStrategy = this.factorStrategies.get(id);
      if (factorStrategy) {
        factorStrategy.enabled = enabled;
      }
      return true;
    }
    return false;
  }
  
  setStrategiesEnabled(ids: string[], enabled: boolean): void {
    for (const id of ids) {
      this.setStrategyEnabled(id, enabled);
    }
  }
  
  // 删除策略
  deleteStrategy(id: string): boolean {
    this.factorStrategies.delete(id);
    const deleted = this.strategies.delete(id);
    if (deleted) {
      // 同步删除持久化数据
      strategyPersistence.deleteStrategy(id);
    }
    return deleted;
  }
  
  // 添加新策略 (支持 factors 字段)
  addStrategy(strategy: StrategyConfig & { factors?: string[] }, symbol: string = 'BTCUSDT'): boolean {
    if (this.strategies.has(strategy.id)) {
      return false;
    }
    this.upsertStrategy(strategy);
    
    // 同步保存到持久化存储 - 使用传入的 symbol
    strategyPersistence.saveStrategy(strategy, symbol);
    
    return true;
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
  private initialized: boolean = false;
  
  constructor() {
    // 加载所有 ETH 策略
    for (const strategy of ETH_ELITE_STRATEGIES) {
      this.strategies.set(strategy.id, adaptEthStrategy(strategy));
    }
  }
  
  // 延迟初始化 - 加载持久化策略
  async initialize() {
    if (this.initialized) return;
    
    try {
      const savedStrategies = strategyPersistence.loadStrategies('ETHUSDT');
      
      for (const strategy of savedStrategies) {
        this.strategies.set(strategy.id, strategy);
      }
      
      this.initialized = true;
      console.log(`[EthStrategyManager] 加载了 ${savedStrategies.length} 个持久化策略`);
    } catch (error) {
      console.error('[EthStrategyManager] 加载持久化策略失败:', error);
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
      if (!persistStrategyEnabled(strategy, 'ETHUSDT', enabled)) {
        return false;
      }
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
  
  // 删除策略
  deleteStrategy(id: string): boolean {
    const deleted = this.strategies.delete(id);
    if (deleted) {
      // 同步删除持久化数据
      strategyPersistence.deleteStrategy(id);
    }
    return deleted;
  }
  
  // 添加新策略 (symbol 参数为了与 BtcFactorStrategyManager 接口一致，但 ETH 始终使用 ETHUSDT)
  addStrategy(strategy: StrategyConfig, _symbol?: string): boolean {
    if (this.strategies.has(strategy.id)) {
      return false;
    }
    this.strategies.set(strategy.id, { ...strategy });
    
    // 同步保存到持久化存储 - ETH 策略始终保存为 ETHUSDT
    strategyPersistence.saveStrategy(strategy, 'ETHUSDT');
    
    return true;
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

// 初始化所有策略管理器 (加载持久化策略)
export async function initializeStrategyManagers() {
  await Promise.all([
    strategyManager.initialize(),
    btcFactorStrategyManager.initialize(),
    ethStrategyManager.initialize(),
  ]);
  console.log('[StrategyManagers] 所有策略管理器初始化完成');
}
