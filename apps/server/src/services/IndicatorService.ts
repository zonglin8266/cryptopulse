/**
 * IndicatorService - 技术指标计算 + 变色龙策略引擎
 * 
 * Tasks 8, 10, 11 Integrated: Advanced Intelligence & Strategy Layer
 * 
 * 核心升级:
 * - analyzeMarket() 方法返回三种风险偏好的信号
 * - 根据市场状态动态调整策略逻辑
 */

import { RSI, BollingerBands, SMA, EMA, MACD, ATR, Stochastic } from 'technicalindicators';
import { config } from '../config/index.js';
import { 
  RISK_PROFILES, 
  ALL_RISK_PROFILES,
  MARKET_REGIMES,
  BULLISH_ADJUSTMENTS,
  BEARISH_ADJUSTMENTS,
  type RiskProfile,
  type MarketRegime,
  type StrategySignalType,
  type ProfileAnalysis,
  type MultiProfileAnalysis,
} from '../config/strategy.js';
import type { BollingerResult } from '../types/index.js';

// ============================================================
// 分析参数接口
// ============================================================

export interface MarketAnalysisParams {
  closes: number[];          // 收盘价数组
  currentPrice: number;      // 当前价格
  cvdValue: number;          // CVD 值
  regime: MarketRegime;      // 市场状态
}

export class IndicatorService {
  // ============================================================
  // 基础指标计算 (保留原有方法)
  // ============================================================

  /**
   * 计算 RSI
   */
  static calculateRSI(closes: number[], period = config.strategy.rsi.period): number[] {
    if (closes.length < period + 1) return [];
    return RSI.calculate({ values: closes, period });
  }

  /**
   * 计算布林带
   */
  static calculateBollinger(
    closes: number[],
    period = config.strategy.bollinger.period,
    stdDev = config.strategy.bollinger.stdDev
  ): BollingerResult[] {
    if (closes.length < period) return [];
    
    const result = BollingerBands.calculate({
      values: closes,
      period,
      stdDev,
    });

    return result.map(item => ({
      lower: item.lower,
      middle: item.middle,
      upper: item.upper,
      pb: item.pb,
    }));
  }

  /**
   * 计算 SMA
   */
  static calculateSMA(values: number[], period: number): number[] {
    if (values.length < period) return [];
    return SMA.calculate({ values, period });
  }

  /**
   * 计算 EMA
   */
  static calculateEMA(values: number[], period: number): number[] {
    if (values.length < period) return [];
    return EMA.calculate({ values, period });
  }

  /**
   * 计算 Stochastic (%K, %D)
   */
  static calculateStochastic(
    highs: number[],
    lows: number[],
    closes: number[],
    period = 14,
    signalPeriod = 3
  ): { k: number[]; d: number[] } {
    if (closes.length < period) return { k: [], d: [] };
    const result = Stochastic.calculate({
      high: highs,
      low: lows,
      close: closes,
      period,
      signalPeriod,
    });
    return {
      k: result.map(r => r.k),
      d: result.map(r => r.d),
    };
  }

  /**
   * 计算 Z-Score (价格偏离均值的标准差数)
   * 用于均值回归策略
   */
  static calculateZScore(values: number[], period = 20): number[] {
    if (values.length < period) return [];
    const result: number[] = [];
    for (let i = period - 1; i < values.length; i++) {
      const slice = values.slice(i - period + 1, i + 1);
      const mean = slice.reduce((a, b) => a + b, 0) / period;
      const std = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
      if (std === 0) {
        result.push(0);
      } else {
        result.push((values[i] - mean) / std);
      }
    }
    return result;
  }

  /**
   * 获取最新的指标值（用于实时推送）
   */
  static getLatestIndicators(closes: number[]): {
    rsi: number | null;
    bollinger: BollingerResult | null;
  } {
    const rsiValues = this.calculateRSI(closes);
    const bbValues = this.calculateBollinger(closes);

    return {
      rsi: rsiValues.length > 0 ? rsiValues[rsiValues.length - 1] : null,
      bollinger: bbValues.length > 0 ? bbValues[bbValues.length - 1] : null,
    };
  }

  /**
   * 获取最近 N 个指标值
   */
  static getLastNIndicators(closes: number[], n: number): {
    rsi: number[];
    bollinger: BollingerResult[];
  } {
    const rsiValues = this.calculateRSI(closes);
    const bbValues = this.calculateBollinger(closes);

    return {
      rsi: rsiValues.slice(-n),
      bollinger: bbValues.slice(-n),
    };
  }

  /**
   * 获取详细指标 - 用于前端技术指标面板
   * 包含: RSI, BB, EMA多周期, MACD, ATR, 动量
   */
  static getDetailedIndicators(data: {
    closes: number[];
    highs: number[];
    lows: number[];
    volumes: number[];
  }): {
    rsi: number | null;
    bollinger: BollingerResult | null;
    ema: { ema9: number | null; ema20: number | null; ema50: number | null };
    macd: { macd: number | null; signal: number | null; histogram: number | null; histogramHistory: number[] };
    atr: number | null;
    momentum: { mom5: number | null; mom10: number | null; mom20: number | null };
    volume: { current: number; avg20: number | null; ratio: number | null };
    bbWidth: number | null;
  } {
    const { closes, highs, lows, volumes } = data;
    const n = closes.length;
    
    if (n < 30) {
      return {
        rsi: null,
        bollinger: null,
        ema: { ema9: null, ema20: null, ema50: null },
        macd: { macd: null, signal: null, histogram: null, histogramHistory: [] },
        atr: null,
        momentum: { mom5: null, mom10: null, mom20: null },
        volume: { current: volumes[n - 1] || 0, avg20: null, ratio: null },
        bbWidth: null,
      };
    }
    
    // RSI
    const rsiArr = this.calculateRSI(closes, 14);
    const rsi = rsiArr.length > 0 ? rsiArr[rsiArr.length - 1] : null;
    
    // Bollinger Bands
    const bbArr = this.calculateBollinger(closes, 20, 2);
    const bollinger = bbArr.length > 0 ? bbArr[bbArr.length - 1] : null;
    const bbWidth = bollinger 
      ? ((bollinger.upper - bollinger.lower) / bollinger.middle) * 100 
      : null;
    
    // EMA 多周期
    const ema9Arr = this.calculateEMA(closes, 9);
    const ema20Arr = this.calculateEMA(closes, 20);
    const ema50Arr = n >= 50 ? this.calculateEMA(closes, 50) : [];
    
    // MACD (12, 26, 9)
    const macdArr = MACD.calculate({
      values: closes,
      fastPeriod: 12,
      slowPeriod: 26,
      signalPeriod: 9,
      SimpleMAOscillator: false,
      SimpleMASignal: false,
    });
    const macdLast = macdArr.length > 0 ? macdArr[macdArr.length - 1] : null;
    // 获取最近 20 根 MACD 柱子历史
    const histogramHistory = macdArr.slice(-20).map(m => m.histogram ?? 0);
    
    // ATR
    const atrArr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
    const atr = atrArr.length > 0 ? atrArr[atrArr.length - 1] : null;
    
    // 动量计算
    const currentPrice = closes[n - 1];
    const price5 = n >= 6 ? closes[n - 6] : null;
    const price10 = n >= 11 ? closes[n - 11] : null;
    const price20 = n >= 21 ? closes[n - 21] : null;
    
    const mom5 = price5 !== null ? ((currentPrice - price5) / price5) * 100 : null;
    const mom10 = price10 !== null ? ((currentPrice - price10) / price10) * 100 : null;
    const mom20 = price20 !== null ? ((currentPrice - price20) / price20) * 100 : null;
    
    // 成交量分析
    const currentVol = volumes[n - 1] || 0;
    const recentVols = volumes.slice(-20);
    const avg20Vol = recentVols.length >= 20 
      ? recentVols.slice(0, -1).reduce((s, v) => s + v, 0) / 19 
      : null;
    const volRatio = avg20Vol && avg20Vol > 0 ? currentVol / avg20Vol : null;
    
    return {
      rsi,
      bollinger,
      ema: {
        ema9: ema9Arr.length > 0 ? ema9Arr[ema9Arr.length - 1] : null,
        ema20: ema20Arr.length > 0 ? ema20Arr[ema20Arr.length - 1] : null,
        ema50: ema50Arr.length > 0 ? ema50Arr[ema50Arr.length - 1] : null,
      },
      macd: {
        macd: macdLast?.MACD ?? null,
        signal: macdLast?.signal ?? null,
        histogram: macdLast?.histogram ?? null,
        histogramHistory,
      },
      atr,
      momentum: { mom5, mom10, mom20 },
      volume: { current: currentVol, avg20: avg20Vol, ratio: volRatio },
      bbWidth,
    };
  }

  // ============================================================
  // 核心方法: analyzeMarket (变色龙策略引擎)
  // ============================================================

  /**
   * 变色龙策略引擎 - 返回三种风险偏好的分析结果
   * 
   * 核心逻辑:
   * 1. 获取当前宏观状态 (优先熔断状态, 其次AI状态)
   * 2. 遍历三种风险偏好 (CONSERVATIVE, BALANCED, AGGRESSIVE)
   * 3. 根据市场状态动态调整策略逻辑
   */
  static analyzeMarket(params: MarketAnalysisParams): MultiProfileAnalysis {
    const { closes, currentPrice, cvdValue, regime } = params;

    // CVD 趋势判断
    const cvdTrend: 'bullish' | 'bearish' | 'neutral' = 
      cvdValue > 10 ? 'bullish' : cvdValue < -10 ? 'bearish' : 'neutral';

    // 初始化结果
    const results: Partial<MultiProfileAnalysis> = {};

    // 遍历三种风险偏好
    for (const profileName of ALL_RISK_PROFILES) {
      const profileParams = RISK_PROFILES[profileName];

      // 使用对应参数计算指标
      const rsiValues = this.calculateRSI(closes, profileParams.rsiPeriod);
      const bbValues = this.calculateBollinger(closes, 20, profileParams.bbDev);

      const currentRSI = rsiValues.length > 0 ? rsiValues[rsiValues.length - 1] : null;
      const currentBB = bbValues.length > 0 ? bbValues[bbValues.length - 1] : null;

      // 执行策略分析
      const analysis = this.analyzeProfile({
        profileName,
        profileParams,
        currentPrice,
        currentRSI,
        currentBB,
        cvdValue,
        cvdTrend,
        regime,
      });

      results[profileName] = analysis;
    }

    return results as MultiProfileAnalysis;
  }

  /**
   * 单个风险档位的策略分析
   */
  private static analyzeProfile(params: {
    profileName: RiskProfile;
    profileParams: typeof RISK_PROFILES.BALANCED;
    currentPrice: number;
    currentRSI: number | null;
    currentBB: BollingerResult | null;
    cvdValue: number;
    cvdTrend: 'bullish' | 'bearish' | 'neutral';
    regime: MarketRegime;
  }): ProfileAnalysis {
    const {
      profileParams,
      currentPrice,
      currentRSI,
      currentBB,
      cvdValue,
      cvdTrend,
      regime,
    } = params;

    const reasons: string[] = [];
    let signal: StrategySignalType = 'NEUTRAL';
    let confidence = 0;

    // v4.0: 移除熔断状态检查，熔断时按震荡处理
    // if (regime === MARKET_REGIMES.VOLATILE) { ... }

    // === 牛市策略: 只做多 (Buy the Dip) ===
    if (regime === MARKET_REGIMES.BULLISH) {
      // 调整后的超卖阈值 (更宽松)
      const adjustedOversold = profileParams.rsiOversold + BULLISH_ADJUSTMENTS.RSI_OVERSOLD_OFFSET;

      if (currentRSI !== null && currentBB !== null) {
        // 牛市做多条件:
        // 1. RSI 低于调整后阈值 (如 45)
        // 2. 价格在中轨或下方
        // 3. CVD 为正 (资金流入)
        const rsiCondition = currentRSI < adjustedOversold;
        const bbCondition = currentPrice <= currentBB.middle;
        const cvdCondition = cvdValue > 0;

        if (rsiCondition && bbCondition && cvdCondition) {
          signal = 'CALL';
          confidence = this.calculateConfidence(currentRSI, adjustedOversold, true);
          reasons.push(`📈 牛市做多 | RSI: ${currentRSI.toFixed(1)} < ${adjustedOversold}`);
          reasons.push(`价格 $${currentPrice.toLocaleString()} <= 中轨`);
          reasons.push(`CVD 正向流入: ${cvdValue.toFixed(2)}`);
        } else if (rsiCondition) {
          confidence = 30;
          reasons.push(`RSI 偏低 (${currentRSI.toFixed(1)}), 等待其他条件`);
        }
      }

      // 牛市禁止做空
      if (signal === 'NEUTRAL') {
        reasons.push('📈 牛市模式 - 只允许做多');    
      }
    }

    // === 熊市策略: 只做空 (Sell the Rally) ===
    else if (regime === MARKET_REGIMES.BEARISH) {
      // 调整后的超买阈值 (更宽松)
      const adjustedOverbought = profileParams.rsiOverbought - BEARISH_ADJUSTMENTS.RSI_OVERBOUGHT_OFFSET;

      if (currentRSI !== null && currentBB !== null) {
        // 熊市做空条件:
        // 1. RSI 高于调整后阈值 (如 55)
        // 2. 价格在中轨或上方
        // 3. CVD 为负 (资金流出)
        const rsiCondition = currentRSI > adjustedOverbought;
        const bbCondition = currentPrice >= currentBB.middle;
        const cvdCondition = cvdValue < 0;

        if (rsiCondition && bbCondition && cvdCondition) {
          signal = 'PUT';
          confidence = this.calculateConfidence(currentRSI, adjustedOverbought, false);
          reasons.push(`📉 熊市做空 | RSI: ${currentRSI.toFixed(1)} > ${adjustedOverbought}`);
          reasons.push(`价格 $${currentPrice.toLocaleString()} >= 中轨`);
          reasons.push(`CVD 负向流出: ${cvdValue.toFixed(2)}`);
        } else if (rsiCondition) {
          confidence = 30;
          reasons.push(`RSI 偏高 (${currentRSI.toFixed(1)}), 等待其他条件`);
        }
      }

      // 熊市禁止做多
      if (signal === 'NEUTRAL') {
        reasons.push('📉 熊市模式 - 只允许做空');
      }
    }

    // === 震荡策略: 高抛低吸 ===
    else {
      if (currentRSI !== null && currentBB !== null) {
        // 震荡市做多条件 (严格): RSI 超卖 + 价格触及下轨
        if (currentRSI < profileParams.rsiOversold && currentPrice < currentBB.lower) {
          signal = 'CALL';
          confidence = this.calculateConfidence(currentRSI, profileParams.rsiOversold, true);
          reasons.push(`📊 震荡做多 | RSI 超卖: ${currentRSI.toFixed(1)} < ${profileParams.rsiOversold}`);
          reasons.push(`价格触及布林下轨: $${currentBB.lower.toFixed(2)}`);
          if (cvdValue > 0) {
            confidence += 10;
            reasons.push(`CVD 支撑: ${cvdValue.toFixed(2)}`);
          }
        }
        // 震荡市做空条件 (严格): RSI 超买 + 价格触及上轨
        else if (currentRSI > profileParams.rsiOverbought && currentPrice > currentBB.upper) {
          signal = 'PUT';
          confidence = this.calculateConfidence(currentRSI, profileParams.rsiOverbought, false);
          reasons.push(`📊 震荡做空 | RSI 超买: ${currentRSI.toFixed(1)} > ${profileParams.rsiOverbought}`);
          reasons.push(`价格触及布林上轨: $${currentBB.upper.toFixed(2)}`);
          if (cvdValue < 0) {
            confidence += 10;
            reasons.push(`CVD 压力: ${cvdValue.toFixed(2)}`);
          }
        } else {
          reasons.push(`📊 震荡模式 - RSI: ${currentRSI?.toFixed(1) || 'N/A'}, 等待极端信号`);
        }
      }
    }

    // 限制置信度范围
    confidence = Math.min(100, Math.max(0, confidence));

    return {
      signal,
      confidence,
      regime,
      rsi: currentRSI,
      bollingerPB: currentBB?.pb ?? null,
      cvdTrend,
      reasons,
    };
  }

  /**
   * 计算置信度
   */
  private static calculateConfidence(
    rsi: number,
    threshold: number,
    isOversold: boolean
  ): number {
    // 基础置信度 50
    let confidence = 50;

    if (isOversold) {
      // RSI 越低于阈值，置信度越高
      const diff = threshold - rsi;
      confidence += Math.min(diff * 3, 40); // 最多加 40
    } else {
      // RSI 越高于阈值，置信度越高
      const diff = rsi - threshold;
      confidence += Math.min(diff * 3, 40);
    }

    return Math.round(confidence);
  }
}
