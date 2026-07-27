import { RSI, ATR, BollingerBands, MACD } from 'technicalindicators';
import type { Timeframe } from '../config/index.js';
import type { Candle, Signal, SignalType } from '../types/index.js';
import { MARKET_REGIMES, type MarketRegime } from '../config/strategy.js';
import { log } from '../utils/logger.js';
import { marketService } from './MarketService.js';

type Session = 'asia' | 'europe' | 'us' | 'late';

interface StrategyRule {
  code: string;
  regime: MarketRegime;
  session: Session | 'any';
  direction: 'CALL' | 'PUT';
  winRate: number;  // 参考胜率
  check: (ctx: StrategyContext) => boolean;
  description: string;
}

interface StrategyContext {
  price: number;
  rsi: number;
  mom3: number;
  mom5: number;
  mom10: number;
  atrSpike: boolean;
  volRatio: number;
  bbUpper: number | null;
  bbLower: number | null;
  cvdStrong: boolean;
  cvdWeak: boolean;
  macdHistUp: boolean;
  macdHistDn: boolean;
  macdHist: number;
  session: Session;
  regime: MarketRegime;
}

/**
 * EliteStrategyService V2
 * - 基于90天全因子网格回测优化
 * - 纳入70个胜率>=60%的策略组合
 * - 按行情×时段严格门控
 * - 预期：16+信号/天，综合胜率65%+
 */
export class EliteStrategyService {
  /**
   * 策略规则表（按期望收益×频次排序）
   * 数据来源：90天全因子网格回测
   */
  private static RULES: StrategyRule[] = [
    // ===== 高胜率组 (>=70%) =====
    { code: 'BB_UPPER_VOL_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'PUT', winRate: 86.4,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper,
      description: '布林上轨突破+波动市+欧盘' },
    { code: 'BB_UPPER_BULL_LATE', regime: 'BULLISH', session: 'late', direction: 'PUT', winRate: 80.0,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper,
      description: '布林上轨突破+牛市+晚盘' },
    { code: 'HIGHVOL_UP_VOL_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'PUT', winRate: 79.2,
      check: (c) => c.volRatio > 1.5 && c.mom5 > 0.3,
      description: '放量上涨+波动市+欧盘' },
    { code: 'CVD_STRONG_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', winRate: 75.0,
      check: (c) => c.cvdStrong,
      description: 'CVD强涨+波动市+亚盘' },
    { code: 'MOM10_DN_BULL_EU', regime: 'BULLISH', session: 'europe', direction: 'CALL', winRate: 73.9,
      check: (c) => c.mom10 < -0.7,
      description: '10根跌幅>0.7%+牛市+欧盘' },
    { code: 'MOM3_DN_VOL_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', winRate: 72.7,
      check: (c) => c.mom3 < -0.4,
      description: '3根跌幅>0.4%+波动市+晚盘' },
    { code: 'MOM5_UP_SIDE_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'PUT', winRate: 72.7,
      check: (c) => c.mom5 > 0.5,
      description: '5根涨幅>0.5%+震荡市+晚盘' },
    { code: 'MOM5_DN_VOL_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', winRate: 72.7,
      check: (c) => c.mom5 < -0.6,
      description: '5根跌幅>0.6%+波动市+欧盘' },
    { code: 'MOM10_UP_BEAR_ASIA', regime: 'BEARISH', session: 'asia', direction: 'PUT', winRate: 72.0,
      check: (c) => c.mom10 > 1.0,
      description: '10根涨幅>1%+熊市+亚盘' },
    { code: 'RSI_LOW_SIDE_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', winRate: 71.4,
      check: (c) => c.rsi < 25,
      description: 'RSI<25+震荡市+晚盘' },
    { code: 'MOM3_DN_SIDE_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', winRate: 71.4,
      check: (c) => c.mom3 < -0.4,
      description: '3根跌幅>0.4%+震荡市+晚盘' },
    { code: 'MOM10_RSI_BEAR_US', regime: 'BEARISH', session: 'us', direction: 'PUT', winRate: 70.7,
      check: (c) => c.mom10 > 0.7 && c.rsi > 65,
      description: '10根涨幅>0.7%+RSI>65+熊市+美盘' },
    { code: 'MOM10_RSI_BULL_EU', regime: 'BULLISH', session: 'europe', direction: 'CALL', winRate: 70.0,
      check: (c) => c.mom10 < -0.7 && c.rsi < 35,
      description: '10根跌幅>0.7%+RSI<35+牛市+欧盘' },

    // ===== 中高胜率组 (65-70%) =====
    { code: 'HIGHVOL_UP_SIDE_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'PUT', winRate: 69.6,
      check: (c) => c.volRatio > 1.5 && c.mom5 > 0.3,
      description: '放量上涨+震荡市+晚盘' },
    { code: 'HIGHVOL_DN_VOL_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', winRate: 69.6,
      check: (c) => c.volRatio > 1.5 && c.mom5 < -0.3,
      description: '放量下跌+波动市+欧盘' },
    { code: 'BB_DN_RSI_VOL_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', winRate: 69.0,
      check: (c) => c.bbLower !== null && c.price < c.bbLower && c.rsi < 35,
      description: '布林下轨+RSI<35+波动市+欧盘' },
    { code: 'MOM3_DN_VOL_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', winRate: 68.8,
      check: (c) => c.mom3 < -0.4,
      description: '3根跌幅>0.4%+波动市+欧盘' },
    { code: 'LOWVOL_UP_BEAR_EU', regime: 'BEARISH', session: 'europe', direction: 'PUT', winRate: 68.0,
      check: (c) => c.volRatio < 0.6 && c.mom5 > 0.3,
      description: '缩量上涨+熊市+欧盘' },
    { code: 'CVD_STRONG_SIDE_US', regime: 'SIDEWAYS', session: 'us', direction: 'PUT', winRate: 67.9,
      check: (c) => c.cvdStrong,
      description: 'CVD强涨+震荡市+美盘' },
    { code: 'CVD_STRONG_SIDE_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'PUT', winRate: 67.5,
      check: (c) => c.cvdStrong,
      description: 'CVD强涨+震荡市+欧盘' },
    { code: 'BB_UPPER_BULL_EU', regime: 'BULLISH', session: 'europe', direction: 'PUT', winRate: 67.4,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper,
      description: '布林上轨突破+牛市+欧盘' },
    { code: 'BB_LOWER_BULL_EU', regime: 'BULLISH', session: 'europe', direction: 'CALL', winRate: 67.2,
      check: (c) => c.bbLower !== null && c.price < c.bbLower,
      description: '布林下轨+牛市+欧盘' },
    { code: 'BB_LOWER_VOL_US', regime: 'SIDEWAYS', session: 'us', direction: 'CALL', winRate: 67.2,
      check: (c) => c.bbLower !== null && c.price < c.bbLower,
      description: '布林下轨+波动市+美盘' },
    { code: 'MACD_NEGUP_VOL_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', winRate: 66.7,
      check: (c) => c.macdHist < -50 && c.macdHistUp,
      description: 'MACD负区反转+波动市+晚盘' },
    { code: 'RSI_HIGH_BULL_EU', regime: 'BULLISH', session: 'europe', direction: 'PUT', winRate: 66.7,
      check: (c) => c.rsi > 70,
      description: 'RSI>70+牛市+欧盘' },
    { code: 'BB_DN_RSI_BEAR_ASIA', regime: 'BEARISH', session: 'asia', direction: 'CALL', winRate: 65.8,
      check: (c) => c.bbLower !== null && c.price < c.bbLower && c.rsi < 35,
      description: '布林下轨+RSI<35+熊市+亚盘' },
    { code: 'CVD_WEAK_SIDE_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', winRate: 65.7,
      check: (c) => c.cvdWeak,
      description: 'CVD弱势+震荡市+欧盘' },
    { code: 'MACD_NEGUP_BULL_EU', regime: 'BULLISH', session: 'europe', direction: 'CALL', winRate: 65.6,
      check: (c) => c.macdHist < -50 && c.macdHistUp,
      description: 'MACD负区反转+牛市+欧盘' },
    { code: 'MOM10_DN_VOL_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', winRate: 65.4,
      check: (c) => c.mom10 < -0.7,
      description: '10根跌幅>0.7%+波动市+晚盘' },
    { code: 'RSI_HIGH_BEAR_EU', regime: 'BEARISH', session: 'europe', direction: 'PUT', winRate: 65.1,
      check: (c) => c.rsi > 70,
      description: 'RSI>70+熊市+欧盘' },
    { code: 'MOM10_RSI_BULL_US', regime: 'BULLISH', session: 'us', direction: 'PUT', winRate: 65.0,
      check: (c) => c.mom10 > 0.7 && c.rsi > 65,
      description: '10根涨幅>0.7%+RSI>65+牛市+美盘' },
    { code: 'RSI_HIGH75_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', winRate: 65.0,
      check: (c) => c.rsi > 75,
      description: 'RSI>75+波动市+亚盘' },
    { code: 'MOM10_DN_BEAR_LATE', regime: 'BEARISH', session: 'late', direction: 'CALL', winRate: 65.0,
      check: (c) => c.mom10 < -0.7,
      description: '10根跌幅>0.7%+熊市+晚盘' },

    // ===== 稳定胜率组 (60-65%) =====
    { code: 'MOM5_UP_SIDE_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'PUT', winRate: 64.7,
      check: (c) => c.mom5 > 0.6,
      description: '5根涨幅>0.6%+震荡市+欧盘' },
    { code: 'MOM10_DN_VOL_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', winRate: 64.5,
      check: (c) => c.mom10 < -0.7,
      description: '10根跌幅>0.7%+波动市+欧盘' },
    { code: 'MOM5_DN_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'CALL', winRate: 64.4,
      check: (c) => c.mom5 < -0.5,
      description: '5根跌幅>0.5%+波动市+亚盘' },
    { code: 'BB_UP_RSI_VOL_US', regime: 'SIDEWAYS', session: 'us', direction: 'PUT', winRate: 64.3,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper && c.rsi > 65,
      description: '布林上轨+RSI>65+波动市+美盘' },
    { code: 'LOWVOL_UP_BULL_US', regime: 'BULLISH', session: 'us', direction: 'PUT', winRate: 64.0,
      check: (c) => c.volRatio < 0.6 && c.mom5 > 0.3,
      description: '缩量上涨+牛市+美盘' },
    { code: 'BB_DN_RSI_BULL_EU', regime: 'BULLISH', session: 'europe', direction: 'CALL', winRate: 63.9,
      check: (c) => c.bbLower !== null && c.price < c.bbLower && c.rsi < 35,
      description: '布林下轨+RSI<35+牛市+欧盘' },
    { code: 'BB_UP_RSI_SIDE_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'PUT', winRate: 63.8,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper && c.rsi > 65,
      description: '布林上轨+RSI>65+震荡市+晚盘' },
    { code: 'MOM3_DN_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'CALL', winRate: 63.3,
      check: (c) => c.mom3 < -0.4,
      description: '3根跌幅>0.4%+波动市+亚盘' },
    { code: 'RSI_HIGH_SIDE_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'PUT', winRate: 63.2,
      check: (c) => c.rsi > 70,
      description: 'RSI>70+震荡市+晚盘' },
    { code: 'BB_DN_RSI_VOL_US', regime: 'SIDEWAYS', session: 'us', direction: 'CALL', winRate: 62.2,
      check: (c) => c.bbLower !== null && c.price < c.bbLower && c.rsi < 35,
      description: '布林下轨+RSI<35+波动市+美盘' },
    { code: 'BB_UPPER_BULL_US', regime: 'BULLISH', session: 'us', direction: 'PUT', winRate: 62.2,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper,
      description: '布林上轨突破+牛市+美盘' },
    { code: 'MOM10_DN_SIDE_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', winRate: 62.2,
      check: (c) => c.mom10 < -0.7,
      description: '10根跌幅>0.7%+震荡市+欧盘' },
    { code: 'RSI_LOW_BEAR_ASIA', regime: 'BEARISH', session: 'asia', direction: 'CALL', winRate: 62.2,
      check: (c) => c.rsi < 30,
      description: 'RSI<30+熊市+亚盘' },
    { code: 'BB_UP_RSI_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', winRate: 61.9,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper && c.rsi > 65,
      description: '布林上轨+RSI>65+波动市+亚盘' },
    { code: 'HIGHVOL_DN_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'CALL', winRate: 61.8,
      check: (c) => c.volRatio > 1.5 && c.mom5 < -0.3,
      description: '放量下跌+波动市+亚盘' },
    { code: 'BB_UP_RSI_BEAR_EU', regime: 'BEARISH', session: 'europe', direction: 'PUT', winRate: 61.5,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper && c.rsi > 65,
      description: '布林上轨+RSI>65+熊市+欧盘' },
    { code: 'HIGHVOL_DN_BULL_ASIA', regime: 'BULLISH', session: 'asia', direction: 'CALL', winRate: 61.5,
      check: (c) => c.volRatio > 1.5 && c.mom5 < -0.3,
      description: '放量下跌+牛市+亚盘' },
    { code: 'MOM5_DN_SIDE_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', winRate: 61.5,
      check: (c) => c.mom5 < -0.5,
      description: '5根跌幅>0.5%+震荡市+晚盘' },
    { code: 'HIGHVOL_DN_BEAR_EU', regime: 'BEARISH', session: 'europe', direction: 'CALL', winRate: 61.3,
      check: (c) => c.volRatio > 1.5 && c.mom5 < -0.3,
      description: '放量下跌+熊市+欧盘' },
    { code: 'MOM10_UP_BEAR_US', regime: 'BEARISH', session: 'us', direction: 'PUT', winRate: 61.3,
      check: (c) => c.mom10 > 0.8,
      description: '10根涨幅>0.8%+熊市+美盘' },
    { code: 'MOM3_UP_SIDE_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'PUT', winRate: 61.0,
      check: (c) => c.mom3 > 0.4,
      description: '3根涨幅>0.4%+震荡市+欧盘' },
    { code: 'BB_DN_RSI_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'CALL', winRate: 60.9,
      check: (c) => c.bbLower !== null && c.price < c.bbLower && c.rsi < 35,
      description: '布林下轨+RSI<35+波动市+亚盘' },
    { code: 'MOM5_UP_SIDE_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', winRate: 60.6,
      check: (c) => c.mom5 > 0.6,
      description: '5根涨幅>0.6%+震荡市+亚盘' },
    { code: 'LOWVOL_UP_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', winRate: 60.6,
      check: (c) => c.volRatio < 0.6 && c.mom5 > 0.3,
      description: '缩量上涨+波动市+亚盘' },
    { code: 'BB_UPPER_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', winRate: 60.5,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper,
      description: '布林上轨突破+波动市+亚盘' },
    { code: 'BB_UPPER_BEAR_ASIA', regime: 'BEARISH', session: 'asia', direction: 'PUT', winRate: 60.5,
      check: (c) => c.bbUpper !== null && c.price > c.bbUpper,
      description: '布林上轨突破+熊市+亚盘' },
    { code: 'MOM3_UP_BULL_US', regime: 'BULLISH', session: 'us', direction: 'PUT', winRate: 60.5,
      check: (c) => c.mom3 > 0.4,
      description: '3根涨幅>0.4%+牛市+美盘' },
    { code: 'RSI_HIGH_SIDE_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', winRate: 60.3,
      check: (c) => c.rsi > 70,
      description: 'RSI>70+震荡市+亚盘' },
    { code: 'MOM10_UP_BEAR_US2', regime: 'BEARISH', session: 'us', direction: 'PUT', winRate: 60.2,
      check: (c) => c.mom10 > 0.7,
      description: '10根涨幅>0.7%+熊市+美盘' },
    { code: 'HIGHVOL_UP_VOL_LATE', regime: 'SIDEWAYS', session: 'late', direction: 'PUT', winRate: 60.0,
      check: (c) => c.volRatio > 1.5 && c.mom5 > 0.3,
      description: '放量上涨+波动市+晚盘' },
    { code: 'MOM5_UP_SIDE_EU2', regime: 'SIDEWAYS', session: 'europe', direction: 'PUT', winRate: 60.0,
      check: (c) => c.mom5 > 0.5,
      description: '5根涨幅>0.5%+震荡市+欧盘' },
    { code: 'MOM5_DN_VOL_EU', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', winRate: 60.0,
      check: (c) => c.mom5 < -0.5,
      description: '5根跌幅>0.5%+波动市+欧盘' },
    { code: 'MOM5_UP_BULL_US', regime: 'BULLISH', session: 'us', direction: 'PUT', winRate: 60.0,
      check: (c) => c.mom5 > 0.6,
      description: '5根涨幅>0.6%+牛市+美盘' },
    { code: 'MOM10_UP_VOL_ASIA', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', winRate: 60.0,
      check: (c) => c.mom10 > 1.0,
      description: '10根涨幅>1%+波动市+亚盘' },
  ];

  static analyze10m(params: {
    symbol: string;
    timeframe: Timeframe;
    kline: Candle;
    regime: MarketRegime;
    closes: number[];
    cvdCumulative: number;
  }): Signal | null {
    const { symbol, timeframe, kline, regime, closes } = params;

    if (timeframe !== '5m') return null;

    const buffer: Candle[] = marketService.getPriceBuffer('5m') as any;
    if (!buffer || buffer.length < 25 || closes.length < 15) return null;

    // 计算所有指标
    const ctx = this.buildContext(buffer, closes, kline, regime);
    if (!ctx) return null;

    // 按规则表匹配（按胜率排序，优先返回高胜率）
    const matchedRules = this.RULES.filter(rule => {
      if (rule.regime !== regime) return false;
      if (rule.session !== 'any' && rule.session !== ctx.session) return false;
      return rule.check(ctx);
    });

    if (matchedRules.length === 0) return null;

    // 返回最高胜率的规则
    const best = matchedRules[0];
    const isStrong = best.winRate >= 70;
    const signalType: SignalType = best.direction === 'CALL'
      ? (isStrong ? 'STRONG_CALL' : 'CALL')
      : (isStrong ? 'STRONG_PUT' : 'PUT');

    return {
      type: signalType,
      price: kline.close,
      time: Date.now(),
      reasons: [
        `[${best.code}] ${best.description}`,
        `Regime=${regime}`,
        `Session=${ctx.session}`,
        `WinRate=${best.winRate.toFixed(1)}%`,
      ],
      confidence: Math.min(0.5 + (best.winRate - 55) / 50, 0.95),
      symbol,
      timeframe,
    };
  }

  private static buildContext(
    buffer: Candle[],
    closes: number[],
    kline: Candle,
    regime: MarketRegime
  ): StrategyContext | null {
    try {
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const volumes = buffer.map(c => c.volume);

      // RSI
      const rsiArr = RSI.calculate({ values: closes, period: 14 });
      const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

      // ATR spike
      const atrArr = ATR.calculate({ high: highs, low: lows, close: buffer.map(c => c.close), period: 14 });
      const atr = atrArr.length >= 2 ? atrArr[atrArr.length - 1] : 0;
      const atrPrev = atrArr.length >= 2 ? atrArr[atrArr.length - 2] : atr;
      const atrSpike = atrPrev > 0 && atr > atrPrev * 1.2;

      // Bollinger Bands
      const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
      const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;

      // MACD
      const macdArr = MACD.calculate({
        values: closes,
        fastPeriod: 12,
        slowPeriod: 26,
        signalPeriod: 9,
        SimpleMAOscillator: false,
        SimpleMASignal: false,
      });
      const macd = macdArr.length >= 2 ? macdArr[macdArr.length - 1] : null;
      const macdPrev = macdArr.length >= 2 ? macdArr[macdArr.length - 2] : null;
      const macdHist = macd?.histogram || 0;
      const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;
      const macdHistDn = macd && macdPrev ? (macd.histogram || 0) < (macdPrev.histogram || 0) : false;

      // Volume ratio
      const recentVol = volumes.slice(-20);
      const avgVol = recentVol.slice(0, -1).reduce((s, v) => s + v, 0) / 19;
      const volRatio = avgVol > 0 ? recentVol[recentVol.length - 1] / avgVol : 1;

      // CVD (简化计算)
      let cvdCum = 0;
      for (let i = Math.max(0, buffer.length - 20); i < buffer.length; i++) {
        const c = buffer[i];
        cvdCum += c.close > c.open ? c.volume : c.close < c.open ? -c.volume : 0;
      }
      let cvdCum10 = 0;
      for (let i = Math.max(0, buffer.length - 10); i < buffer.length; i++) {
        const c = buffer[i];
        cvdCum10 += c.close > c.open ? c.volume : c.close < c.open ? -c.volume : 0;
      }
      const cvdChange = cvdCum10;
      const cvdStrong = cvdChange > avgVol * 0.5;
      const cvdWeak = cvdChange < -avgVol * 0.5;

      // Momentum
      const n = closes.length - 1;
      const price3 = n >= 3 ? closes[n - 3] : closes[n];
      const price5 = n >= 5 ? closes[n - 5] : closes[n];
      const price10 = n >= 10 ? closes[n - 10] : closes[n];
      const mom3 = ((closes[n] - price3) / price3) * 100;
      const mom5 = ((closes[n] - price5) / price5) * 100;
      const mom10 = ((closes[n] - price10) / price10) * 100;

      // Session
      const hour = new Date(kline.time * 1000).getUTCHours();
      const session: Session = hour >= 14 && hour < 21 ? 'us'
        : hour >= 8 && hour < 14 ? 'europe'
        : hour >= 0 && hour < 8 ? 'asia'
        : 'late';

      return {
        price: kline.close,
        rsi,
        mom3,
        mom5,
        mom10,
        atrSpike,
        volRatio,
        bbUpper: bb?.upper ?? null,
        bbLower: bb?.lower ?? null,
        cvdStrong,
        cvdWeak,
        macdHistUp,
        macdHistDn,
        macdHist,
        session,
        regime,
      };
    } catch (e) {
      log.error('Failed to build strategy context', e instanceof Error ? e : undefined);
      return null;
    }
  }

  /**
   * 获取当前可用策略数量统计
   */
  static getStats(): { total: number; byRegime: Record<string, number> } {
    const byRegime: Record<string, number> = {};
    for (const rule of this.RULES) {
      byRegime[rule.regime] = (byRegime[rule.regime] || 0) + 1;
    }
    return { total: this.RULES.length, byRegime };
  }
}

export const eliteStrategyService = EliteStrategyService;
