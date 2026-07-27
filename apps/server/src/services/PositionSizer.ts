/**
 * PositionSizer - 仓位计算服务
 * 
 * 功能:
 * - 基于 ATR 计算止损距离
 * - 基于风险比例计算仓位大小
 * - 考虑置信度调整仓位
 * - 支持不同风险模式
 */

import { log } from '../utils/logger.js';
import type { RiskMode } from './AutopilotSqliteService.js';

// ============================================================
// 类型定义
// ============================================================
export interface PositionSizeInput {
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  atr: number;           // 14周期 ATR
  confidence: number;    // 0-100 置信度
  accountBalance: number;
  riskMode: RiskMode;
}

export interface PositionSizeOutput {
  quantity: number;      // 合约数量
  notionalValue: number; // 名义价值 (USDT)
  leverage: number;      // 建议杠杆
  stopLoss: number;      // 止损价
  takeProfit: number;    // 止盈价
  trailingStart: number; // 追踪止损启动价
  trailingStep: number;  // 追踪止损步长
  riskAmount: number;    // 风险金额 (USDT)
  riskPercent: number;   // 风险比例
}

// ============================================================
// 风险配置
// ============================================================
const RISK_CONFIG: Record<RiskMode, {
  baseRisk: number;      // 基础风险比例
  maxLeverage: number;   // 最大杠杆
  atrMultiplierSL: number; // 止损 ATR 倍数
  atrMultiplierTP: number; // 止盈 ATR 倍数
  trailingStartATR: number; // 追踪止损启动 ATR 倍数
  trailingStepATR: number;  // 追踪止损步长 ATR 倍数
  confidenceWeight: number; // 置信度权重 (0-1)
}> = {
  conservative: {
    baseRisk: 0.01,       // 1%
    maxLeverage: 10,
    atrMultiplierSL: 1.5,
    atrMultiplierTP: 3.0,
    trailingStartATR: 1.5,
    trailingStepATR: 0.5,
    confidenceWeight: 0.3,
  },
  balanced: {
    baseRisk: 0.02,       // 2%
    maxLeverage: 20,
    atrMultiplierSL: 1.0,
    atrMultiplierTP: 2.0,
    trailingStartATR: 1.0,
    trailingStepATR: 0.5,
    confidenceWeight: 0.4,
  },
  aggressive: {
    baseRisk: 0.03,       // 3%
    maxLeverage: 30,
    atrMultiplierSL: 0.75,
    atrMultiplierTP: 1.5,
    trailingStartATR: 0.75,
    trailingStepATR: 0.3,
    confidenceWeight: 0.5,
  },
};

// ============================================================
// PositionSizer
// ============================================================
class PositionSizer {
  /**
   * 计算仓位大小
   */
  calculate(input: PositionSizeInput): PositionSizeOutput {
    const config = RISK_CONFIG[input.riskMode];
    const { entryPrice, atr, confidence, accountBalance, side } = input;

    // 1. 计算调整后的风险比例 (基于置信度)
    const confidenceMultiplier = 0.5 + (confidence / 100) * config.confidenceWeight;
    const adjustedRisk = config.baseRisk * confidenceMultiplier;

    // 2. 计算止损距离 (基于 ATR)
    const slDistance = atr * config.atrMultiplierSL;
    const slPercent = slDistance / entryPrice;

    // 3. 计算风险金额
    const riskAmount = accountBalance * adjustedRisk;

    // 4. 计算名义价值 (反推)
    // 风险金额 = 名义价值 * 止损百分比
    // 名义价值 = 风险金额 / 止损百分比
    const notionalValue = riskAmount / slPercent;

    // 5. 计算杠杆
    // 名义价值 = 保证金 * 杠杆
    // 保证金 = 账户余额 * 调整后风险比例
    const margin = riskAmount;
    let leverage = Math.ceil(notionalValue / margin);
    leverage = Math.min(leverage, config.maxLeverage);
    leverage = Math.max(leverage, 1);

    // 6. 重新计算名义价值 (基于最终杠杆)
    const finalNotional = margin * leverage;

    // 7. 计算合约数量
    const quantity = finalNotional / entryPrice;

    // 8. 计算止损价
    const stopLoss = side === 'LONG'
      ? entryPrice - slDistance
      : entryPrice + slDistance;

    // 9. 计算止盈价
    const tpDistance = atr * config.atrMultiplierTP;
    const takeProfit = side === 'LONG'
      ? entryPrice + tpDistance
      : entryPrice - tpDistance;

    // 10. 计算追踪止损参数
    const trailingStartDistance = atr * config.trailingStartATR;
    const trailingStart = side === 'LONG'
      ? entryPrice + trailingStartDistance
      : entryPrice - trailingStartDistance;
    const trailingStep = atr * config.trailingStepATR;

    log.debug(
      `[PositionSizer] ${input.symbol} ${side} | ` +
      `Entry: $${entryPrice.toFixed(2)} | ` +
      `ATR: ${atr.toFixed(2)} | ` +
      `Qty: ${quantity.toFixed(4)} | ` +
      `Leverage: ${leverage}x | ` +
      `Risk: ${(adjustedRisk * 100).toFixed(2)}%`
    );

    return {
      quantity: Math.floor(quantity * 1000) / 1000, // 3位小数
      notionalValue: finalNotional,
      leverage,
      stopLoss,
      takeProfit,
      trailingStart,
      trailingStep,
      riskAmount,
      riskPercent: adjustedRisk * 100,
    };
  }

  /**
   * 计算最大可开仓数量
   */
  maxQuantity(
    symbol: string,
    price: number,
    balance: number,
    maxLeverage: number
  ): number {
    const maxNotional = balance * maxLeverage;
    return maxNotional / price;
  }

  /**
   * 验证仓位是否合理
   */
  validate(input: PositionSizeInput, output: PositionSizeOutput): {
    valid: boolean;
    reason?: string;
  } {
    // 检查杠杆
    if (output.leverage > RISK_CONFIG[input.riskMode].maxLeverage) {
      return { valid: false, reason: 'Leverage exceeds maximum' };
    }

    // 检查止损距离
    const slPercent = Math.abs(output.stopLoss - input.entryPrice) / input.entryPrice * 100;
    if (slPercent > 10) {
      return { valid: false, reason: 'Stop loss too far (>10%)' };
    }
    if (slPercent < 0.1) {
      return { valid: false, reason: 'Stop loss too close (<0.1%)' };
    }

    // 检查风险金额
    if (output.riskAmount > input.accountBalance * 0.1) {
      return { valid: false, reason: 'Risk amount exceeds 10% of balance' };
    }

    // 检查最小名义价值 (10 USDT)
    if (output.notionalValue < 10) {
      return { valid: false, reason: 'Notional value too small (<10 USDT)' };
    }

    return { valid: true };
  }
}

export const positionSizer = new PositionSizer();
