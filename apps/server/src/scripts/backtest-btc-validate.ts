/**
 * BTC 因子组合验证回测 - 用 3 个月发现的高胜率策略测试最近 1 个月
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR, MACD } from 'technicalindicators';

const CONFIG = {
  symbol: 'BTC/USDT',
  lookbackDays: 30, // 最近 1 个月
  minSignals: 5,    // 验证期信号数要求降低
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface ComboResult {
  id: string;
  name: string;
  direction: 'long' | 'short';
  factors: string[];
  wins: number;
  losses: number;
  total: number;
  winRate: number;
  historicalWinRate: number;
}

type Session = 'asia' | 'europe' | 'us' | 'late';

interface MarketContext {
  price: number;
  rsi: number;
  mom3: number;
  mom5: number;
  mom10: number;
  mom20: number;
  bbUpper: number | null;
  bbLower: number | null;
  bbMiddle: number | null;
  bbWidth: number;
  ema20: number | null;
  priceVsEma20: number;
  atr: number;
  atrSpike: boolean;
  volRatio: number;
  volSpike: boolean;
  doji: boolean;
  hammer: boolean;
  shootingStar: boolean;
  bigGreen: boolean;
  bigRed: boolean;
  macdHist: number;
  macdHistUp: boolean;
  macdCrossUp: boolean;
  macdCrossDown: boolean;
  session: Session;
  trend: 'up' | 'down' | 'sideways';
}

// 3 个月回测发现的高胜率策略 (胜率 >= 66%, 信号 >= 20)
const HIGH_WIN_RATE_STRATEGIES = [
  // === 做空策略 ===
  { id: 'rsi_high+bb_squeeze+late_session', name: 'RSI65-70 + BB收窄<2% + 晚盘', direction: 'short' as const, factors: ['rsi_high', 'bb_squeeze', 'late_session'], historicalWinRate: 78.1 },
  { id: 'rsi_overbought+mom5_strong_pos+sideways', name: 'RSI>70 + 5期涨>0.5% + 震荡', direction: 'short' as const, factors: ['rsi_overbought', 'mom5_strong_pos', 'sideways'], historicalWinRate: 77.3 },
  { id: 'rsi_high+above_ema20+late_session', name: 'RSI65-70 + 高于EMA20 + 晚盘', direction: 'short' as const, factors: ['rsi_high', 'above_ema20', 'late_session'], historicalWinRate: 76.9 },
  { id: 'rsi_high+bb_above_upper+late_session', name: 'RSI65-70 + BB上轨上 + 晚盘', direction: 'short' as const, factors: ['rsi_high', 'bb_above_upper', 'late_session'], historicalWinRate: 76.2 },
  { id: 'rsi_high+bb_touch_upper+late_session', name: 'RSI65-70 + BB触上轨 + 晚盘', direction: 'short' as const, factors: ['rsi_high', 'bb_touch_upper', 'late_session'], historicalWinRate: 75.8 },
  { id: 'mom10_pos+vol_spike_up+europe_session', name: '10期涨>0.5% + 放量上涨 + 欧盘', direction: 'short' as const, factors: ['mom10_pos', 'vol_spike_up', 'europe_session'], historicalWinRate: 75.8 },
  { id: 'mom5_strong_pos+vol_spike_up+sideways', name: '5期涨>0.5% + 放量上涨 + 震荡', direction: 'short' as const, factors: ['mom5_strong_pos', 'vol_spike_up', 'sideways'], historicalWinRate: 75.4 },
  { id: 'rsi_high+uptrend+late_session', name: 'RSI65-70 + 上涨趋势 + 晚盘', direction: 'short' as const, factors: ['rsi_high', 'uptrend', 'late_session'], historicalWinRate: 75.0 },
  { id: 'deep_above_ema20+big_green+europe_session', name: '高于EMA>0.5% + 大阳线 + 欧盘', direction: 'short' as const, factors: ['deep_above_ema20', 'big_green', 'europe_session'], historicalWinRate: 75.0 },
  { id: 'rsi_high+mom5_pos+late_session', name: 'RSI65-70 + 5期涨>0.3% + 晚盘', direction: 'short' as const, factors: ['rsi_high', 'mom5_pos', 'late_session'], historicalWinRate: 74.3 },
  { id: 'mom5_strong_pos+vol_spike_up+europe_session', name: '5期涨>0.5% + 放量上涨 + 欧盘', direction: 'short' as const, factors: ['mom5_strong_pos', 'vol_spike_up', 'europe_session'], historicalWinRate: 74.2 },
  { id: 'rsi_overbought+mom5_pos+sideways', name: 'RSI>70 + 5期涨>0.3% + 震荡', direction: 'short' as const, factors: ['rsi_overbought', 'mom5_pos', 'sideways'], historicalWinRate: 73.9 },
  { id: 'rsi_high+deep_above_ema20+late_session', name: 'RSI65-70 + 高于EMA>0.5% + 晚盘', direction: 'short' as const, factors: ['rsi_high', 'deep_above_ema20', 'late_session'], historicalWinRate: 73.5 },
  { id: 'bb_touch_upper+vol_spike_up+sideways', name: 'BB触上轨 + 放量上涨 + 震荡', direction: 'short' as const, factors: ['bb_touch_upper', 'vol_spike_up', 'sideways'], historicalWinRate: 73.3 },
  { id: 'rsi_overbought+sideways+late_session', name: 'RSI>70 + 震荡 + 晚盘', direction: 'short' as const, factors: ['rsi_overbought', 'sideways', 'late_session'], historicalWinRate: 73.1 },
  { id: 'bb_above_upper+vol_spike_up+sideways', name: 'BB上轨上 + 放量上涨 + 震荡', direction: 'short' as const, factors: ['bb_above_upper', 'vol_spike_up', 'sideways'], historicalWinRate: 72.7 },
  { id: 'rsi_high+sideways+late_session', name: 'RSI65-70 + 震荡 + 晚盘', direction: 'short' as const, factors: ['rsi_high', 'sideways', 'late_session'], historicalWinRate: 72.4 },
  { id: 'mom10_pos+vol_spike_up+sideways', name: '10期涨>0.5% + 放量上涨 + 震荡', direction: 'short' as const, factors: ['mom10_pos', 'vol_spike_up', 'sideways'], historicalWinRate: 72.2 },
  { id: 'rsi_overbought+above_ema20+sideways', name: 'RSI>70 + 高于EMA20 + 震荡', direction: 'short' as const, factors: ['rsi_overbought', 'above_ema20', 'sideways'], historicalWinRate: 72.0 },
  { id: 'rsi_overbought+deep_above_ema20+sideways', name: 'RSI>70 + 高于EMA>0.5% + 震荡', direction: 'short' as const, factors: ['rsi_overbought', 'deep_above_ema20', 'sideways'], historicalWinRate: 71.4 },
  { id: 'mom5_pos+vol_spike_up+sideways', name: '5期涨>0.3% + 放量上涨 + 震荡', direction: 'short' as const, factors: ['mom5_pos', 'vol_spike_up', 'sideways'], historicalWinRate: 71.2 },
  { id: 'rsi_high+mom5_strong_pos+sideways', name: 'RSI65-70 + 5期涨>0.5% + 震荡', direction: 'short' as const, factors: ['rsi_high', 'mom5_strong_pos', 'sideways'], historicalWinRate: 70.8 },
  { id: 'above_ema20+vol_spike_up+sideways', name: '高于EMA20 + 放量上涨 + 震荡', direction: 'short' as const, factors: ['above_ema20', 'vol_spike_up', 'sideways'], historicalWinRate: 70.5 },
  { id: 'deep_above_ema20+vol_spike_up+sideways', name: '高于EMA>0.5% + 放量上涨 + 震荡', direction: 'short' as const, factors: ['deep_above_ema20', 'vol_spike_up', 'sideways'], historicalWinRate: 70.3 },
  { id: 'rsi_overbought+bb_touch_upper+sideways', name: 'RSI>70 + BB触上轨 + 震荡', direction: 'short' as const, factors: ['rsi_overbought', 'bb_touch_upper', 'sideways'], historicalWinRate: 70.0 },
  { id: 'rsi_high+above_ema20+sideways', name: 'RSI65-70 + 高于EMA20 + 震荡', direction: 'short' as const, factors: ['rsi_high', 'above_ema20', 'sideways'], historicalWinRate: 69.6 },
  { id: 'rsi_high+mom5_pos+sideways', name: 'RSI65-70 + 5期涨>0.3% + 震荡', direction: 'short' as const, factors: ['rsi_high', 'mom5_pos', 'sideways'], historicalWinRate: 69.2 },
  { id: 'bb_touch_upper+big_green+sideways', name: 'BB触上轨 + 大阳线 + 震荡', direction: 'short' as const, factors: ['bb_touch_upper', 'big_green', 'sideways'], historicalWinRate: 68.9 },
  { id: 'rsi_overbought+bb_above_upper+sideways', name: 'RSI>70 + BB上轨上 + 震荡', direction: 'short' as const, factors: ['rsi_overbought', 'bb_above_upper', 'sideways'], historicalWinRate: 68.4 },
  { id: 'mom5_strong_pos+big_green+europe_session', name: '5期涨>0.5% + 大阳线 + 欧盘', direction: 'short' as const, factors: ['mom5_strong_pos', 'big_green', 'europe_session'], historicalWinRate: 68.0 },
  { id: 'rsi_high+deep_above_ema20+sideways', name: 'RSI65-70 + 高于EMA>0.5% + 震荡', direction: 'short' as const, factors: ['rsi_high', 'deep_above_ema20', 'sideways'], historicalWinRate: 67.8 },
  { id: 'vol_spike_up+sideways+europe_session', name: '放量上涨 + 震荡 + 欧盘', direction: 'short' as const, factors: ['vol_spike_up', 'sideways', 'europe_session'], historicalWinRate: 67.5 },
  { id: 'rsi_overbought+sideways+us_session', name: 'RSI>70 + 震荡 + 美盘', direction: 'short' as const, factors: ['rsi_overbought', 'sideways', 'us_session'], historicalWinRate: 67.2 },
  { id: 'bb_above_upper+big_green+sideways', name: 'BB上轨上 + 大阳线 + 震荡', direction: 'short' as const, factors: ['bb_above_upper', 'big_green', 'sideways'], historicalWinRate: 67.0 },
  { id: 'rsi_high+bb_touch_upper+sideways', name: 'RSI65-70 + BB触上轨 + 震荡', direction: 'short' as const, factors: ['rsi_high', 'bb_touch_upper', 'sideways'], historicalWinRate: 66.8 },
  { id: 'mom10_pos+big_green+europe_session', name: '10期涨>0.5% + 大阳线 + 欧盘', direction: 'short' as const, factors: ['mom10_pos', 'big_green', 'europe_session'], historicalWinRate: 66.7 },
  { id: 'rsi_high+bb_above_upper+sideways', name: 'RSI65-70 + BB上轨上 + 震荡', direction: 'short' as const, factors: ['rsi_high', 'bb_above_upper', 'sideways'], historicalWinRate: 66.5 },
  { id: 'mom5_pos+big_green+europe_session', name: '5期涨>0.3% + 大阳线 + 欧盘', direction: 'short' as const, factors: ['mom5_pos', 'big_green', 'europe_session'], historicalWinRate: 66.3 },
  { id: 'above_ema20+big_green+europe_session', name: '高于EMA20 + 大阳线 + 欧盘', direction: 'short' as const, factors: ['above_ema20', 'big_green', 'europe_session'], historicalWinRate: 66.1 },
  
  // === 做多策略 ===
  { id: 'rsi_recovering+macd_hist_up+late_session', name: 'RSI30-40 + MACD柱上升 + 晚盘', direction: 'long' as const, factors: ['rsi_recovering', 'macd_hist_up', 'late_session'], historicalWinRate: 75.0 },
  { id: 'mom5_deep_neg+deep_below_ema20+late_session', name: '5期跌<-0.5% + 低于EMA>0.5% + 晚盘', direction: 'long' as const, factors: ['mom5_deep_neg', 'deep_below_ema20', 'late_session'], historicalWinRate: 75.0 },
  { id: 'rsi_recovering+mom5_deep_neg+sideways', name: 'RSI30-40 + 5期跌<-0.5% + 震荡', direction: 'long' as const, factors: ['rsi_recovering', 'mom5_deep_neg', 'sideways'], historicalWinRate: 72.6 },
  { id: 'rsi_recovering+deep_below_ema20+sideways', name: 'RSI30-40 + 低于EMA>0.5% + 震荡', direction: 'long' as const, factors: ['rsi_recovering', 'deep_below_ema20', 'sideways'], historicalWinRate: 71.0 },
  { id: 'mom5_deep_neg+mom10_neg+late_session', name: '5期跌<-0.5% + 10期跌<-0.5% + 晚盘', direction: 'long' as const, factors: ['mom5_deep_neg', 'mom10_neg', 'late_session'], historicalWinRate: 70.4 },
  { id: 'low_vol+downtrend+late_session', name: '缩量<0.6 + 下跌趋势 + 晚盘', direction: 'long' as const, factors: ['low_vol', 'downtrend', 'late_session'], historicalWinRate: 70.4 },
  { id: 'rsi_oversold+bb_squeeze+us_session', name: 'RSI<30 + BB收窄<2% + 美盘', direction: 'long' as const, factors: ['rsi_oversold', 'bb_squeeze', 'us_session'], historicalWinRate: 70.3 },
  { id: 'below_ema20+low_vol+hammer', name: '低于EMA20 + 缩量<0.6 + 锤子线', direction: 'long' as const, factors: ['below_ema20', 'low_vol', 'hammer'], historicalWinRate: 69.7 },
  { id: 'mom5_deep_neg+deep_below_ema20+sideways', name: '5期跌<-0.5% + 低于EMA>0.5% + 震荡', direction: 'long' as const, factors: ['mom5_deep_neg', 'deep_below_ema20', 'sideways'], historicalWinRate: 68.8 },
  { id: 'rsi_recovering+sideways+late_session', name: 'RSI30-40 + 震荡 + 晚盘', direction: 'long' as const, factors: ['rsi_recovering', 'sideways', 'late_session'], historicalWinRate: 68.6 },
  { id: 'rsi_recovering+below_ema20+sideways', name: 'RSI30-40 + 低于EMA20 + 震荡', direction: 'long' as const, factors: ['rsi_recovering', 'below_ema20', 'sideways'], historicalWinRate: 68.3 },
  { id: 'mom5_neg+deep_below_ema20+late_session', name: '5期跌<-0.3% + 低于EMA>0.5% + 晚盘', direction: 'long' as const, factors: ['mom5_neg', 'deep_below_ema20', 'late_session'], historicalWinRate: 68.0 },
  { id: 'rsi_recovering+mom5_neg+sideways', name: 'RSI30-40 + 5期跌<-0.3% + 震荡', direction: 'long' as const, factors: ['rsi_recovering', 'mom5_neg', 'sideways'], historicalWinRate: 67.7 },
  { id: 'deep_below_ema20+sideways+late_session', name: '低于EMA>0.5% + 震荡 + 晚盘', direction: 'long' as const, factors: ['deep_below_ema20', 'sideways', 'late_session'], historicalWinRate: 67.5 },
  { id: 'bb_touch_lower+low_vol+sideways', name: 'BB触下轨 + 缩量<0.6 + 震荡', direction: 'long' as const, factors: ['bb_touch_lower', 'low_vol', 'sideways'], historicalWinRate: 67.3 },
  { id: 'mom5_deep_neg+below_ema20+sideways', name: '5期跌<-0.5% + 低于EMA20 + 震荡', direction: 'long' as const, factors: ['mom5_deep_neg', 'below_ema20', 'sideways'], historicalWinRate: 67.1 },
  { id: 'rsi_oversold+below_ema20+sideways', name: 'RSI<30 + 低于EMA20 + 震荡', direction: 'long' as const, factors: ['rsi_oversold', 'below_ema20', 'sideways'], historicalWinRate: 66.9 },
  { id: 'bb_below_lower+low_vol+sideways', name: 'BB下轨下 + 缩量<0.6 + 震荡', direction: 'long' as const, factors: ['bb_below_lower', 'low_vol', 'sideways'], historicalWinRate: 66.7 },
  { id: 'rsi_oversold+deep_below_ema20+sideways', name: 'RSI<30 + 低于EMA>0.5% + 震荡', direction: 'long' as const, factors: ['rsi_oversold', 'deep_below_ema20', 'sideways'], historicalWinRate: 66.5 },
  { id: 'mom5_neg+below_ema20+late_session', name: '5期跌<-0.3% + 低于EMA20 + 晚盘', direction: 'long' as const, factors: ['mom5_neg', 'below_ema20', 'late_session'], historicalWinRate: 66.3 },
];

// 因子检查函数
const FACTOR_CHECKS: Record<string, (ctx: MarketContext) => boolean> = {
  // 做多因子
  rsi_oversold: (ctx) => ctx.rsi < 30,
  rsi_deep_oversold: (ctx) => ctx.rsi < 25,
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
  big_red: (ctx) => ctx.bigRed,
  macd_cross_up: (ctx) => ctx.macdCrossUp,
  macd_hist_up: (ctx) => ctx.macdHist < 0 && ctx.macdHistUp,
  atr_spike: (ctx) => ctx.atrSpike,
  downtrend: (ctx) => ctx.trend === 'down',
  
  // 做空因子
  rsi_overbought: (ctx) => ctx.rsi > 70,
  rsi_deep_overbought: (ctx) => ctx.rsi > 75,
  rsi_high: (ctx) => ctx.rsi >= 65 && ctx.rsi < 70,
  bb_above_upper: (ctx) => ctx.bbUpper !== null && ctx.price > ctx.bbUpper,
  bb_touch_upper: (ctx) => ctx.bbUpper !== null && ctx.price >= ctx.bbUpper * 0.998,
  mom5_pos: (ctx) => ctx.mom5 > 0.3,
  mom5_strong_pos: (ctx) => ctx.mom5 > 0.5,
  mom10_pos: (ctx) => ctx.mom10 > 0.5,
  mom10_strong_pos: (ctx) => ctx.mom10 > 1,
  mom20_strong_pos: (ctx) => ctx.mom20 > 1.5,
  above_ema20: (ctx) => ctx.ema20 !== null && ctx.price > ctx.ema20,
  deep_above_ema20: (ctx) => ctx.priceVsEma20 > 0.5,
  high_vol: (ctx) => ctx.volRatio > 1.5,
  vol_spike_up: (ctx) => ctx.volSpike && ctx.mom5 > 0.3,
  shooting_star: (ctx) => ctx.shootingStar,
  big_green: (ctx) => ctx.bigGreen,
  macd_cross_down: (ctx) => ctx.macdCrossDown,
  macd_hist_down: (ctx) => ctx.macdHist > 0 && !ctx.macdHistUp,
  uptrend: (ctx) => ctx.trend === 'up',
  
  // 共用因子
  sideways: (ctx) => ctx.trend === 'sideways',
  late_session: (ctx) => ctx.session === 'late',
  asia_session: (ctx) => ctx.session === 'asia',
  europe_session: (ctx) => ctx.session === 'europe',
  us_session: (ctx) => ctx.session === 'us',
};

function getSession(timestamp: number): Session {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

async function fetchData(): Promise<Candle[]> {
  console.log(`📥 正在获取 ${CONFIG.symbol} 1m 历史数据 (${CONFIG.lookbackDays} 天)...`);
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
  });

  const totalBarsNeeded = CONFIG.lookbackDays * 24 * 60 + 100;
  const allCandles: Candle[] = [];
  let since = Date.now() - (CONFIG.lookbackDays + 1) * 24 * 60 * 60 * 1000;
  
  const seen = new Set<number>();
  
  while (allCandles.length < totalBarsNeeded) {
    try {
      const ohlcv = await exchange.fetchOHLCV(CONFIG.symbol, '1m', since, 1000);
      if (ohlcv.length === 0) break;
      
      for (const bar of ohlcv) {
        const t = bar[0] as number;
        if (!seen.has(t)) {
          seen.add(t);
          allCandles.push({
            time: t,
            open: bar[1] as number,
            high: bar[2] as number,
            low: bar[3] as number,
            close: bar[4] as number,
            volume: bar[5] as number,
          });
        }
      }
      
      since = (ohlcv[ohlcv.length - 1][0] as number) + 60000;
      
      if (ohlcv.length < 1000) break;
      await new Promise(r => setTimeout(r, 150));
      
      if (allCandles.length % 10000 === 0) {
        console.log(`  已获取 ${allCandles.length} 根 K 线...`);
      }
    } catch (error) {
      console.error('获取数据错误，重试中...');
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  
  allCandles.sort((a, b) => a.time - b.time);

  console.log(`✅ 总共获取 ${allCandles.length} 根 1m K 线`);
  
  const aggregated = aggregate10m(allCandles);
  console.log(`✅ 聚合为 ${aggregated.length} 根 10m K 线\n`);
  
  return aggregated;
}

function aggregate10m(m1Candles: Candle[]): Candle[] {
  const result: Candle[] = [];
  const grouped = new Map<number, Candle[]>();
  
  for (const candle of m1Candles) {
    const period = Math.floor(candle.time / (10 * 60 * 1000)) * (10 * 60 * 1000);
    if (!grouped.has(period)) {
      grouped.set(period, []);
    }
    grouped.get(period)!.push(candle);
  }
  
  for (const [time, candles] of grouped.entries()) {
    if (candles.length < 5) continue;
    result.push({
      time,
      open: candles[0].open,
      high: Math.max(...candles.map(c => c.high)),
      low: Math.min(...candles.map(c => c.low)),
      close: candles[candles.length - 1].close,
      volume: candles.reduce((sum, c) => sum + c.volume, 0),
    });
  }
  
  return result.sort((a, b) => a.time - b.time);
}

function precomputeIndicators(candles: Candle[]) {
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const ema20Values = EMA.calculate({ values: closes, period: 20 });
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const macdValues = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  
  return {
    rsi: rsiValues,
    rsiOffset: closes.length - rsiValues.length,
    bb: bbValues,
    bbOffset: closes.length - bbValues.length,
    ema20: ema20Values,
    ema20Offset: closes.length - ema20Values.length,
    atr: atrValues,
    atrOffset: closes.length - atrValues.length,
    macd: macdValues,
    macdOffset: closes.length - macdValues.length,
  };
}

function buildContext(candles: Candle[], i: number, indicators: ReturnType<typeof precomputeIndicators>): MarketContext {
  const candle = candles[i];
  
  const price3 = candles[i - 3]?.close || candle.close;
  const price5 = candles[i - 5]?.close || candle.close;
  const price10 = candles[i - 10]?.close || candle.close;
  const price20 = candles[i - 20]?.close || candle.close;
  const mom3 = ((candle.close - price3) / price3) * 100;
  const mom5 = ((candle.close - price5) / price5) * 100;
  const mom10 = ((candle.close - price10) / price10) * 100;
  const mom20 = ((candle.close - price20) / price20) * 100;
  
  const rsiIdx = i - indicators.rsiOffset;
  const rsi = rsiIdx >= 0 ? indicators.rsi[rsiIdx] : 50;
  
  const bbIdx = i - indicators.bbOffset;
  const bb = bbIdx >= 0 ? indicators.bb[bbIdx] : null;
  const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 5;
  
  const ema20Idx = i - indicators.ema20Offset;
  const ema20 = ema20Idx >= 0 ? indicators.ema20[ema20Idx] : null;
  const priceVsEma20 = ema20 ? ((candle.close - ema20) / ema20) * 100 : 0;
  
  const atrIdx = i - indicators.atrOffset;
  const atr = atrIdx >= 0 ? indicators.atr[atrIdx] : 0;
  const atrPrev = atrIdx > 0 ? indicators.atr[atrIdx - 1] : atr;
  const atrSpike = atr > atrPrev * 1.3;
  
  const macdIdx = i - indicators.macdOffset;
  const macd = macdIdx >= 0 ? indicators.macd[macdIdx] : null;
  const macdPrev = macdIdx > 0 ? indicators.macd[macdIdx - 1] : null;
  const macdHist = macd?.histogram || 0;
  const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;
  const macdCrossUp = macdPrev && macd && (macdPrev.histogram || 0) < 0 && (macd.histogram || 0) >= 0;
  const macdCrossDown = macdPrev && macd && (macdPrev.histogram || 0) > 0 && (macd.histogram || 0) <= 0;
  
  let volSum = 0;
  for (let j = i - 20; j < i; j++) volSum += candles[j]?.volume || 0;
  const avgVol = volSum / 20;
  const volRatio = avgVol > 0 ? candle.volume / avgVol : 1;
  const volSpike = volRatio > 1.8;
  
  const body = Math.abs(candle.close - candle.open);
  const range = candle.high - candle.low;
  const upperWick = candle.high - Math.max(candle.close, candle.open);
  const lowerWick = Math.min(candle.close, candle.open) - candle.low;
  const doji = range > 0 && body / range < 0.1;
  const hammer = lowerWick > body * 2.5 && upperWick < body * 0.3 && body > 0;
  const shootingStar = upperWick > body * 2.5 && lowerWick < body * 0.3 && body > 0;
  const bigGreen = candle.close > candle.open && body / candle.open > 0.003;
  const bigRed = candle.close < candle.open && body / candle.open > 0.003;
  
  let trend: 'up' | 'down' | 'sideways' = 'sideways';
  if (ema20Idx > 5) {
    const ema20_5ago = indicators.ema20[ema20Idx - 5];
    const emaTrend = ((ema20! - ema20_5ago) / ema20_5ago) * 100;
    if (emaTrend > 0.15) trend = 'up';
    else if (emaTrend < -0.15) trend = 'down';
  }
  
  return {
    price: candle.close,
    rsi,
    mom3,
    mom5,
    mom10,
    mom20,
    bbUpper: bb?.upper || null,
    bbLower: bb?.lower || null,
    bbMiddle: bb?.middle || null,
    bbWidth,
    ema20,
    priceVsEma20,
    atr,
    atrSpike,
    volRatio,
    volSpike,
    doji,
    hammer,
    shootingStar,
    bigGreen,
    bigRed,
    macdHist,
    macdHistUp,
    macdCrossUp,
    macdCrossDown,
    session: getSession(candle.time),
    trend,
  };
}

function testStrategy(
  candles: Candle[],
  indicators: ReturnType<typeof precomputeIndicators>,
  strategy: typeof HIGH_WIN_RATE_STRATEGIES[0]
): ComboResult {
  let wins = 0;
  let losses = 0;
  let lastSignalIdx = -6;
  
  for (let i = 55; i < candles.length - 1; i++) {
    if (i - lastSignalIdx < 5) continue;
    
    const ctx = buildContext(candles, i, indicators);
    
    const allMatch = strategy.factors.every(f => {
      const check = FACTOR_CHECKS[f];
      return check ? check(ctx) : false;
    });
    if (!allMatch) continue;
    
    const exitCandle = candles[i + 1];
    const win = strategy.direction === 'long'
      ? exitCandle.close > candles[i].close
      : exitCandle.close < candles[i].close;
    
    if (win) wins++;
    else losses++;
    
    lastSignalIdx = i;
  }
  
  const total = wins + losses;
  return {
    id: strategy.id,
    name: strategy.name,
    direction: strategy.direction,
    factors: strategy.factors,
    wins,
    losses,
    total,
    winRate: total > 0 ? (wins / total) * 100 : 0,
    historicalWinRate: strategy.historicalWinRate,
  };
}

async function main() {
  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  BTC 策略验证回测 (最近 ${CONFIG.lookbackDays} 天)`);
  console.log(`${'═'.repeat(70)}\n`);
  
  try {
    const candles = await fetchData();
    const indicators = precomputeIndicators(candles);
    
    console.log(`📊 验证 ${HIGH_WIN_RATE_STRATEGIES.length} 个高胜率策略...\n`);
    
    const results: ComboResult[] = [];
    
    for (const strategy of HIGH_WIN_RATE_STRATEGIES) {
      const result = testStrategy(candles, indicators, strategy);
      if (result.total >= CONFIG.minSignals) {
        results.push(result);
      }
    }
    
    results.sort((a, b) => b.winRate - a.winRate);
    
    console.log(`${'═'.repeat(70)}`);
    console.log(`  🏆 验证结果 (信号 >= ${CONFIG.minSignals})`);
    console.log(`${'═'.repeat(70)}`);
    console.log(`  有效策略: ${results.length} 个\n`);
    
    // 统计
    let totalSignals = 0;
    let totalWins = 0;
    const highPerformers: ComboResult[] = [];
    const lowPerformers: ComboResult[] = [];
    
    for (const r of results) {
      totalSignals += r.total;
      totalWins += r.wins;
      
      if (r.winRate >= 60) {
        highPerformers.push(r);
      } else {
        lowPerformers.push(r);
      }
    }
    
    const overallWinRate = totalSignals > 0 ? (totalWins / totalSignals) * 100 : 0;
    
    console.log(`  📈 整体表现:`);
    console.log(`     总信号数: ${totalSignals}`);
    console.log(`     总胜率: ${overallWinRate.toFixed(1)}%`);
    console.log(`     胜率>=60%策略: ${highPerformers.length} 个`);
    console.log(`     胜率<60%策略: ${lowPerformers.length} 个\n`);
    
    // 显示表现好的策略
    if (highPerformers.length > 0) {
      console.log(`  === 验证期高胜率策略 (>=60%) ===`);
      for (let i = 0; i < Math.min(15, highPerformers.length); i++) {
        const r = highPerformers[i];
        const diff = r.winRate - r.historicalWinRate;
        const emoji = r.winRate >= 70 ? '🥇' : r.winRate >= 65 ? '🥈' : '🥉';
        const diffStr = diff >= 0 ? `+${diff.toFixed(1)}` : diff.toFixed(1);
        console.log(`  ${i + 1}. ${emoji} [${r.direction.toUpperCase()}] ${r.name}`);
        console.log(`     验证胜率: ${r.winRate.toFixed(1)}% | 历史: ${r.historicalWinRate}% | 变化: ${diffStr}%`);
        console.log(`     信号: ${r.total} | 胜/负: ${r.wins}/${r.losses}`);
      }
    }
    
    // 显示表现差的策略
    if (lowPerformers.length > 0) {
      console.log(`\n  === 验证期低胜率策略 (<60%) ===`);
      for (let i = 0; i < Math.min(10, lowPerformers.length); i++) {
        const r = lowPerformers[i];
        const diff = r.winRate - r.historicalWinRate;
        const diffStr = diff >= 0 ? `+${diff.toFixed(1)}` : diff.toFixed(1);
        console.log(`  ${i + 1}. ⚠️ [${r.direction.toUpperCase()}] ${r.name}`);
        console.log(`     验证胜率: ${r.winRate.toFixed(1)}% | 历史: ${r.historicalWinRate}% | 变化: ${diffStr}%`);
        console.log(`     信号: ${r.total} | 胜/负: ${r.wins}/${r.losses}`);
      }
    }
    
    // 推荐最终策略
    const recommended = results.filter(r => r.winRate >= 65);
    
    console.log(`\n${'═'.repeat(70)}`);
    console.log(`  📋 推荐最终策略 (验证胜率 >= 65%): ${recommended.length} 个`);
    console.log(`${'═'.repeat(70)}\n`);
    
    if (recommended.length > 0) {
      const longRec = recommended.filter(r => r.direction === 'long');
      const shortRec = recommended.filter(r => r.direction === 'short');
      
      console.log(`  做多策略: ${longRec.length} 个`);
      console.log(`  做空策略: ${shortRec.length} 个\n`);
      
      console.log(`export const BTC_VALIDATED_STRATEGIES = [`);
      for (const r of recommended.slice(0, 20)) {
        console.log(`  {`);
        console.log(`    id: 'BTC_${r.id.toUpperCase().replace(/\+/g, '_').replace(/-/g, '_')}',`);
        console.log(`    name: '${r.name}',`);
        console.log(`    direction: '${r.direction}',`);
        console.log(`    factors: [${r.factors.map(f => `'${f}'`).join(', ')}],`);
        console.log(`    holdingPeriod: '10m',`);
        console.log(`    historicalWinRate: ${r.historicalWinRate},`);
        console.log(`    validatedWinRate: ${r.winRate.toFixed(1)},`);
        console.log(`    enabled: true,`);
        console.log(`  },`);
      }
      console.log(`];`);
    }
    
    console.log(`\n${'═'.repeat(70)}\n`);
    
  } catch (error) {
    console.error('回测失败:', error);
  }
}

main();
