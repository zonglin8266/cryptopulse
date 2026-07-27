/**
 * RiskPolicy - 组合风控服务
 * 
 * 功能:
 * - 单笔风控: 最大亏损限制
 * - 品种风控: 单品种敞口限制
 * - 组合风控: 总敞口、相关性约束
 * - 日度熔断: 日亏损、最大回撤
 */

import { log } from '../utils/logger.js';
import type { RiskMode } from './AutopilotSqliteService.js';

// ============================================================
// 类型定义
// ============================================================
export interface Position {
  symbol: string;
  side: 'LONG' | 'SHORT';
  notionalValue: number;  // 名义价值
  pnl: number;
  leverage: number;
}

export interface RiskCheckInput {
  riskMode: RiskMode;
  accountBalance: number;
  peakBalance: number;
  dailyPnl: number;
  consecutiveLosses: number;
  positions: Position[];
  newPosition?: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    notionalValue: number;
    leverage: number;
  };
}

export interface RiskCheckResult {
  allowed: boolean;
  reason?: string;
  breakers: {
    dailyLoss: boolean;
    maxDrawdown: boolean;
    consecutiveLoss: boolean;
    maxExposure: boolean;
    symbolConcentration: boolean;
    correlation: boolean;
  };
  metrics: {
    totalExposure: number;
    exposurePercent: number;
    symbolExposures: Record<string, number>;
    netDelta: number;       // 多头 - 空头
    longExposure: number;
    shortExposure: number;
    currentDrawdown: number;
    dailyLossPercent: number;
  };
}

// ============================================================
// 风控配置
// ============================================================
const RISK_LIMITS: Record<RiskMode, {
  maxDailyLoss: number;       // 最大日亏损比例
  maxDrawdown: number;        // 最大回撤比例
  maxConsecutiveLoss: number; // 最大连亏次数
  maxTotalExposure: number;   // 最大总敞口比例
  maxSymbolExposure: number;  // 单品种最大敞口比例
  maxNetDelta: number;        // 最大净 Delta 比例
  maxCorrelatedExposure: number; // 相关品种最大敞口
}> = {
  conservative: {
    maxDailyLoss: 0.03,
    maxDrawdown: 0.05,
    maxConsecutiveLoss: 3,
    maxTotalExposure: 0.3,
    maxSymbolExposure: 0.15,
    maxNetDelta: 0.2,
    maxCorrelatedExposure: 0.25,
  },
  balanced: {
    maxDailyLoss: 0.05,
    maxDrawdown: 0.10,
    maxConsecutiveLoss: 5,
    maxTotalExposure: 0.5,
    maxSymbolExposure: 0.2,
    maxNetDelta: 0.35,
    maxCorrelatedExposure: 0.4,
  },
  aggressive: {
    maxDailyLoss: 0.08,
    maxDrawdown: 0.15,
    maxConsecutiveLoss: 7,
    maxTotalExposure: 0.7,
    maxSymbolExposure: 0.3,
    maxNetDelta: 0.5,
    maxCorrelatedExposure: 0.6,
  },
};

// 相关性分组 (同组内的品种视为相关)
const CORRELATION_GROUPS: Record<string, string[]> = {
  BTC: ['BTC-USDT-SWAP'],
  ETH: ['ETH-USDT-SWAP'],
  L1: ['SOL-USDT-SWAP', 'AVAX-USDT-SWAP', 'ADA-USDT-SWAP', 'DOT-USDT-SWAP', 'ATOM-USDT-SWAP', 'NEAR-USDT-SWAP', 'APT-USDT-SWAP', 'SUI-USDT-SWAP', 'SEI-USDT-SWAP'],
  L2: ['ARB-USDT-SWAP', 'OP-USDT-SWAP', 'MATIC-USDT-SWAP', 'IMX-USDT-SWAP'],
  DEFI: ['UNI-USDT-SWAP', 'AAVE-USDT-SWAP', 'MKR-USDT-SWAP', 'CRV-USDT-SWAP', 'LDO-USDT-SWAP', 'SNX-USDT-SWAP', 'COMP-USDT-SWAP', 'SUSHI-USDT-SWAP'],
  MEME: ['DOGE-USDT-SWAP', 'PEPE-USDT-SWAP', 'WIF-USDT-SWAP', 'BLUR-USDT-SWAP'],
  NFT: ['SAND-USDT-SWAP', 'MANA-USDT-SWAP', 'AXS-USDT-SWAP', 'ENS-USDT-SWAP'],
};

// ============================================================
// RiskPolicy
// ============================================================
class RiskPolicy {
  /**
   * 综合风控检查
   */
  check(input: RiskCheckInput): RiskCheckResult {
    const limits = RISK_LIMITS[input.riskMode];
    const { accountBalance, peakBalance, dailyPnl, consecutiveLosses, positions, newPosition } = input;

    // 初始化结果
    const result: RiskCheckResult = {
      allowed: true,
      breakers: {
        dailyLoss: false,
        maxDrawdown: false,
        consecutiveLoss: false,
        maxExposure: false,
        symbolConcentration: false,
        correlation: false,
      },
      metrics: {
        totalExposure: 0,
        exposurePercent: 0,
        symbolExposures: {},
        netDelta: 0,
        longExposure: 0,
        shortExposure: 0,
        currentDrawdown: 0,
        dailyLossPercent: 0,
      },
    };

    // 1. 计算当前敞口
    let totalExposure = 0;
    let longExposure = 0;
    let shortExposure = 0;
    const symbolExposures: Record<string, number> = {};

    for (const pos of positions) {
      totalExposure += pos.notionalValue;
      if (pos.side === 'LONG') {
        longExposure += pos.notionalValue;
      } else {
        shortExposure += pos.notionalValue;
      }

      symbolExposures[pos.symbol] = (symbolExposures[pos.symbol] || 0) + pos.notionalValue;
    }

    // 加入新仓位
    if (newPosition) {
      totalExposure += newPosition.notionalValue;
      if (newPosition.side === 'LONG') {
        longExposure += newPosition.notionalValue;
      } else {
        shortExposure += newPosition.notionalValue;
      }
      symbolExposures[newPosition.symbol] = 
        (symbolExposures[newPosition.symbol] || 0) + newPosition.notionalValue;
    }

    const exposurePercent = accountBalance > 0 ? totalExposure / accountBalance : 0;
    const netDelta = (longExposure - shortExposure) / (accountBalance || 1);
    const currentDrawdown = peakBalance > 0 ? (peakBalance - accountBalance) / peakBalance : 0;
    const dailyLossPercent = accountBalance > 0 ? Math.abs(Math.min(dailyPnl, 0)) / accountBalance : 0;

    // 填充指标
    result.metrics = {
      totalExposure,
      exposurePercent: exposurePercent * 100,
      symbolExposures,
      netDelta: netDelta * 100,
      longExposure,
      shortExposure,
      currentDrawdown: currentDrawdown * 100,
      dailyLossPercent: dailyLossPercent * 100,
    };

    // 2. 检查日亏损
    if (dailyPnl < 0 && dailyLossPercent >= limits.maxDailyLoss) {
      result.allowed = false;
      result.breakers.dailyLoss = true;
      result.reason = `Daily loss ${(dailyLossPercent * 100).toFixed(1)}% exceeds limit ${(limits.maxDailyLoss * 100).toFixed(1)}%`;
      log.warn(`[RiskPolicy] ${result.reason}`);
    }

    // 3. 检查最大回撤
    if (currentDrawdown >= limits.maxDrawdown) {
      result.allowed = false;
      result.breakers.maxDrawdown = true;
      result.reason = `Drawdown ${(currentDrawdown * 100).toFixed(1)}% exceeds limit ${(limits.maxDrawdown * 100).toFixed(1)}%`;
      log.warn(`[RiskPolicy] ${result.reason}`);
    }

    // 4. 检查连亏
    if (consecutiveLosses >= limits.maxConsecutiveLoss) {
      result.allowed = false;
      result.breakers.consecutiveLoss = true;
      result.reason = `Consecutive losses ${consecutiveLosses} exceeds limit ${limits.maxConsecutiveLoss}`;
      log.warn(`[RiskPolicy] ${result.reason}`);
    }

    // 5. 检查总敞口
    if (exposurePercent > limits.maxTotalExposure) {
      result.allowed = false;
      result.breakers.maxExposure = true;
      result.reason = `Total exposure ${(exposurePercent * 100).toFixed(1)}% exceeds limit ${(limits.maxTotalExposure * 100).toFixed(1)}%`;
      log.warn(`[RiskPolicy] ${result.reason}`);
    }

    // 6. 检查单品种敞口
    for (const [symbol, exposure] of Object.entries(symbolExposures)) {
      const symbolPercent = exposure / (accountBalance || 1);
      if (symbolPercent > limits.maxSymbolExposure) {
        result.allowed = false;
        result.breakers.symbolConcentration = true;
        result.reason = `${symbol} exposure ${(symbolPercent * 100).toFixed(1)}% exceeds limit ${(limits.maxSymbolExposure * 100).toFixed(1)}%`;
        log.warn(`[RiskPolicy] ${result.reason}`);
        break;
      }
    }

    // 7. 检查相关性
    if (newPosition) {
      const correlatedExposure = this.getCorrelatedExposure(
        newPosition.symbol, 
        positions, 
        newPosition.notionalValue
      );
      const correlatedPercent = correlatedExposure / (accountBalance || 1);
      if (correlatedPercent > limits.maxCorrelatedExposure) {
        result.allowed = false;
        result.breakers.correlation = true;
        result.reason = `Correlated exposure ${(correlatedPercent * 100).toFixed(1)}% exceeds limit`;
        log.warn(`[RiskPolicy] ${result.reason}`);
      }
    }

    return result;
  }

  /**
   * 计算相关品种敞口
   */
  private getCorrelatedExposure(
    symbol: string,
    positions: Position[],
    newNotional: number
  ): number {
    // 找到该品种所属的分组
    let group: string | null = null;
    for (const [groupName, symbols] of Object.entries(CORRELATION_GROUPS)) {
      if (symbols.includes(symbol)) {
        group = groupName;
        break;
      }
    }

    if (!group) return newNotional;

    // 计算同组内的总敞口
    const groupSymbols = CORRELATION_GROUPS[group];
    let totalCorrelated = newNotional;

    for (const pos of positions) {
      if (groupSymbols.includes(pos.symbol)) {
        totalCorrelated += pos.notionalValue;
      }
    }

    return totalCorrelated;
  }

  /**
   * 获取可用敞口
   */
  getAvailableExposure(input: Omit<RiskCheckInput, 'newPosition'>): number {
    const limits = RISK_LIMITS[input.riskMode];
    const currentExposure = input.positions.reduce((sum, p) => sum + p.notionalValue, 0);
    const maxExposure = input.accountBalance * limits.maxTotalExposure;
    return Math.max(0, maxExposure - currentExposure);
  }

  /**
   * 检查是否可以开新仓
   */
  canOpenPosition(input: RiskCheckInput): { can: boolean; reason?: string; maxNotional?: number } {
    const result = this.check(input);
    
    if (!result.allowed) {
      return { can: false, reason: result.reason };
    }

    // 计算最大可开仓量
    const limits = RISK_LIMITS[input.riskMode];
    const available = this.getAvailableExposure(input);
    
    return { 
      can: true, 
      maxNotional: available,
    };
  }

  /**
   * 获取风控限制配置
   */
  getLimits(riskMode: RiskMode): typeof RISK_LIMITS[RiskMode] {
    return RISK_LIMITS[riskMode];
  }
}

export const riskPolicy = new RiskPolicy();
