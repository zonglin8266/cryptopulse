/**
 * BTC 美盘时段多因子网格回测
 * 
 * 目标: 找出美盘时段 (14:00-21:00 UTC) 高胜率的因子组合
 * 时间范围: 3个月
 * 持仓周期: 10m
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR, MACD } from 'technicalindicators';

const SYMBOL = 'BTC/USDT:USDT';
const HOLDING_PERIOD = 10; // 10分钟

// 行情类型
type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';
type Session = 'asia' | 'europe' | 'us' | 'late';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface MarketContext {
  price: number;
  rsi: number;
  mom5: number;
  mom10: number;
  mom20: number;
  bbUpper: number | null;
  bbLower: number | null;
  bbWidth: number;
  ema20: number | null;
  priceVsEma20: number;
  volRatio: number;
  volSpike: boolean;
  doji: boolean;
  hammer: boolean;
  macdHist: number;
  macdHistUp: boolean;
  session: Session;
  regime: MarketRegime;
  trend: 'up' | 'down' | 'sideways';
}

// 因子定义
const FACTORS = {
  // 做多因子
  rsi_oversold: (ctx: MarketContext) => ctx.rsi < 30,
  rsi_recovering: (ctx: MarketContext) => ctx.rsi >= 30 && ctx.rsi < 40,
  rsi_low: (ctx: MarketContext) => ctx.rsi >= 35 && ctx.rsi < 45,
  bb_below_lower: (ctx: MarketContext) => ctx.bbLower !== null && ctx.price < ctx.bbLower,
  bb_touch_lower: (ctx: MarketContext) => ctx.bbLower !== null && ctx.price <= ctx.bbLower * 1.002,
  bb_squeeze: (ctx: MarketContext) => ctx.bbWidth < 2,
  mom5_neg: (ctx: MarketContext) => ctx.mom5 < -0.3,
  mom5_deep_neg: (ctx: MarketContext) => ctx.mom5 < -0.5,
  mom10_neg: (ctx: MarketContext) => ctx.mom10 < -0.5,
  below_ema20: (ctx: MarketContext) => ctx.ema20 !== null && ctx.price < ctx.ema20,
  deep_below_ema20: (ctx: MarketContext) => ctx.priceVsEma20 < -0.5,
  low_vol: (ctx: MarketContext) => ctx.volRatio < 0.6,
  vol_spike_down: (ctx: MarketContext) => ctx.volSpike && ctx.mom5 < -0.3,
  doji: (ctx: MarketContext) => ctx.doji,
  hammer: (ctx: MarketContext) => ctx.hammer,
  macd_hist_up: (ctx: MarketContext) => ctx.macdHist < 0 && ctx.macdHistUp,
  downtrend: (ctx: MarketContext) => ctx.trend === 'down',
  
  // 做空因子
  rsi_overbought: (ctx: MarketContext) => ctx.rsi > 70,
  rsi_high: (ctx: MarketContext) => ctx.rsi >= 60 && ctx.rsi < 70,
  bb_above_upper: (ctx: MarketContext) => ctx.bbUpper !== null && ctx.price > ctx.bbUpper,
  bb_touch_upper: (ctx: MarketContext) => ctx.bbUpper !== null && ctx.price >= ctx.bbUpper * 0.998,
  mom5_pos: (ctx: MarketContext) => ctx.mom5 > 0.3,
  mom5_strong_pos: (ctx: MarketContext) => ctx.mom5 > 0.5,
  mom10_pos: (ctx: MarketContext) => ctx.mom10 > 0.5,
  above_ema20: (ctx: MarketContext) => ctx.ema20 !== null && ctx.price > ctx.ema20,
  deep_above_ema20: (ctx: MarketContext) => ctx.priceVsEma20 > 0.5,
  vol_spike_up: (ctx: MarketContext) => ctx.volSpike && ctx.mom5 > 0.3,
  uptrend: (ctx: MarketContext) => ctx.trend === 'up',
  macd_hist_down: (ctx: MarketContext) => ctx.macdHist > 0 && !ctx.macdHistUp,
  
  // 行情因子
  bullish_regime: (ctx: MarketContext) => ctx.regime === 'BULLISH',
  bearish_regime: (ctx: MarketContext) => ctx.regime === 'BEARISH',
  sideways_regime: (ctx: MarketContext) => ctx.regime === 'SIDEWAYS',
  volatile_regime: (ctx: MarketContext) => ctx.regime === 'VOLATILE',
  
  // 时段因子
  us_session: (ctx: MarketContext) => ctx.session === 'us',
};

// 做多因子组合
const LONG_FACTOR_COMBOS = [
  ['rsi_oversold', 'us_session'],
  ['rsi_recovering', 'us_session'],
  ['rsi_low', 'us_session'],
  ['bb_touch_lower', 'us_session'],
  ['bb_below_lower', 'us_session'],
  ['mom5_neg', 'us_session'],
  ['mom5_deep_neg', 'us_session'],
  ['below_ema20', 'us_session'],
  ['deep_below_ema20', 'us_session'],
  ['doji', 'mom5_neg', 'us_session'],
  ['hammer', 'us_session'],
  ['downtrend', 'us_session'],
  ['macd_hist_up', 'us_session'],
  ['low_vol', 'mom5_neg', 'us_session'],
  ['vol_spike_down', 'us_session'],
  
  // 行情组合
  ['rsi_recovering', 'bearish_regime', 'us_session'],
  ['bb_touch_lower', 'bearish_regime', 'us_session'],
  ['bb_touch_lower', 'sideways_regime', 'us_session'],
  ['mom5_deep_neg', 'bearish_regime', 'us_session'],
  ['mom5_deep_neg', 'sideways_regime', 'us_session'],
  ['deep_below_ema20', 'bearish_regime', 'us_session'],
  ['downtrend', 'bearish_regime', 'us_session'],
  ['downtrend', 'volatile_regime', 'us_session'],
  ['doji', 'downtrend', 'us_session'],
  ['hammer', 'bearish_regime', 'us_session'],
  ['hammer', 'downtrend', 'us_session'],
  
  // 多因子组合
  ['bb_touch_lower', 'rsi_recovering', 'us_session'],
  ['bb_touch_lower', 'mom5_neg', 'us_session'],
  ['bb_touch_lower', 'downtrend', 'us_session'],
  ['deep_below_ema20', 'mom5_deep_neg', 'us_session'],
  ['rsi_recovering', 'downtrend', 'us_session'],
  ['bb_squeeze', 'bb_touch_lower', 'us_session'],
  ['macd_hist_up', 'rsi_recovering', 'us_session'],
  ['macd_hist_up', 'bb_touch_lower', 'us_session'],
  
  // 新增: 更多组合
  ['hammer', 'rsi_recovering', 'us_session'],
  ['hammer', 'bb_touch_lower', 'us_session'],
  ['hammer', 'mom5_neg', 'us_session'],
  ['doji', 'bb_touch_lower', 'us_session'],
  ['doji', 'rsi_recovering', 'us_session'],
  ['macd_hist_up', 'downtrend', 'us_session'],
  ['macd_hist_up', 'mom5_neg', 'us_session'],
  ['vol_spike_down', 'downtrend', 'us_session'],
  ['vol_spike_down', 'bb_touch_lower', 'us_session'],
  ['low_vol', 'bb_touch_lower', 'us_session'],
  ['low_vol', 'downtrend', 'us_session'],
  ['bb_below_lower', 'mom5_deep_neg', 'us_session'],
  ['bb_below_lower', 'downtrend', 'us_session'],
  ['bb_below_lower', 'rsi_recovering', 'us_session'],
  
  // 3因子组合
  ['bb_touch_lower', 'rsi_recovering', 'downtrend', 'us_session'],
  ['bb_touch_lower', 'mom5_neg', 'downtrend', 'us_session'],
  ['hammer', 'downtrend', 'bearish_regime', 'us_session'],
  ['macd_hist_up', 'bb_touch_lower', 'downtrend', 'us_session'],
  ['doji', 'mom5_neg', 'downtrend', 'us_session'],
];

// 做空因子组合
const SHORT_FACTOR_COMBOS = [
  ['rsi_overbought', 'us_session'],
  ['rsi_high', 'us_session'],
  ['bb_touch_upper', 'us_session'],
  ['bb_above_upper', 'us_session'],
  ['mom5_pos', 'us_session'],
  ['mom5_strong_pos', 'us_session'],
  ['above_ema20', 'us_session'],
  ['deep_above_ema20', 'us_session'],
  ['doji', 'mom5_pos', 'us_session'],
  ['uptrend', 'us_session'],
  ['macd_hist_down', 'us_session'],
  ['vol_spike_up', 'us_session'],
  
  // 行情组合
  ['rsi_high', 'bullish_regime', 'us_session'],
  ['bb_touch_upper', 'bullish_regime', 'us_session'],
  ['bb_touch_upper', 'sideways_regime', 'us_session'],
  ['bb_touch_upper', 'volatile_regime', 'us_session'],
  ['mom5_strong_pos', 'bullish_regime', 'us_session'],
  ['mom5_strong_pos', 'sideways_regime', 'us_session'],
  ['deep_above_ema20', 'bullish_regime', 'us_session'],
  ['uptrend', 'bullish_regime', 'us_session'],
  ['uptrend', 'volatile_regime', 'us_session'],
  ['doji', 'uptrend', 'us_session'],
  ['doji', 'mom5_strong_pos', 'us_session'],
  
  // 多因子组合
  ['bb_touch_upper', 'rsi_high', 'us_session'],
  ['bb_touch_upper', 'mom5_pos', 'us_session'],
  ['bb_touch_upper', 'uptrend', 'us_session'],
  ['deep_above_ema20', 'mom5_strong_pos', 'us_session'],
  ['rsi_high', 'uptrend', 'us_session'],
  ['bb_squeeze', 'bb_touch_upper', 'us_session'],
  ['macd_hist_down', 'rsi_high', 'us_session'],
  ['macd_hist_down', 'bb_touch_upper', 'us_session'],
  
  // 新增: 更多组合
  ['vol_spike_up', 'uptrend', 'us_session'],
  ['vol_spike_up', 'bb_touch_upper', 'us_session'],
  ['vol_spike_up', 'rsi_high', 'us_session'],
  ['vol_spike_up', 'mom5_pos', 'us_session'],
  ['bb_above_upper', 'uptrend', 'us_session'],
  ['bb_above_upper', 'mom5_pos', 'us_session'],
  ['bb_above_upper', 'rsi_high', 'us_session'],
  ['rsi_overbought', 'uptrend', 'us_session'],
  ['rsi_overbought', 'mom5_pos', 'us_session'],
  ['macd_hist_down', 'uptrend', 'us_session'],
  ['macd_hist_down', 'mom5_pos', 'us_session'],
  ['doji', 'bb_touch_upper', 'us_session'],
  ['doji', 'bb_above_upper', 'us_session'],
  ['doji', 'rsi_high', 'us_session'],
  
  // 3因子组合
  ['vol_spike_up', 'uptrend', 'bullish_regime', 'us_session'],
  ['bb_above_upper', 'uptrend', 'bullish_regime', 'us_session'],
  ['macd_hist_down', 'rsi_high', 'uptrend', 'us_session'],
  ['bb_touch_upper', 'rsi_high', 'uptrend', 'us_session'],
  ['doji', 'mom5_strong_pos', 'uptrend', 'us_session'],
];

// 获取交易时段
function getSession(timestamp: number): Session {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

// 检测行情
function detectRegime(
  closes: number[],
  highs: number[],
  lows: number[]
): MarketRegime {
  if (closes.length < 50) return 'SIDEWAYS';
  
  const n = closes.length;
  const recent = closes.slice(-20);
  const price = recent[recent.length - 1];
  
  // EMA 趋势
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const ema50 = EMA.calculate({ values: closes, period: 50 });
  
  if (ema20.length < 5 || ema50.length < 5) return 'SIDEWAYS';
  
  const ema20Current = ema20[ema20.length - 1];
  const ema50Current = ema50[ema50.length - 1];
  const ema20_5ago = ema20[ema20.length - 6];
  
  // 波动率
  const atr = ATR.calculate({ high: highs.slice(-20), low: lows.slice(-20), close: closes.slice(-20), period: 14 });
  const avgAtr = atr.length > 0 ? atr.reduce((a, b) => a + b, 0) / atr.length : 0;
  const volatility = avgAtr / price * 100;
  
  // 判断
  if (volatility > 1.5) return 'VOLATILE';
  
  const trend = ((ema20Current - ema20_5ago) / ema20_5ago) * 100;
  
  if (ema20Current > ema50Current && trend > 0.15) return 'BULLISH';
  if (ema20Current < ema50Current && trend < -0.15) return 'BEARISH';
  
  return 'SIDEWAYS';
}

// 构建市场上下文
function buildContext(
  buffer: Candle[],
  closes: number[],
  currentKline: Candle,
  regime: MarketRegime
): MarketContext | null {
  try {
    const highs = buffer.map(c => c.high);
    const lows = buffer.map(c => c.low);
    const volumes = buffer.map(c => c.volume);
    const price = currentKline.close;

    const rsiArr = RSI.calculate({ values: closes, period: 14 });
    const rsi = rsiArr.length ? rsiArr[rsiArr.length - 1] : 50;

    const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
    const bb = bbArr.length ? bbArr[bbArr.length - 1] : null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

    const emaArr = EMA.calculate({ values: closes, period: 20 });
    const ema20 = emaArr.length ? emaArr[emaArr.length - 1] : null;
    const priceVsEma20 = ema20 ? ((price - ema20) / ema20) * 100 : 0;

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
    const price5 = n >= 5 ? closes[n - 5] : closes[n];
    const price10 = n >= 10 ? closes[n - 10] : closes[n];
    const price20 = n >= 20 ? closes[n - 20] : closes[n];
    
    const mom5 = ((price - price5) / price5) * 100;
    const mom10 = ((price - price10) / price10) * 100;
    const mom20 = ((price - price20) / price20) * 100;

    const session = getSession(currentKline.time);

    // 趋势判断
    let trend: 'up' | 'down' | 'sideways' = 'sideways';
    if (emaArr.length > 5) {
      const ema5ago = emaArr[emaArr.length - 6];
      const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
      if (emaTrend > 0.15) trend = 'up';
      else if (emaTrend < -0.15) trend = 'down';
    }

    return {
      price,
      rsi,
      mom5, mom10, mom20,
      bbUpper: bb?.upper ?? null,
      bbLower: bb?.lower ?? null,
      bbWidth,
      ema20,
      priceVsEma20,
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
  } catch {
    return null;
  }
}

// 检查因子组合
function checkFactors(ctx: MarketContext, factors: string[]): boolean {
  return factors.every(f => {
    const fn = FACTORS[f as keyof typeof FACTORS];
    return fn ? fn(ctx) : false;
  });
}

async function main() {
  console.log('🚀 BTC 美盘时段多因子网格回测');
  console.log('=====================================\n');

  const exchange = new ccxt.binance({
    options: { defaultType: 'swap' },
    enableRateLimit: true,
  });

  // 获取3个月数据
  const now = Date.now();
  const threeMonthsAgo = now - 90 * 24 * 60 * 60 * 1000;
  
  console.log('📥 加载 5m K线数据 (用于聚合 10m)...');
  
  let allCandles5m: number[][] = [];
  let since = threeMonthsAgo;
  
  while (since < now) {
    const candles = await exchange.fetchOHLCV(SYMBOL, '5m', since, 1000);
    if (candles.length === 0) break;
    allCandles5m = allCandles5m.concat(candles);
    since = candles[candles.length - 1][0] + 1;
    process.stdout.write(`\r   已加载 ${allCandles5m.length} 根 5m K线...`);
    await new Promise(r => setTimeout(r, 100));
  }
  console.log(`\n   ✅ 共加载 ${allCandles5m.length} 根 5m K线`);

  // 聚合为 10m K线
  console.log('\n📊 聚合为 10m K线...');
  const candles10m: Candle[] = [];
  
  for (let i = 0; i < allCandles5m.length - 1; i += 2) {
    const c1 = allCandles5m[i];
    const c2 = allCandles5m[i + 1];
    if (!c2) break;
    
    candles10m.push({
      time: c1[0],
      open: c1[1],
      high: Math.max(c1[2], c2[2]),
      low: Math.min(c1[3], c2[3]),
      close: c2[4],
      volume: c1[5] + c2[5],
    });
  }
  console.log(`   ✅ 共 ${candles10m.length} 根 10m K线`);

  // 只保留美盘时段的K线用于回测
  const usCandles = candles10m.filter(c => getSession(c.time) === 'us');
  console.log(`   ✅ 美盘时段 ${usCandles.length} 根 K线\n`);

  // 回测结果
  interface Result {
    factors: string[];
    direction: 'long' | 'short';
    trades: number;
    wins: number;
    winRate: number;
  }
  
  const results: Result[] = [];

  // 回测做多组合
  console.log('📈 回测做多因子组合...');
  for (const factors of LONG_FACTOR_COMBOS) {
    let trades = 0;
    let wins = 0;
    
    for (let i = 50; i < candles10m.length - 1; i++) {
      const buffer = candles10m.slice(i - 50, i + 1);
      const closes = buffer.map(c => c.close);
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const currentKline = candles10m[i];
      
      // 只在美盘时段检测
      if (getSession(currentKline.time) !== 'us') continue;
      
      const regime = detectRegime(closes, highs, lows);
      const ctx = buildContext(buffer, closes, currentKline, regime);
      if (!ctx) continue;
      
      if (checkFactors(ctx, factors)) {
        trades++;
        // 检查10分钟后的结果
        const exitKline = candles10m[i + 1];
        if (exitKline && exitKline.close > currentKline.close) {
          wins++;
        }
      }
    }
    
    if (trades >= 10) {
      results.push({
        factors,
        direction: 'long',
        trades,
        wins,
        winRate: (wins / trades) * 100,
      });
    }
  }

  // 回测做空组合
  console.log('📉 回测做空因子组合...');
  for (const factors of SHORT_FACTOR_COMBOS) {
    let trades = 0;
    let wins = 0;
    
    for (let i = 50; i < candles10m.length - 1; i++) {
      const buffer = candles10m.slice(i - 50, i + 1);
      const closes = buffer.map(c => c.close);
      const highs = buffer.map(c => c.high);
      const lows = buffer.map(c => c.low);
      const currentKline = candles10m[i];
      
      // 只在美盘时段检测
      if (getSession(currentKline.time) !== 'us') continue;
      
      const regime = detectRegime(closes, highs, lows);
      const ctx = buildContext(buffer, closes, currentKline, regime);
      if (!ctx) continue;
      
      if (checkFactors(ctx, factors)) {
        trades++;
        // 检查10分钟后的结果
        const exitKline = candles10m[i + 1];
        if (exitKline && exitKline.close < currentKline.close) {
          wins++;
        }
      }
    }
    
    if (trades >= 10) {
      results.push({
        factors,
        direction: 'short',
        trades,
        wins,
        winRate: (wins / trades) * 100,
      });
    }
  }

  // 排序并输出结果
  results.sort((a, b) => b.winRate - a.winRate);
  
  console.log('\n=====================================');
  console.log('📊 BTC 美盘时段高胜率策略 (≥60%)');
  console.log('=====================================\n');
  
  const highWinRate = results.filter(r => r.winRate >= 60);
  
  if (highWinRate.length === 0) {
    console.log('❌ 没有找到胜率≥60%的策略');
  } else {
    console.log(`✅ 找到 ${highWinRate.length} 个高胜率策略:\n`);
    
    highWinRate.forEach((r, i) => {
      const dirLabel = r.direction === 'long' ? '做多' : '做空';
      console.log(`${i + 1}. [${dirLabel}] ${r.factors.filter(f => f !== 'us_session').join(' + ')}`);
      console.log(`   胜率: ${r.winRate.toFixed(1)}% | 交易次数: ${r.trades} | 胜: ${r.wins}`);
      console.log('');
    });
  }

  // 输出所有结果供参考
  console.log('\n=====================================');
  console.log('📋 所有测试结果 (按胜率排序)');
  console.log('=====================================\n');
  
  results.slice(0, 30).forEach((r, i) => {
    const dirLabel = r.direction === 'long' ? 'L' : 'S';
    const factorStr = r.factors.filter(f => f !== 'us_session').join('+');
    console.log(`${(i + 1).toString().padStart(2)}. [${dirLabel}] ${factorStr.padEnd(45)} | WR: ${r.winRate.toFixed(1).padStart(5)}% | T: ${r.trades.toString().padStart(4)}`);
  });

  // 生成策略配置代码
  console.log('\n\n=====================================');
  console.log('💻 策略配置代码 (复制到 btc-strategies.ts)');
  console.log('=====================================\n');
  
  highWinRate.slice(0, 15).forEach((r, i) => {
    const id = `btc_${r.factors.filter(f => f !== 'us_session').join('_')}_us_${r.direction}`;
    const name = `${r.factors.filter(f => f !== 'us_session').map(f => f.replace(/_/g, ' ')).join(' + ')} (美盘${r.direction === 'long' ? '多' : '空'})`;
    
    console.log(`  {
    id: '${id}',
    name: '${name}',
    description: 'BTC 美盘 ${r.direction === 'long' ? '做多' : '做空'}策略',
    factors: ${JSON.stringify(r.factors)},
    direction: '${r.direction}',
    sessions: ['us'],
    enabled: true,
    historicalWinRate: ${r.winRate.toFixed(1)},
    historicalTrades: ${r.trades},
    stats: {
      totalTrades: ${r.trades},
      wins: ${r.wins},
      losses: ${r.trades - r.wins},
      winRate: ${r.winRate.toFixed(1)},
      lastUpdated: Date.now(),
    },
  },`);
  });
}

main().catch(console.error);
