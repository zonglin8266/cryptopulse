/**
 * 多时间周期行情计算服务
 * 
 * 为每个时间周期独立计算行情状态，而不依赖于HMM的单一5分钟数据
 * 使用技术指标方法实时计算每个周期的行情
 */

import { log } from '../utils/logger.js';
import { getMarketService } from './MarketService.js';
import type { Timeframe } from '../config/index.js';
import type { Candle } from '../types/index.js';

// 行情类型定义
export type RegimeType = 
  | 'Squeeze'          // 挤压盘整：ATR极低，波动收窄
  | 'Range'            // 区间震荡：价格在固定区间内波动
  | 'Weak Trend'       // 弱势趋势：有方向但力度不强
  | 'Strong Trend'     // 强势趋势：明确的方向和力度
  | 'Choppy High-Vol'  // 高波震荡：高波动但无明确方向
  | 'Volatility Spike';// 剧烈波动：极端的价格波动

// 行情信息
export interface RegimeInfo {
  regime: RegimeType;
  regime_cn: string;
  confidence: number;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  color: string;
  timestamp: number;
  timeframe: Timeframe;
  features?: {
    atr: number;
    atrPercent: number;
    rsi: number;
    bbWidth: number;
    pricePosition: number; // -1到1，表示价格在BB带中的位置
    momentum5: number;
    momentum10: number;
    trend: 'up' | 'down' | 'sideways';
    volatility: 'low' | 'medium' | 'high' | 'extreme';
  };
}

// 行情中文名映射
const REGIME_CN_MAP: Record<RegimeType, string> = {
  'Squeeze': '挤压盘整',
  'Range': '区间震荡',
  'Weak Trend': '弱势趋势',
  'Strong Trend': '强势趋势',
  'Choppy High-Vol': '高波震荡',
  'Volatility Spike': '剧烈波动',
};

// 行情颜色映射
const REGIME_COLOR_MAP: Record<RegimeType, string> = {
  'Squeeze': '#8B5CF6',        // 紫色
  'Range': '#64748B',          // 灰色
  'Weak Trend': '#3B82F6',     // 蓝色
  'Strong Trend': '#22C55E',   // 绿色
  'Choppy High-Vol': '#F59E0B', // 橙色
  'Volatility Spike': '#EF4444', // 红色
};

export class MultiTimeframeRegimeService {
  private static instance: MultiTimeframeRegimeService;
  
  private constructor() {
    log.info('┌─────────────────────────────────────────');
    log.info('│ 📊 MultiTimeframeRegimeService Initialized');
    log.info('│ Support: 1m, 5m, 10m, 15m, 30m, 1h');
    log.info('└─────────────────────────────────────────');
  }

  static getInstance(): MultiTimeframeRegimeService {
    if (!MultiTimeframeRegimeService.instance) {
      MultiTimeframeRegimeService.instance = new MultiTimeframeRegimeService();
    }
    return MultiTimeframeRegimeService.instance;
  }

  /**
   * 计算指定时间周期的行情
   */
  calculateRegime(
    candles: Candle[], 
    timeframe: Timeframe,
    currentPrice?: number
  ): RegimeInfo {
    if (candles.length < 20) {
      return this.getDefaultRegime(timeframe);
    }

    // 提取价格数据
    const closes = candles.map(c => c.close);
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const volumes = candles.map(c => c.volume);
    
    // 计算技术指标
    const indicators = this.calculateIndicators(closes, highs, lows, volumes);
    
    // 判断行情类型
    const regime = this.identifyRegime(indicators, timeframe);
    
    // 判断方向
    const direction = this.identifyDirection(indicators);
    
    // 计算置信度
    const confidence = this.calculateConfidence(indicators, regime);

    return {
      regime,
      regime_cn: REGIME_CN_MAP[regime],
      confidence,
      direction,
      color: REGIME_COLOR_MAP[regime],
      timestamp: Date.now(),
      timeframe,
      features: {
        atr: indicators.atr,
        atrPercent: indicators.atrPercent,
        rsi: indicators.rsi,
        bbWidth: indicators.bbWidth,
        pricePosition: indicators.bbPosition,
        momentum5: indicators.mom5,
        momentum10: indicators.mom10,
        trend: indicators.trend,
        volatility: indicators.volatility,
      },
    };
  }

  /**
   * 计算技术指标
   */
  private calculateIndicators(
    closes: number[],
    highs: number[],
    lows: number[],
    volumes: number[]
  ) {
    const len = closes.length;
    const currentPrice = closes[len - 1];
    
    // ATR (Average True Range) - 14周期
    const atr = this.calculateATR(highs, lows, closes, 14);
    const atrPercent = (atr / currentPrice) * 100;
    
    // RSI - 14周期
    const rsi = this.calculateRSI(closes, 14);
    
    // Bollinger Bands - 20周期，2倍标准差
    const bb = this.calculateBollingerBands(closes, 20, 2);
    const bbWidth = ((bb.upper - bb.lower) / bb.middle) * 100;
    const bbPosition = (currentPrice - bb.lower) / (bb.upper - bb.lower) * 2 - 1; // -1到1
    
    // 动量
    const mom5 = len >= 5 ? ((closes[len-1] - closes[len-5]) / closes[len-5]) * 100 : 0;
    const mom10 = len >= 10 ? ((closes[len-1] - closes[len-10]) / closes[len-10]) * 100 : 0;
    const mom20 = len >= 20 ? ((closes[len-1] - closes[len-20]) / closes[len-20]) * 100 : 0;
    
    // 移动平均
    const sma20 = this.calculateSMA(closes.slice(-20), 20);
    const sma50 = len >= 50 ? this.calculateSMA(closes.slice(-50), 50) : sma20;
    
    // 趋势判断
    let trend: 'up' | 'down' | 'sideways' = 'sideways';
    if (currentPrice > sma20 && sma20 > sma50 && mom10 > 0.5) {
      trend = 'up';
    } else if (currentPrice < sma20 && sma20 < sma50 && mom10 < -0.5) {
      trend = 'down';
    }
    
    // 波动率级别 - 根据实际BTC波动率调整
    let volatility: 'low' | 'medium' | 'high' | 'extreme' = 'medium';
    if (atrPercent < 0.15) {
      volatility = 'low';
    } else if (atrPercent < 0.25) {
      volatility = 'medium';
    } else if (atrPercent < 0.5) {
      volatility = 'high';
    } else {
      volatility = 'extreme';
    }
    
    // 成交量比率
    const avgVolume = volumes.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const volRatio = volumes[len-1] / avgVolume;
    
    return {
      atr,
      atrPercent,
      rsi,
      bbWidth,
      bbPosition,
      bbUpper: bb.upper,
      bbLower: bb.lower,
      bbMiddle: bb.middle,
      mom5,
      mom10,
      mom20,
      sma20,
      sma50,
      trend,
      volatility,
      volRatio,
      currentPrice,
    };
  }

  /**
   * 识别行情类型
   */
  private identifyRegime(indicators: any, timeframe: Timeframe): RegimeType {
    const { 
      atrPercent, 
      bbWidth, 
      bbPosition,
      rsi, 
      trend, 
      volatility,
      mom5,
      mom10,
      volRatio
    } = indicators;
    
    // 调试输出
    if (Math.random() < 0.1) { // 10%的概率输出调试信息
      console.log(`[REGIME DEBUG ${timeframe}] ATR%: ${atrPercent?.toFixed(2)}, BB Width: ${bbWidth?.toFixed(2)}, Volatility: ${volatility}, Mom5: ${mom5?.toFixed(2)}, Mom10: ${mom10?.toFixed(2)}, RSI: ${rsi?.toFixed(1)}`);
    }

    // 剧烈波动 (Exhaustion) - 极高的ATR或极端的价格变动
    if (volatility === 'extreme' || Math.abs(mom5) > 1.5) {
      return 'Exhaustion';
    }

    // 强势趋势 (Strong Trend) - 强烈的方向性动量（优先判断）
    if (Math.abs(mom10) > 0.8 && Math.abs(bbPosition) > 0.5) {
      return 'Strong Trend';
    }
    if (rsi > 65 && mom10 > 0.5) {
      return 'Strong Trend';
    }
    if (rsi < 35 && mom10 < -0.5) {
      return 'Strong Trend';
    }

    // 高波震荡 (Choppy) - 高波动但方向不明
    if (volatility === 'high') {
      if (Math.abs(mom10) < 0.3) {
        return 'Choppy';
      }
    }
    
    // 趋势构建 (Trend Build) - 温和的方向性动量
    if (Math.abs(mom10) > 0.4) {
      return 'Trend Build';
    }
    if (Math.abs(mom5) > 0.5 && Math.abs(bbPosition) > 0.3) {
      return 'Trend Build';
    }
    
    // 静默/吸筹 (Quiet) - 极低的波动率
    if (volatility === 'low' && bbWidth < 0.5 && Math.abs(mom10) < 0.2) {
      return 'Quiet';
    }

    // 默认：区间震荡 (Range)
    return 'Range';
  }

  /**
   * 判断方向
   */
  private identifyDirection(indicators: any): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
    const { trend, mom10, rsi, bbPosition } = indicators;
    
    let bullishScore = 0;
    let bearishScore = 0;
    
    // 趋势得分
    if (trend === 'up') bullishScore += 2;
    if (trend === 'down') bearishScore += 2;
    
    // 动量得分
    if (mom10 > 1) bullishScore += 2;
    else if (mom10 > 0) bullishScore += 1;
    if (mom10 < -1) bearishScore += 2;
    else if (mom10 < 0) bearishScore += 1;
    
    // RSI得分
    if (rsi > 60) bullishScore += 1;
    if (rsi < 40) bearishScore += 1;
    
    // BB位置得分
    if (bbPosition > 0.5) bullishScore += 1;
    if (bbPosition < -0.5) bearishScore += 1;
    
    // 判断方向
    if (bullishScore - bearishScore >= 2) return 'BULLISH';
    if (bearishScore - bullishScore >= 2) return 'BEARISH';
    return 'NEUTRAL';
  }

  /**
   * 计算置信度
   */
  private calculateConfidence(indicators: any, regime: RegimeType): number {
    let confidence = 0.5; // 基础置信度
    
    // 根据指标一致性增加置信度
    const { trend, volatility, mom10, rsi, bbPosition } = indicators;
    
    switch (regime) {
      case 'Strong Trend':
        if (trend !== 'sideways') confidence += 0.2;
        if (Math.abs(mom10) > 1.5) confidence += 0.15;
        if ((trend === 'up' && rsi > 60) || (trend === 'down' && rsi < 40)) confidence += 0.15;
        break;
        
      case 'Quiet':
        if (volatility === 'low') confidence += 0.3;
        if (Math.abs(mom10) < 0.3) confidence += 0.2;
        break;
        
      case 'Exhaustion':
        if (volatility === 'extreme') confidence += 0.4;
        break;
        
      case 'Range':
        if (Math.abs(bbPosition) < 0.5) confidence += 0.2;
        if (Math.abs(mom10) < 0.5) confidence += 0.2;
        if (rsi > 40 && rsi < 60) confidence += 0.1;
        break;
        
      default:
        confidence += 0.2;
    }
    
    return Math.min(confidence, 1.0);
  }

  /**
   * 获取默认行情
   */
  private getDefaultRegime(timeframe: Timeframe): RegimeInfo {
    return {
      regime: 'Range',
      regime_cn: '区间震荡',
      confidence: 0.5,
      direction: 'NEUTRAL',
      color: REGIME_COLOR_MAP['Range'],
      timestamp: Date.now(),
      timeframe,
    };
  }

  /**
   * 计算 ATR
   */
  private calculateATR(highs: number[], lows: number[], closes: number[], period: number): number {
    if (highs.length < period) return 0;
    
    const trs: number[] = [];
    for (let i = 1; i < highs.length; i++) {
      const high = highs[i];
      const low = lows[i];
      const prevClose = closes[i - 1];
      const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
      trs.push(tr);
    }
    
    if (trs.length < period) return 0;
    
    // 简单移动平均
    const recentTrs = trs.slice(-period);
    return recentTrs.reduce((a, b) => a + b, 0) / period;
  }

  /**
   * 计算 RSI
   */
  private calculateRSI(closes: number[], period: number): number {
    if (closes.length < period + 1) return 50;
    
    const changes: number[] = [];
    for (let i = 1; i < closes.length; i++) {
      changes.push(closes[i] - closes[i - 1]);
    }
    
    const recentChanges = changes.slice(-period);
    const gains = recentChanges.filter(c => c > 0);
    const losses = recentChanges.filter(c => c < 0);
    
    const avgGain = gains.length > 0 ? gains.reduce((a, b) => a + b, 0) / period : 0;
    const avgLoss = losses.length > 0 ? Math.abs(losses.reduce((a, b) => a + b, 0)) / period : 0;
    
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
  }

  /**
   * 计算布林带
   */
  private calculateBollingerBands(
    closes: number[], 
    period: number, 
    stdDev: number
  ): { upper: number; middle: number; lower: number } {
    if (closes.length < period) {
      const last = closes[closes.length - 1] || 0;
      return { upper: last, middle: last, lower: last };
    }
    
    const recentCloses = closes.slice(-period);
    const middle = this.calculateSMA(recentCloses, period);
    const std = this.calculateStandardDeviation(recentCloses, middle);
    
    return {
      upper: middle + stdDev * std,
      middle,
      lower: middle - stdDev * std,
    };
  }

  /**
   * 计算简单移动平均
   */
  private calculateSMA(values: number[], period: number): number {
    if (values.length < period) return values[values.length - 1] || 0;
    const recent = values.slice(-period);
    return recent.reduce((a, b) => a + b, 0) / period;
  }

  /**
   * 计算标准差
   */
  private calculateStandardDeviation(values: number[], mean: number): number {
    const squaredDiffs = values.map(v => Math.pow(v - mean, 2));
    const avgSquaredDiff = squaredDiffs.reduce((a, b) => a + b, 0) / values.length;
    return Math.sqrt(avgSquaredDiff);
  }

  /**
   * 批量计算历史K线的行情
   */
  calculateHistoricalRegimes(
    candles: Candle[],
    timeframe: Timeframe,
    windowSize = 50
  ): RegimeInfo[] {
    const regimes: RegimeInfo[] = [];
    
    // 至少需要windowSize根K线才能计算
    if (candles.length < windowSize) {
      return [];
    }
    
    // 滑动窗口计算每个时间点的行情
    for (let i = windowSize; i <= candles.length; i++) {
      const window = candles.slice(i - windowSize, i);
      const regime = this.calculateRegime(window, timeframe);
      
      // 设置正确的时间戳（使用最后一根K线的时间）
      regime.timestamp = window[window.length - 1].time;
      
      regimes.push(regime);
    }
    
    return regimes;
  }
}

// 导出单例
export const multiTimeframeRegimeService = MultiTimeframeRegimeService.getInstance();