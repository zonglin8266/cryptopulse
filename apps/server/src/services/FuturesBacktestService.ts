/**
 * FuturesBacktestService - 合约回测服务
 * 
 * 复用因子实验室的策略逻辑，但使用合约交易规则:
 * - TP/SL 出场 (而非固定时间)
 * - 支持杠杆计算
 * - 追踪止损
 * - 手续费计算
 */

import { log } from '../utils/logger.js';
import { tardisDataService } from './TardisDataService.js';
import { strategyEngine, type Candle, type BacktestContext } from './StrategyEngine.js';
import { ATR } from 'technicalindicators';

// ============================================================
// 类型定义
// ============================================================
export interface FuturesBacktestConfig {
  symbol: string;
  days: number;
  startDate?: string;  // YYYY-MM-DD
  endDate?: string;    // YYYY-MM-DD
  composition: string; // 策略组合字符串
  
  // 合约参数
  leverage: number;    // 杠杆倍数
  tpAtrMultiple: number;   // 止盈 ATR 倍数 (默认 2)
  slAtrMultiple: number;   // 止损 ATR 倍数 (默认 1)
  trailingEnabled: boolean; // 是否启用追踪止损
  trailingStartAtr: number; // 追踪启动 ATR 倍数
  trailingStepAtr: number;  // 追踪步长 ATR 倍数
  
  // 费用
  makerFee: number;    // 挂单费率 (默认 0.02%)
  takerFee: number;    // 吃单费率 (默认 0.05%)
  
  // 仓位
  positionSize: number; // 每笔仓位 USDT (默认 1000)
}

export interface FuturesBacktestTrade {
  entryTime: number;
  entryPrice: number;
  side: 'LONG' | 'SHORT';
  exitTime: number;
  exitPrice: number;
  exitReason: 'tp' | 'sl' | 'trailing' | 'timeout';
  pnl: number;          // USDT 盈亏
  pnlPercent: number;   // 百分比盈亏
  leverage: number;
  fees: number;
  duration: number;     // 持仓时长 (分钟)
  maxDrawdown: number;  // 持仓期间最大回撤
  maxProfit: number;    // 持仓期间最大盈利
}

export interface FuturesBacktestResult {
  config: FuturesBacktestConfig;
  composition: string;
  
  // 统计
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  
  // 盈亏
  totalPnl: number;
  avgPnl: number;
  avgWinPnl: number;
  avgLossPnl: number;
  profitFactor: number;  // 盈亏比
  
  // 风险
  maxDrawdown: number;
  avgDrawdown: number;
  sharpeRatio: number;
  
  // 时间
  avgDuration: number;   // 平均持仓时长 (分钟)
  
  // 交易列表
  trades: FuturesBacktestTrade[];
}

// ============================================================
// FuturesBacktestService
// ============================================================
class FuturesBacktestService {
  /**
   * 执行合约回测
   */
  async backtest(config: FuturesBacktestConfig): Promise<FuturesBacktestResult> {
    const {
      symbol,
      days,
      startDate,
      endDate,
      composition,
      leverage = 10,
      tpAtrMultiple = 2,
      slAtrMultiple = 1,
      trailingEnabled = false,
      trailingStartAtr = 1,
      trailingStepAtr = 0.5,
      makerFee = 0.0002,
      takerFee = 0.0005,
      positionSize = 1000,
    } = config;

    log.info(`[FuturesBacktest] Starting backtest: ${symbol} | ${composition} | ${leverage}x`);

    // 1. 加载数据
    let startTime: number;
    let endTime: number;
    
    if (startDate && endDate) {
      startTime = Math.floor(new Date(startDate + 'T00:00:00Z').getTime() / 1000);
      endTime = Math.floor(new Date(endDate + 'T23:59:59Z').getTime() / 1000);
    } else {
      endTime = Math.floor(Date.now() / 1000);
      startTime = endTime - (days * 24 * 3600);
    }

    const rawCandles = tardisDataService.getKlinesByTimeRange(symbol, startTime, endTime);
    if (rawCandles.length === 0) {
      throw new Error(`No data for ${symbol}`);
    }

    // 转换时间戳 (秒 -> 毫秒)
    const candles: Candle[] = rawCandles.map(c => ({ ...c, time: c.time * 1000 }));
    log.info(`[FuturesBacktest] Loaded ${candles.length} candles`);

    // 2. 计算 ATR
    const atrPeriod = 14;
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const closes = candles.map(c => c.close);
    const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: atrPeriod });
    
    // 前面的 K 线没有 ATR，用 null 填充
    const atr: (number | null)[] = new Array(candles.length - atrValues.length).fill(null).concat(atrValues);

    // 3. 构建策略上下文
    const ctx = strategyEngine.buildContext(candles);
    const signalFn = strategyEngine.parseStrategy(composition, ctx);

    // 4. 执行回测
    const trades: FuturesBacktestTrade[] = [];
    let inPosition = false;
    let position: {
      entryTime: number;
      entryPrice: number;
      side: 'LONG' | 'SHORT';
      tp: number;
      sl: number;
      trailingStop: number | null;
      trailingHigh: number;
      maxProfit: number;
      maxDrawdown: number;
    } | null = null;

    const minIdx = 50; // 需要足够的历史数据
    const maxIdx = candles.length - 1;

    for (let i = minIdx; i < maxIdx; i++) {
      const candle = candles[i];
      const currentAtr = atr[i];
      
      if (!currentAtr) continue;

      // 如果有持仓，检查出场
      if (inPosition && position) {
        const exitResult = this.checkExit(
          position,
          candle,
          currentAtr,
          trailingEnabled,
          trailingStartAtr,
          trailingStepAtr,
          i,
          candles.length - 10 // 最后 10 根 K 线强制平仓
        );

        if (exitResult) {
          // 计算盈亏
          const priceDiff = position.side === 'LONG'
            ? exitResult.price - position.entryPrice
            : position.entryPrice - exitResult.price;
          const pnlPercent = (priceDiff / position.entryPrice) * 100 * leverage;
          const grossPnl = positionSize * (pnlPercent / 100);
          const fees = positionSize * (takerFee * 2); // 开仓 + 平仓
          const pnl = grossPnl - fees;

          trades.push({
            entryTime: position.entryTime,
            entryPrice: position.entryPrice,
            side: position.side,
            exitTime: candle.time,
            exitPrice: exitResult.price,
            exitReason: exitResult.reason,
            pnl,
            pnlPercent,
            leverage,
            fees,
            duration: Math.round((candle.time - position.entryTime) / 60000),
            maxDrawdown: position.maxDrawdown,
            maxProfit: position.maxProfit,
          });

          inPosition = false;
          position = null;
        } else {
          // 更新持仓期间的最大盈亏
          const priceDiff = position.side === 'LONG'
            ? candle.close - position.entryPrice
            : position.entryPrice - candle.close;
          const currentPnlPercent = (priceDiff / position.entryPrice) * 100 * leverage;
          position.maxProfit = Math.max(position.maxProfit, currentPnlPercent);
          position.maxDrawdown = Math.min(position.maxDrawdown, currentPnlPercent);

          // 更新追踪止损
          if (trailingEnabled && position.trailingStop !== null) {
            if (position.side === 'LONG' && candle.high > position.trailingHigh) {
              position.trailingHigh = candle.high;
              position.trailingStop = candle.high - currentAtr * trailingStepAtr;
            } else if (position.side === 'SHORT' && candle.low < position.trailingHigh) {
              position.trailingHigh = candle.low;
              position.trailingStop = candle.low + currentAtr * trailingStepAtr;
            }
          }
        }
      }

      // 如果没有持仓，检查入场信号
      if (!inPosition) {
        const signal = signalFn(i);
        
        if (signal !== 0) {
          const side: 'LONG' | 'SHORT' = signal === 1 ? 'LONG' : 'SHORT';
          const entryPrice = candle.close;
          
          // 计算 TP/SL
          const tpDistance = currentAtr * tpAtrMultiple;
          const slDistance = currentAtr * slAtrMultiple;
          
          const tp = side === 'LONG' 
            ? entryPrice + tpDistance 
            : entryPrice - tpDistance;
          const sl = side === 'LONG' 
            ? entryPrice - slDistance 
            : entryPrice + slDistance;

          position = {
            entryTime: candle.time,
            entryPrice,
            side,
            tp,
            sl,
            trailingStop: null,
            trailingHigh: entryPrice,
            maxProfit: 0,
            maxDrawdown: 0,
          };
          inPosition = true;
        }
      }
    }

    // 5. 计算统计
    const wins = trades.filter(t => t.pnl > 0).length;
    const losses = trades.filter(t => t.pnl <= 0).length;
    const winTrades = trades.filter(t => t.pnl > 0);
    const lossTrades = trades.filter(t => t.pnl <= 0);

    const totalPnl = trades.reduce((sum, t) => sum + t.pnl, 0);
    const avgPnl = trades.length > 0 ? totalPnl / trades.length : 0;
    const avgWinPnl = winTrades.length > 0 
      ? winTrades.reduce((sum, t) => sum + t.pnl, 0) / winTrades.length 
      : 0;
    const avgLossPnl = lossTrades.length > 0 
      ? lossTrades.reduce((sum, t) => sum + t.pnl, 0) / lossTrades.length 
      : 0;

    const totalWin = winTrades.reduce((sum, t) => sum + t.pnl, 0);
    const totalLoss = Math.abs(lossTrades.reduce((sum, t) => sum + t.pnl, 0));
    const profitFactor = totalLoss > 0 ? totalWin / totalLoss : totalWin > 0 ? Infinity : 0;

    const maxDrawdown = trades.length > 0 
      ? Math.min(...trades.map(t => t.maxDrawdown)) 
      : 0;
    const avgDrawdown = trades.length > 0 
      ? trades.reduce((sum, t) => sum + Math.abs(t.maxDrawdown), 0) / trades.length 
      : 0;

    const avgDuration = trades.length > 0 
      ? trades.reduce((sum, t) => sum + t.duration, 0) / trades.length 
      : 0;

    // 简单 Sharpe 计算
    const returns = trades.map(t => t.pnlPercent);
    const avgReturn = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
    const stdDev = returns.length > 1 
      ? Math.sqrt(returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / (returns.length - 1))
      : 0;
    const sharpeRatio = stdDev > 0 ? avgReturn / stdDev : 0;

    log.info(
      `[FuturesBacktest] Complete: ${trades.length} trades | ` +
      `Win Rate: ${trades.length > 0 ? ((wins / trades.length) * 100).toFixed(1) : 0}% | ` +
      `PnL: ${totalPnl.toFixed(2)} USDT`
    );

    return {
      config,
      composition,
      totalTrades: trades.length,
      wins,
      losses,
      winRate: trades.length > 0 ? (wins / trades.length) * 100 : 0,
      totalPnl,
      avgPnl,
      avgWinPnl,
      avgLossPnl,
      profitFactor,
      maxDrawdown,
      avgDrawdown,
      sharpeRatio,
      avgDuration,
      trades,
    };
  }

  /**
   * 检查出场条件
   */
  private checkExit(
    position: {
      entryTime: number;
      entryPrice: number;
      side: 'LONG' | 'SHORT';
      tp: number;
      sl: number;
      trailingStop: number | null;
      trailingHigh: number;
    },
    candle: Candle,
    atr: number,
    trailingEnabled: boolean,
    trailingStartAtr: number,
    trailingStepAtr: number,
    currentIdx: number,
    maxIdx: number
  ): { price: number; reason: 'tp' | 'sl' | 'trailing' | 'timeout' } | null {
    const { side, entryPrice, tp, sl, trailingStop } = position;

    // 超时强制平仓
    if (currentIdx >= maxIdx) {
      return { price: candle.close, reason: 'timeout' };
    }

    if (side === 'LONG') {
      // 止损
      if (candle.low <= sl) {
        return { price: sl, reason: 'sl' };
      }
      // 止盈
      if (candle.high >= tp) {
        return { price: tp, reason: 'tp' };
      }
      // 追踪止损
      if (trailingEnabled && trailingStop !== null && candle.low <= trailingStop) {
        return { price: trailingStop, reason: 'trailing' };
      }
      // 检查是否该启动追踪
      if (trailingEnabled && trailingStop === null) {
        const startPrice = entryPrice + atr * trailingStartAtr;
        if (candle.high >= startPrice) {
          position.trailingStop = candle.high - atr * trailingStepAtr;
          position.trailingHigh = candle.high;
        }
      }
    } else {
      // SHORT
      // 止损
      if (candle.high >= sl) {
        return { price: sl, reason: 'sl' };
      }
      // 止盈
      if (candle.low <= tp) {
        return { price: tp, reason: 'tp' };
      }
      // 追踪止损
      if (trailingEnabled && trailingStop !== null && candle.high >= trailingStop) {
        return { price: trailingStop, reason: 'trailing' };
      }
      // 检查是否该启动追踪
      if (trailingEnabled && trailingStop === null) {
        const startPrice = entryPrice - atr * trailingStartAtr;
        if (candle.low <= startPrice) {
          position.trailingStop = candle.low + atr * trailingStepAtr;
          position.trailingHigh = candle.low;
        }
      }
    }

    return null;
  }

  /**
   * 批量回测多个策略
   */
  async batchBacktest(
    configs: FuturesBacktestConfig[]
  ): Promise<FuturesBacktestResult[]> {
    const results: FuturesBacktestResult[] = [];
    
    for (const config of configs) {
      try {
        const result = await this.backtest(config);
        results.push(result);
      } catch (e: any) {
        log.error(`[FuturesBacktest] Batch error for ${config.composition}: ${e.message}`);
      }
    }
    
    return results;
  }
}

export const futuresBacktestService = new FuturesBacktestService();
