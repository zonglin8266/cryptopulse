/**
 * ConfigurableStrategyService
 * 
 * 基于 strategies.ts 配置的信号生成服务
 * - BTC: 使用 30 个因子组合策略 (3个月+1个月验证)
 * - ETH: 使用 46 个因子组合策略
 * - 支持通过 API 动态开关策略
 * - 根据当前时段和行情匹配策略
 * 
 * 实时触发机制:
 * - 指标基于持仓周期的K线计算 (10m/30m)
 * - 但用实时价格(每秒)检测是否满足策略条件
 */

import { RSI, BollingerBands, EMA, ATR, MACD } from 'technicalindicators';
import type { Timeframe } from '../config/index.js';
import type { Candle, Signal, SignalType } from '../types/index.js';
import type { MarketRegime } from '../config/strategy.js';
import { strategyManager, btcFactorStrategyManager, type StrategyConfig } from '../config/strategies.js';
import { ethStrategyManager, type EthStrategyConfig } from '../config/eth-strategies.js';
import { type BtcStrategyConfig as BtcFactorStrategy } from '../config/btc-strategies.js';
import { log } from '../utils/logger.js';
import { getMarketService } from './MarketService.js';

type Session = 'asia' | 'europe' | 'us' | 'late';

// 持仓周期类型
export type HoldingPeriod = '10m' | '30m';

interface MarketContext {
  price: number;       // 实时价格
  rsi: number;
  mom3: number;        // 3根K线动量 (%)
  mom5: number;        // 5根K线动量 (%)
  mom10: number;       // 10根K线动量 (%)
  mom20: number;       // 20根K线动量 (%)
  bbUpper: number | null;
  bbLower: number | null;
  bbWidth: number;     // BB宽度 (%)
  ema20: number | null;
  priceVsEma20: number; // 价格相对 EMA20 偏离 (%)
  atrSpike: boolean;
  volRatio: number;
  volSpike: boolean;   // 成交量放大
  doji: boolean;
  hammer: boolean;     // 锤子线
  macdHist: number;    // MACD 柱状图
  macdHistUp: boolean; // MACD 柱上升
  session: Session;
  regime: MarketRegime;
  trend: 'up' | 'down' | 'sideways'; // EMA 趋势
}

// 通用因子检查函数 (BTC 和 ETH 共用)
const FACTOR_CHECKS: Record<string, (ctx: MarketContext) => boolean> = {
  // 做多因子
  rsi_oversold: (ctx) => ctx.rsi < 30,
  rsi_recovering: (ctx) => ctx.rsi >= 30 && ctx.rsi < 40,
  bb_below_lower: (ctx) => ctx.bbLower !== null && ctx.price < ctx.bbLower,
  bb_touch_lower: (ctx) => ctx.bbLower !== null && ctx.price <= ctx.bbLower * 1.002,
  bb_squeeze: (ctx) => ctx.bbWidth < 2,
  mom5_neg: (ctx) => ctx.mom5 < -0.3,
  mom5_deep_neg: (ctx) => ctx.mom5 < -0.5,
  mom10_neg: (ctx) => ctx.mom10 < -0.5,
  mom10_deep_neg: (ctx) => ctx.mom10 < -1,
  below_ema20: (ctx) => ctx.ema20 !== null && ctx.price < ctx.ema20,
  deep_below_ema20: (ctx) => ctx.priceVsEma20 < -0.5,
  low_vol: (ctx) => ctx.volRatio < 0.6,
  vol_spike_down: (ctx) => ctx.volSpike && ctx.mom5 < -0.3,
  doji: (ctx) => ctx.doji,
  hammer: (ctx) => ctx.hammer,
  macd_hist_up: (ctx) => ctx.macdHist < 0 && ctx.macdHistUp,
  downtrend: (ctx) => ctx.trend === 'down',
  
  // 做空因子
  rsi_overbought: (ctx) => ctx.rsi > 70,
  rsi_high: (ctx) => ctx.rsi >= 65 && ctx.rsi < 70,
  bb_above_upper: (ctx) => ctx.bbUpper !== null && ctx.price > ctx.bbUpper,
  bb_touch_upper: (ctx) => ctx.bbUpper !== null && ctx.price >= ctx.bbUpper * 0.998,
  mom5_pos: (ctx) => ctx.mom5 > 0.3,
  mom5_strong_pos: (ctx) => ctx.mom5 > 0.5,
  mom10_pos: (ctx) => ctx.mom10 > 0.5,
  mom10_strong_pos: (ctx) => ctx.mom10 > 1,
  above_ema20: (ctx) => ctx.ema20 !== null && ctx.price > ctx.ema20,
  deep_above_ema20: (ctx) => ctx.priceVsEma20 > 0.5,
  vol_spike_up: (ctx) => ctx.volSpike && ctx.mom5 > 0.3,
  uptrend: (ctx) => ctx.trend === 'up',
  
  // 共用因子
  sideways: (ctx) => ctx.trend === 'sideways',
  late_session: (ctx) => ctx.session === 'late',
  asia_session: (ctx) => ctx.session === 'asia',
  europe_session: (ctx) => ctx.session === 'europe',
  us_session: (ctx) => ctx.session === 'us',
};


/**
 * 可配置策略服务 - 支持实时价格触发
 */
export class ConfigurableStrategyService {
  private static lastEthLogTime: number = 0;
  private static lastBtcLogTime: number = 0;
  
  /**
   * 实时分析 - 基于实时价格检测策略
   * 
   * @param params.realtimePrice - 实时价格 (每秒推送)
   * @param params.holdingPeriod - 持仓周期 (10m 或 30m)
   * @param params.regime - 当前市场趋势
   * @param params.symbol - 交易对
   */
  static analyzeRealtime(params: {
    symbol: string;
    realtimePrice: number;
    holdingPeriod: HoldingPeriod;
    regime: MarketRegime;
  }): Signal | null {
    const { symbol, realtimePrice, holdingPeriod, regime } = params;
    
    // ETH 使用独立的因子组合策略
    if (symbol === 'ETHUSDT') {
      return this.analyzeEthRealtime(params);
    }
    
    // BTC 使用因子组合策略
    return this.analyzeBtcRealtime(params);
  }
  
  /**
   * BTC 策略分析 - 因子组合匹配 (30 个验证策略)
   */
  private static analyzeBtcRealtime(params: {
    symbol: string;
    realtimePrice: number;
    holdingPeriod: HoldingPeriod;
    regime: MarketRegime;
  }): Signal | null {
    const { symbol, realtimePrice, holdingPeriod, regime } = params;
    
    // BTC 因子策略只使用 10m
    if (holdingPeriod !== '10m') return null;
    
    const symbolMarketService = getMarketService(symbol);
    
    const buffer: Candle[] = symbolMarketService.getPriceBuffer('10m' as any) as any;
    if (!buffer || buffer.length < 30) return null;
    
    const closes = buffer.map(c => c.close);
    if (closes.length < 25) return null;
    
    const currentKline = symbolMarketService.getCurrentKline('10m' as any);
    if (!currentKline) return null;
    
    // 构建市场上下文 (包含 MACD)
    const ctx = this.buildBtcContextRealtime(buffer, closes, realtimePrice, currentKline, regime);
    if (!ctx) return null;

    // 获取启用的 BTC 因子策略 (从管理器获取)
    const enabledStrategies = btcFactorStrategyManager.getEnabledFactorStrategies();
    if (enabledStrategies.length === 0) return null;

    const matchedStrategies: { strategy: BtcFactorStrategy; score: number }[] = [];

    for (const strategy of enabledStrategies) {
      // 检查所有因子
      let allFactorsMatch = true;
      for (const factor of strategy.factors) {
        const checkFn = FACTOR_CHECKS[factor];
        if (!checkFn || !checkFn(ctx)) {
          allFactorsMatch = false;
          break;
        }
      }
      
      if (allFactorsMatch) {
        // 使用历史胜率作为分数
        matchedStrategies.push({ strategy, score: strategy.historicalWinRate });
      }
    }

    if (matchedStrategies.length === 0) return null;

    // 选择最高胜率的策略
    matchedStrategies.sort((a, b) => b.score - a.score);
    const best = matchedStrategies[0];

    const isStrong = best.strategy.historicalWinRate >= 70;
    const signalType: SignalType = best.strategy.direction === 'long'
      ? (isStrong ? 'STRONG_CALL' : 'CALL')
      : (isStrong ? 'STRONG_PUT' : 'PUT');

    log.info(
      `🎯 [BTC 10m] Factor Combo Matched | ` +
      `[${best.strategy.id}] ${best.strategy.name} | ` +
      `${signalType} @ $${realtimePrice.toFixed(1)} | ` +
      `WinRate: ${best.strategy.historicalWinRate}% (${best.strategy.historicalTrades} trades) | ` +
      `Session: ${ctx.session} | Factors: ${best.strategy.factors.join('+')}`
    );

    return {
      type: signalType,
      price: realtimePrice,
      time: Date.now(),
      reasons: [
        `[${best.strategy.id}] ${best.strategy.name}`,
        `Factors: ${best.strategy.factors.join(' + ')}`,
        `Session=${ctx.session}`,
        `WinRate=${best.strategy.historicalWinRate}%`,
        `Trades=${best.strategy.historicalTrades}`,
      ],
      confidence: Math.min(0.5 + (best.strategy.historicalWinRate - 55) / 50, 0.95),
      symbol,
      timeframe: holdingPeriod,
      session: ctx.session,
      strategyId: best.strategy.id,
      strategyName: best.strategy.name,
      regime: regime,
    };
  }
  
  /**
   * ETH 策略分析 - 因子组合匹配
   */
  private static analyzeEthRealtime(params: {
    symbol: string;
    realtimePrice: number;
    holdingPeriod: HoldingPeriod;
    regime: MarketRegime;
  }): Signal | null {
    const { symbol, realtimePrice, holdingPeriod, regime } = params;
    
    // ETH 只使用 10m 策略
    if (holdingPeriod !== '10m') return null;
    
    const symbolMarketService = getMarketService(symbol);
    
    const buffer: Candle[] = symbolMarketService.getPriceBuffer('10m' as any) as any;
    if (!buffer || buffer.length < 30) return null;
    
    const closes = buffer.map(c => c.close);
    if (closes.length < 25) return null;
    
    const currentKline = symbolMarketService.getCurrentKline('10m' as any);
    if (!currentKline) return null;
    
    // 构建扩展的市场上下文
    const ctx = this.buildEthContextRealtime(buffer, closes, realtimePrice, currentKline, regime);
    if (!ctx) return null;

    // 获取启用的 ETH 策略
    const enabledStrategies = ethStrategyManager.getEnabledStrategies();
    if (enabledStrategies.length === 0) return null;

    // 每60秒输出一次市场状态日志
    const now = Date.now();
    if (!this.lastEthLogTime || now - this.lastEthLogTime > 60000) {
      this.lastEthLogTime = now;
      log.info(
        `📊 [ETH] Market | ` +
        `Session: ${ctx.session} | Regime: ${regime} | ` +
        `Price: $${realtimePrice.toFixed(2)} | RSI: ${ctx.rsi.toFixed(1)} | ` +
        `BB: ${ctx.bbLower?.toFixed(2) || 'N/A'} - ${ctx.bbUpper?.toFixed(2) || 'N/A'} | ` +
        `Mom5: ${(ctx.mom5).toFixed(2)}% | Trend: ${ctx.trend}`
      );
    }

    const matchedStrategies: { strategy: EthStrategyConfig; score: number }[] = [];

    for (const strategy of enabledStrategies) {
      // 检查时段
      if (!strategy.sessions.includes(ctx.session)) continue;

      // 检查所有因子
      let allFactorsMatch = true;
      for (const factor of strategy.factors) {
        const checkFn = FACTOR_CHECKS[factor];
        if (!checkFn || !checkFn(ctx)) {
          allFactorsMatch = false;
          break;
        }
      }
      
      if (allFactorsMatch) {
        matchedStrategies.push({ strategy, score: strategy.historicalWinRate });
      }
    }

    if (matchedStrategies.length === 0) return null;

    // 选择最高胜率的策略
    matchedStrategies.sort((a, b) => b.score - a.score);
    const best = matchedStrategies[0];

    const isStrong = best.strategy.historicalWinRate >= 70;
    const signalType: SignalType = best.strategy.direction === 'long'
      ? (isStrong ? 'STRONG_CALL' : 'CALL')
      : (isStrong ? 'STRONG_PUT' : 'PUT');

    log.info(
      `🎯 [ETH 10m] Factor Combo Matched | ` +
      `[${best.strategy.id}] ${best.strategy.name} | ` +
      `${signalType} @ $${realtimePrice.toFixed(1)} | ` +
      `WinRate: ${best.strategy.historicalWinRate}% | ` +
      `Session: ${ctx.session} | Factors: ${best.strategy.factors.join('+')}`
    );

    return {
      type: signalType,
      price: realtimePrice,
      time: Date.now(),
      reasons: [
        `[${best.strategy.id}] ${best.strategy.name}`,
        best.strategy.description,
        `Factors: ${best.strategy.factors.join(' + ')}`,
        `Session=${ctx.session}`,
        `WinRate=${best.strategy.historicalWinRate}%`,
      ],
      confidence: Math.min(0.5 + (best.strategy.historicalWinRate - 55) / 50, 0.95),
      symbol,
      timeframe: holdingPeriod,
      session: ctx.session,
      strategyId: best.strategy.id,
      strategyName: best.strategy.name,
      regime: regime,
    };
  }

  /**
   * 检查策略条件是否满足
   */
  private static checkConditions(strategy: StrategyConfig, ctx: MarketContext): boolean {
    const { conditions } = strategy;

    // RSI 条件
    if (conditions.rsiMin !== undefined && ctx.rsi < conditions.rsiMin) return false;
    if (conditions.rsiMax !== undefined && ctx.rsi > conditions.rsiMax) return false;

    // 动量条件
    const momValue = this.getMomentum(ctx, conditions.momPeriod || 5);
    if (conditions.momMin !== undefined && momValue < conditions.momMin) return false;
    if (conditions.momMax !== undefined && momValue > conditions.momMax) return false;

    // 布林带位置
    if (conditions.bbPosition === 'above_upper') {
      if (ctx.bbUpper === null || ctx.price <= ctx.bbUpper) return false;
    } else if (conditions.bbPosition === 'below_lower') {
      if (ctx.bbLower === null || ctx.price >= ctx.bbLower) return false;
    }

    // 布林带宽度
    if (conditions.bbWidthMax !== undefined && ctx.bbWidth > conditions.bbWidthMax) return false;

    // 成交量比率
    if (conditions.volumeRatioMin !== undefined && ctx.volRatio < conditions.volumeRatioMin) return false;
    if (conditions.volumeRatioMax !== undefined && ctx.volRatio > conditions.volumeRatioMax) return false;

    // ATR 放大
    if (conditions.atrSpike === true && !ctx.atrSpike) return false;

    // Doji 形态
    if (conditions.doji === true && !ctx.doji) return false;

    // EMA 位置
    if (conditions.belowEma === true) {
      if (ctx.ema20 === null || ctx.price >= ctx.ema20) return false;
    }
    if (conditions.aboveEma === true) {
      if (ctx.ema20 === null || ctx.price <= ctx.ema20) return false;
    }

    return true;
  }

  /**
   * 获取指定周期的动量
   */
  private static getMomentum(ctx: MarketContext, period: number): number {
    switch (period) {
      case 3: return ctx.mom3;
      case 5: return ctx.mom5;
      case 10: return ctx.mom10;
      case 20: return ctx.mom20;
      default: return ctx.mom5;
    }
  }

  /**
   * 构建市场上下文
   */
  private static buildContext(
    buffer: Candle[],
    closes: number[],
    kline: Candle,
    regime: MarketRegime
  ): MarketContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      // RSI
      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      // Bollinger Bands
      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
      const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

      // EMA 20
      const emaArr = EMA.calculate({ values: closes, period: 20 });
      const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;

      // ATR spike
      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.3;

      // Volume ratio
      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;

      // Doji 检测 (实体很小)
      const bodySize = Math.abs(kline.close - kline.open);
      const totalRange = kline.high - kline.low;
      const doji = totalRange > 0 && bodySize / totalRange < 0.1;

      // 动量计算
      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const price20 = n >= 20 ? closes[n - 20] : closes[n];
      const mom3 = ((closes[n] - price3) / price3) * 100;
      const mom5 = ((closes[n] - price5) / price5) * 100;
      const mom10 = ((closes[n] - price10) / price10) * 100;
      const mom20 = ((closes[n] - price20) / price20) * 100;

      // 交易时段
      const hour = new Date(kline.time * 1000).getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      const priceVsEma20 = ema20 ? ((kline.close - ema20) / ema20) * 100 : 0;
      const volSpike = volRatio > 1.8;
      const upperWick = kline.high - Math.max(kline.close, kline.open);
      const lowerWick = Math.min(kline.close, kline.open) - kline.low;
      const hammer = lowerWick > bodySize * 2.5 && upperWick < bodySize * 0.3 && bodySize > 0;
      
      let trend: 'up' | 'down' | 'sideways' = 'sideways';
      const emaArr2 = EMA.calculate({ values: closes, period: 20 });
      if (emaArr2.length > 5) {
        const ema5ago = emaArr2[emaArr2.length - 6];
        const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
        if (emaTrend > 0.2) trend = 'up';
        else if (emaTrend < -0.2) trend = 'down';
      }

      return {
        price: kline.close,
        rsi,
        mom3, mom5, mom10, mom20,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        bbWidth,
        ema20,
        priceVsEma20,
        atrSpike,
        volRatio,
        volSpike,
        doji,
        hammer,
        macdHist: 0,
        macdHistUp: false,
        session,
        regime,
        trend,
      };
    } catch (e) {
      log.error('Failed to build market context', e instanceof Error ? e : undefined);
      return null;
    }
  }

  /**
   * 构建市场上下文 - 使用实时价格 (BTC)
   */
  private static buildContextRealtime(
    buffer: Candle[],
    closes: number[],
    realtimePrice: number,
    currentKline: Candle,
    regime: MarketRegime
  ): MarketContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
      const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

      const emaArr = EMA.calculate({ values: closes, period: 20 });
      const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;
      const priceVsEma20 = ema20 ? ((realtimePrice - ema20) / ema20) * 100 : 0;

      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.3;

      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;
      const volSpike = volRatio > 1.8;

      const bodySize = Math.abs(currentKline.close - currentKline.open);
      const totalRange = currentKline.high - currentKline.low;
      const upperWick = currentKline.high - Math.max(currentKline.close, currentKline.open);
      const lowerWick = Math.min(currentKline.close, currentKline.open) - currentKline.low;
      const doji = totalRange > 0 && bodySize / totalRange < 0.1;
      const hammer = lowerWick > bodySize * 2.5 && upperWick < bodySize * 0.3 && bodySize > 0;

      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const price20 = n >= 20 ? closes[n - 20] : closes[n];
      
      const mom3 = ((realtimePrice - price3) / price3) * 100;
      const mom5 = ((realtimePrice - price5) / price5) * 100;
      const mom10 = ((realtimePrice - price10) / price10) * 100;
      const mom20 = ((realtimePrice - price20) / price20) * 100;

      const hour = new Date().getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      // 趋势判断
      let trend: 'up' | 'down' | 'sideways' = 'sideways';
      if (emaArr.length > 5) {
        const ema5ago = emaArr[emaArr.length - 6];
        const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
        if (emaTrend > 0.2) trend = 'up';
        else if (emaTrend < -0.2) trend = 'down';
      }

      return {
        price: realtimePrice,
        rsi,
        mom3, mom5, mom10, mom20,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        bbWidth,
        ema20,
        priceVsEma20,
        atrSpike,
        volRatio,
        volSpike,
        doji,
        hammer,
        macdHist: 0,
        macdHistUp: false,
        session,
        regime,
        trend,
      };
    } catch (e) {
      log.error('Failed to build realtime market context', e instanceof Error ? e : undefined);
      return null;
    }
  }
  
  /**
   * 构建 BTC 市场上下文 - 包含 MACD 等因子策略所需指标
   */
  private static buildBtcContextRealtime(
    buffer: Candle[],
    closes: number[],
    realtimePrice: number,
    currentKline: Candle,
    regime: MarketRegime
  ): MarketContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
      const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

      const emaArr = EMA.calculate({ values: closes, period: 20 });
      const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;
      const priceVsEma20 = ema20 ? ((realtimePrice - ema20) / ema20) * 100 : 0;

      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.3;

      // MACD
      const macdArr = MACD.calculate({
        values: closes,
        fastPeriod: 12,
        slowPeriod: 26,
        signalPeriod: 9,
        SimpleMAOscillator: false,
        SimpleMASignal: false,
      });
      const macd = macdArr.length ? macdArr[macdArr.length - 1] : null;
      const macdPrev = macdArr.length > 1 ? macdArr[macdArr.length - 2] : null;
      const macdHist = macd?.histogram || 0;
      const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;

      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;
      const volSpike = volRatio > 1.8;

      const bodySize = Math.abs(currentKline.close - currentKline.open);
      const totalRange = currentKline.high - currentKline.low;
      const upperWick = currentKline.high - Math.max(currentKline.close, currentKline.open);
      const lowerWick = Math.min(currentKline.close, currentKline.open) - currentKline.low;
      const doji = totalRange > 0 && bodySize / totalRange < 0.1;
      const hammer = lowerWick > bodySize * 2.5 && upperWick < bodySize * 0.3 && bodySize > 0;

      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const price20 = n >= 20 ? closes[n - 20] : closes[n];
      
      const mom3 = ((realtimePrice - price3) / price3) * 100;
      const mom5 = ((realtimePrice - price5) / price5) * 100;
      const mom10 = ((realtimePrice - price10) / price10) * 100;
      const mom20 = ((realtimePrice - price20) / price20) * 100;

      const hour = new Date().getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      // 趋势判断
      let trend: 'up' | 'down' | 'sideways' = 'sideways';
      if (emaArr.length > 5) {
        const ema5ago = emaArr[emaArr.length - 6];
        const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
        if (emaTrend > 0.15) trend = 'up';
        else if (emaTrend < -0.15) trend = 'down';
      }

      return {
        price: realtimePrice,
        rsi,
        mom3, mom5, mom10, mom20,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        bbWidth,
        ema20,
        priceVsEma20,
        atrSpike,
        volRatio,
        volSpike,
        doji,
        hammer,
        macdHist,
        macdHistUp,
        session,
        regime,
        trend,
      };
    } catch (e) {
      log.error('Failed to build BTC market context', e instanceof Error ? e : undefined);
      return null;
    }
  }
  
  /**
   * 构建 ETH 市场上下文 - 包含 MACD 等额外指标
   */
  private static buildEthContextRealtime(
    buffer: Candle[],
    closes: number[],
    realtimePrice: number,
    currentKline: Candle,
    regime: MarketRegime
  ): MarketContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
      const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

      const emaArr = EMA.calculate({ values: closes, period: 20 });
      const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;
      const priceVsEma20 = ema20 ? ((realtimePrice - ema20) / ema20) * 100 : 0;

      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.3;

      // MACD
      const macdArr = MACD.calculate({
        values: closes,
        fastPeriod: 12,
        slowPeriod: 26,
        signalPeriod: 9,
        SimpleMAOscillator: false,
        SimpleMASignal: false,
      });
      const macd = macdArr.length ? macdArr[macdArr.length - 1] : null;
      const macdPrev = macdArr.length > 1 ? macdArr[macdArr.length - 2] : null;
      const macdHist = macd?.histogram || 0;
      const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;

      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;
      const volSpike = volRatio > 1.8;

      const bodySize = Math.abs(currentKline.close - currentKline.open);
      const totalRange = currentKline.high - currentKline.low;
      const upperWick = currentKline.high - Math.max(currentKline.close, currentKline.open);
      const lowerWick = Math.min(currentKline.close, currentKline.open) - currentKline.low;
      const doji = totalRange > 0 && bodySize / totalRange < 0.1;
      const hammer = lowerWick > bodySize * 2.5 && upperWick < bodySize * 0.3 && bodySize > 0;

      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const price20 = n >= 20 ? closes[n - 20] : closes[n];
      
      const mom3 = ((realtimePrice - price3) / price3) * 100;
      const mom5 = ((realtimePrice - price5) / price5) * 100;
      const mom10 = ((realtimePrice - price10) / price10) * 100;
      const mom20 = ((realtimePrice - price20) / price20) * 100;

      const hour = new Date().getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      // 趋势判断
      let trend: 'up' | 'down' | 'sideways' = 'sideways';
      if (emaArr.length > 5) {
        const ema5ago = emaArr[emaArr.length - 6];
        const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
        if (emaTrend > 0.2) trend = 'up';
        else if (emaTrend < -0.2) trend = 'down';
      }

      return {
        price: realtimePrice,
        rsi,
        mom3, mom5, mom10, mom20,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        bbWidth,
        ema20,
        priceVsEma20,
        atrSpike,
        volRatio,
        volSpike,
        doji,
        hammer,
        macdHist,
        macdHistUp,
        session,
        regime,
        trend,
      };
    } catch (e) {
      log.error('Failed to build ETH market context', e instanceof Error ? e : undefined);
      return null;
    }
  }

  /**
   * 获取统计信息 (委托给管理器)
   */
  static getStats(symbol?: string): {
    total: number;
    enabled: number;
    bySession: Record<string, number>;
    byDirection: Record<string, number>;
    avgWinRate?: number;
  } {
    if (symbol === 'ETHUSDT') {
      return ethStrategyManager.getStatsSummary();
    }
    // BTC 使用因子策略管理器
    return btcFactorStrategyManager.getStatsSummary();
  }
  
  /**
   * 获取 ETH 策略列表
   */
  static getEthStrategies() {
    return ethStrategyManager.getAllStrategies();
  }
  
  /**
   * 获取 BTC 因子策略列表
   */
  static getBtcStrategies() {
    return btcFactorStrategyManager.getAllStrategies();
  }
  
  /**
   * 设置 ETH 策略开关
   */
  static setEthStrategyEnabled(id: string, enabled: boolean): boolean {
    return ethStrategyManager.setStrategyEnabled(id, enabled);
  }
  
  /**
   * 设置 BTC 策略开关
   */
  static setBtcStrategyEnabled(id: string, enabled: boolean): boolean {
    return btcFactorStrategyManager.setStrategyEnabled(id, enabled);
  }
}

export const configurableStrategyService = ConfigurableStrategyService;
