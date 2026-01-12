import _ from 'lodash';
import { config, STRATEGY_PARAMS, type Timeframe } from '../config/index.js';
import type { Signal, SignalType, BollingerResult } from '../types/index.js';

interface AnalyzeParams {
  price: number;
  cvd: number;
  rsi: number | null;
  bollinger: BollingerResult | null;
  symbol: string;
  timeframe: Timeframe;
}

export class StrategyService {
  /**
   * 多指标组合策略分析
   *
   * Strong Call: CVD > 0 AND RSI < 30 AND Price < BB.lower
   * Strong Put:  CVD < 0 AND RSI > 70 AND Price > BB.upper
   */
  static analyze(params: AnalyzeParams): Signal {
    const { price, cvd, rsi, bollinger, symbol, timeframe } = params;
    const reasons: string[] = [];
    let score = 0;

    // CVD 分析
    if (cvd > 0) {
      score += 1;
      reasons.push('CVD 正向 (买盘占优)');
    } else if (cvd < 0) {
      score -= 1;
      reasons.push('CVD 负向 (卖盘占优)');
    }

    // RSI 分析 (使用 timeframe 特定参数)
    if (rsi !== null) {
      // 获取对应时间帧的策略参数，如果没有则使用默认
      const tfParams = STRATEGY_PARAMS[timeframe] || config.strategy.rsi;
      const { oversold, overbought } = tfParams;
      
      if (rsi < oversold) {
        score += 2;
        reasons.push(`RSI 超卖 (${_.round(rsi, 1)} < ${oversold})`);
      } else if (rsi > overbought) {
        score -= 2;
        reasons.push(`RSI 超买 (${_.round(rsi, 1)} > ${overbought})`);
      } else if (rsi < 45) {
        score += 0.5;
        reasons.push(`RSI 偏低 (${_.round(rsi, 1)})`);
      } else if (rsi > 55) {
        score -= 0.5;
        reasons.push(`RSI 偏高 (${_.round(rsi, 1)})`);
      }
    }

    // 布林带分析
    if (bollinger) {
      if (price < bollinger.lower) {
        score += 1.5;
        reasons.push('价格触及布林下轨');
      } else if (price > bollinger.upper) {
        score -= 1.5;
        reasons.push('价格触及布林上轨');
      } else if (price < bollinger.middle) {
        score += 0.5;
        reasons.push('价格在布林中轨下方');
      } else if (price > bollinger.middle) {
        score -= 0.5;
        reasons.push('价格在布林中轨上方');
      }
    }

    // 生成信号类型
    let type: SignalType = 'NEUTRAL';
    if (score >= 3) type = 'STRONG_CALL';
    else if (score >= 1.5) type = 'CALL';
    else if (score <= -3) type = 'STRONG_PUT';
    else if (score <= -1.5) type = 'PUT';

    // 计算置信度 (0-1)
    const confidence = Math.min(Math.abs(score) / 5, 1);

    return {
      type,
      price,
      time: Date.now(),
      reasons,
      confidence: _.round(confidence, 2),
      symbol,
      timeframe,
    };
  }

  /**
   * 判断信号是否值得推送
   */
  static isSignificant(signal: Signal): boolean {
    return signal.type !== 'NEUTRAL' && signal.confidence >= 0.4;
  }

  /**
   * 获取信号的显示颜色
   */
  static getSignalColor(type: SignalType): string {
    switch (type) {
      case 'STRONG_CALL':
        return '#22c55e'; // 深绿
      case 'CALL':
        return '#86efac'; // 浅绿
      case 'STRONG_PUT':
        return '#ef4444'; // 深红
      case 'PUT':
        return '#fca5a5'; // 浅红
      default:
        return '#9ca3af'; // 灰色
    }
  }

  /**
   * 获取信号的显示文本
   */
  static getSignalText(type: SignalType): string {
    switch (type) {
      case 'STRONG_CALL':
        return '强烈看涨 ↑↑';
      case 'CALL':
        return '看涨 ↑';
      case 'STRONG_PUT':
        return '强烈看跌 ↓↓';
      case 'PUT':
        return '看跌 ↓';
      default:
        return '中性 →';
    }
  }
}
