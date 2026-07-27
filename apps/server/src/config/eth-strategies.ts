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

// ETH 策略列表 (动态添加，初始为空)
export const ETH_ELITE_STRATEGIES: EthStrategyConfig[] = [];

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
