/**
 * ETH 新策略回测 - 最近 1 个月
 * 使用 eth-strategies.ts 中定义的策略
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR, MACD } from 'technicalindicators';

const CONFIG = {
  symbol: 'ETH/USDT',
  lookbackDays: 30,
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

type Session = 'asia' | 'europe' | 'us' | 'late';

interface MarketContext {
  price: number;
  rsi: number;
  mom5: number;
  mom10: number;
  bbUpper: number | null;
  bbLower: number | null;
  bbWidth: number;
  ema20: number | null;
  priceVsEma20: number;
  atrSpike: boolean;
  volRatio: number;
  volSpike: boolean;
  doji: boolean;
  hammer: boolean;
  macdHist: number;
  macdHistUp: boolean;
  session: Session;
  trend: 'up' | 'down' | 'sideways';
}

// 因子检查函数
const FACTOR_CHECKS: Record<string, (ctx: MarketContext) => boolean> = {
  // 做多因子
  rsi_oversold: (ctx) => ctx.rsi < 30,
  rsi_recovering: (ctx) => ctx.rsi >= 30 && ctx.rsi < 40,
  bb_below_lower: (ctx) => ctx.bbLower !== null && ctx.price < ctx.bbLower,
  bb_touch_lower: (ctx) => ctx.bbLower !== null && ctx.price <= ctx.bbLower * 1.002,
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
  sideways: (ctx) => ctx.trend === 'sideways',
  late_session: (ctx) => ctx.session === 'late',
  asia_session: (ctx) => ctx.session === 'asia',
  europe_session: (ctx) => ctx.session === 'europe',
  
  // 做空因子
  rsi_overbought: (ctx) => ctx.rsi > 70,
  bb_above_upper: (ctx) => ctx.bbUpper !== null && ctx.price > ctx.bbUpper,
  bb_touch_upper: (ctx) => ctx.bbUpper !== null && ctx.price >= ctx.bbUpper * 0.998,
  mom5_pos: (ctx) => ctx.mom5 > 0.3,
  mom5_strong_pos: (ctx) => ctx.mom5 > 0.5,
  mom10_pos: (ctx) => ctx.mom10 > 0.5,
  above_ema20: (ctx) => ctx.ema20 !== null && ctx.price > ctx.ema20,
  deep_above_ema20: (ctx) => ctx.priceVsEma20 > 0.5,
  vol_spike_up: (ctx) => ctx.volSpike && ctx.mom5 > 0.3,
  uptrend: (ctx) => ctx.trend === 'up',
  us_session: (ctx) => ctx.session === 'us',
};

// ETH 策略定义 (从 eth-strategies.ts 提取)
const ETH_STRATEGIES = [
  { id: 'eth_ema_doji_europe_short', name: 'EMA偏离+Doji+欧盘空', direction: 'short', factors: ['deep_above_ema20', 'doji', 'europe_session'], winRate: 80.8 },
  { id: 'eth_rsi_sideways_late_long', name: 'RSI回升+震荡+晚盘多', direction: 'long', factors: ['rsi_recovering', 'sideways', 'late_session'], winRate: 80.0 },
  { id: 'eth_rsi_volspike_late_long', name: 'RSI回升+放量跌+晚盘多', direction: 'long', factors: ['rsi_recovering', 'vol_spike_down', 'late_session'], winRate: 77.3 },
  { id: 'eth_mom10_doji_europe_short', name: '动量+Doji+欧盘空', direction: 'short', factors: ['mom10_pos', 'doji', 'europe_session'], winRate: 77.1 },
  { id: 'eth_mom10_lowvol_asia_long', name: '深跌+缩量+亚盘多', direction: 'long', factors: ['mom10_deep_neg', 'low_vol', 'asia_session'], winRate: 75.9 },
  { id: 'eth_rsi_bb_late_long', name: 'RSI回升+BB下轨+晚盘多', direction: 'long', factors: ['rsi_recovering', 'bb_touch_lower', 'late_session'], winRate: 75.7 },
  { id: 'eth_bb_mom5_late_long', name: 'BB下轨+动量跌+晚盘多', direction: 'long', factors: ['bb_touch_lower', 'mom5_deep_neg', 'late_session'], winRate: 75.0 },
  { id: 'eth_mom5_volspike_late_long', name: '动量跌+放量+晚盘多', direction: 'long', factors: ['mom5_deep_neg', 'vol_spike_down', 'late_session'], winRate: 75.0 },
  { id: 'eth_bb_ema_late_long', name: 'BB下轨+EMA下+晚盘多', direction: 'long', factors: ['bb_touch_lower', 'deep_below_ema20', 'late_session'], winRate: 74.2 },
  { id: 'eth_ema_hammer_asia_long', name: 'EMA下+锤子+亚盘多', direction: 'long', factors: ['below_ema20', 'hammer', 'asia_session'], winRate: 74.1 },
  { id: 'eth_bb_volspike_doji_short', name: 'BB上轨+放量涨+Doji空', direction: 'short', factors: ['bb_touch_upper', 'vol_spike_up', 'doji'], winRate: 74.1 },
  { id: 'eth_doji_uptrend_europe_short', name: 'Doji+上涨趋势+欧盘空', direction: 'short', factors: ['doji', 'uptrend', 'europe_session'], winRate: 73.5 },
  { id: 'eth_bb_mom5_neg_late_long', name: 'BB下轨+轻度跌+晚盘多', direction: 'long', factors: ['bb_touch_lower', 'mom5_neg', 'late_session'], winRate: 73.3 },
  { id: 'eth_bb_below_mom5_late_long', name: 'BB下轨下+动量跌+晚盘多', direction: 'long', factors: ['bb_below_lower', 'mom5_deep_neg', 'late_session'], winRate: 73.1 },
  { id: 'eth_bb_late_long', name: 'BB下轨+晚盘多', direction: 'long', factors: ['bb_touch_lower', 'late_session'], winRate: 72.7 },
  { id: 'eth_mom5_doji_late_long', name: '动量跌+Doji+晚盘多', direction: 'long', factors: ['mom5_neg', 'doji', 'late_session'], winRate: 72.7 },
  { id: 'eth_rsi_bb_doji_short', name: 'RSI高+BB上轨+Doji空', direction: 'short', factors: ['rsi_overbought', 'bb_touch_upper', 'doji'], winRate: 72.4 },
  { id: 'eth_bb_sideways_late_long', name: 'BB下轨+震荡+晚盘多', direction: 'long', factors: ['bb_touch_lower', 'sideways', 'late_session'], winRate: 72.4 },
  { id: 'eth_rsi_mom5_late_long', name: 'RSI回升+动量跌+晚盘多', direction: 'long', factors: ['rsi_recovering', 'mom5_neg', 'late_session'], winRate: 72.3 },
  { id: 'eth_bb_below_ema_late_long', name: 'BB下轨+EMA下+晚盘多2', direction: 'long', factors: ['bb_touch_lower', 'below_ema20', 'late_session'], winRate: 72.3 },
  { id: 'eth_mom5_doji_europe_short', name: '动量涨+Doji+欧盘空', direction: 'short', factors: ['mom5_pos', 'doji', 'europe_session'], winRate: 72.2 },
  { id: 'eth_bb_uptrend_europe_short', name: 'BB上轨+上涨趋势+欧盘空', direction: 'short', factors: ['bb_touch_upper', 'uptrend', 'europe_session'], winRate: 71.6 },
  { id: 'eth_mom10_doji_short', name: '动量涨+Doji空', direction: 'short', factors: ['mom10_pos', 'doji'], winRate: 71.4 },
  { id: 'eth_mom5_strong_doji_europe_short', name: '强动量+Doji+欧盘空', direction: 'short', factors: ['mom5_strong_pos', 'doji', 'europe_session'], winRate: 71.4 },
  { id: 'eth_ema_doji_uptrend_short', name: 'EMA偏离+Doji+上涨趋势空', direction: 'short', factors: ['deep_above_ema20', 'doji', 'uptrend'], winRate: 71.4 },
  { id: 'eth_bb_mom10_late_long', name: 'BB下轨+10期跌+晚盘多', direction: 'long', factors: ['bb_touch_lower', 'mom10_neg', 'late_session'], winRate: 70.8 },
  { id: 'eth_rsi_ema_late_long', name: 'RSI回升+EMA下+晚盘多', direction: 'long', factors: ['rsi_recovering', 'below_ema20', 'late_session'], winRate: 70.6 },
  { id: 'eth_rsi_downtrend_late_long', name: 'RSI回升+下跌趋势+晚盘多', direction: 'long', factors: ['rsi_recovering', 'downtrend', 'late_session'], winRate: 70.0 },
  { id: 'eth_bb_downtrend_late_long', name: 'BB下轨+下跌趋势+晚盘多', direction: 'long', factors: ['bb_touch_lower', 'downtrend', 'late_session'], winRate: 70.0 },
  { id: 'eth_ema_bb_late_long', name: 'EMA下+BB下轨+晚盘多', direction: 'long', factors: ['deep_below_ema20', 'bb_touch_lower', 'late_session'], winRate: 69.6 },
  { id: 'eth_bb_above_uptrend_short', name: 'BB上轨上+上涨趋势空', direction: 'short', factors: ['bb_above_upper', 'uptrend'], winRate: 69.3 },
  { id: 'eth_bb_above_europe_short', name: 'BB上轨上+欧盘空', direction: 'short', factors: ['bb_above_upper', 'europe_session'], winRate: 68.9 },
  { id: 'eth_ema_mom5_late_long', name: 'EMA下+动量跌+晚盘多', direction: 'long', factors: ['below_ema20', 'mom5_neg', 'late_session'], winRate: 68.8 },
  { id: 'eth_bb_above_uptrend_europe_short', name: 'BB上轨上+上涨趋势+欧盘空', direction: 'short', factors: ['bb_above_upper', 'uptrend', 'europe_session'], winRate: 68.4 },
  { id: 'eth_mom5_uptrend_europe_short', name: '动量涨+上涨趋势+欧盘空', direction: 'short', factors: ['mom5_pos', 'uptrend', 'europe_session'], winRate: 68.2 },
  { id: 'eth_ema_downtrend_late_long', name: 'EMA下+下跌趋势+晚盘多', direction: 'long', factors: ['below_ema20', 'downtrend', 'late_session'], winRate: 67.9 },
  { id: 'eth_ema_sideways_late_long', name: 'EMA下+震荡+晚盘多', direction: 'long', factors: ['below_ema20', 'sideways', 'late_session'], winRate: 67.7 },
  { id: 'eth_bb_macd_late_long', name: 'BB下轨+MACD上升+晚盘多', direction: 'long', factors: ['bb_touch_lower', 'macd_hist_up', 'late_session'], winRate: 67.6 },
  { id: 'eth_ema_late_long', name: 'EMA下+晚盘多', direction: 'long', factors: ['below_ema20', 'late_session'], winRate: 67.3 },
  { id: 'eth_ema_uptrend_europe_short', name: 'EMA偏离+上涨趋势+欧盘空', direction: 'short', factors: ['deep_above_ema20', 'uptrend', 'europe_session'], winRate: 66.7 },
  { id: 'eth_rsi_late_long', name: 'RSI回升+晚盘多', direction: 'long', factors: ['rsi_recovering', 'late_session'], winRate: 66.7 },
  { id: 'eth_bb_touch_uptrend_europe_short', name: 'BB触上轨+上涨趋势+欧盘空', direction: 'short', factors: ['bb_touch_upper', 'uptrend', 'europe_session'], winRate: 66.3 },
  { id: 'eth_bb_ema_uptrend_short', name: 'BB上轨上+EMA偏离+上涨趋势空', direction: 'short', factors: ['bb_above_upper', 'deep_above_ema20', 'uptrend'], winRate: 66.2 },
  { id: 'eth_ema_uptrend_short', name: 'EMA偏离+上涨趋势空', direction: 'short', factors: ['deep_above_ema20', 'uptrend'], winRate: 66.1 },
  { id: 'eth_bb_touch_ema_uptrend_short', name: 'BB触上轨+EMA偏离+上涨趋势空', direction: 'short', factors: ['bb_touch_upper', 'deep_above_ema20', 'uptrend'], winRate: 66.0 },
];

function getSession(timestamp: number): Session {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

async function fetchData(): Promise<Candle[]> {
  console.log(`📥 获取 ${CONFIG.symbol} 1m 数据 (${CONFIG.lookbackDays} 天)...`);
  
  const exchange = new ccxt.binance({ enableRateLimit: true, options: { defaultType: 'future' } });
  const totalBarsNeeded = CONFIG.lookbackDays * 24 * 60 + 100;
  const allCandles: Candle[] = [];
  let since = Date.now() - (CONFIG.lookbackDays + 1) * 24 * 60 * 60 * 1000;
  
  while (allCandles.length < totalBarsNeeded) {
    const ohlcv = await exchange.fetchOHLCV(CONFIG.symbol, '1m', since, 1500);
    if (ohlcv.length === 0) break;
    for (const bar of ohlcv) {
      allCandles.push({ time: bar[0] as number, open: bar[1] as number, high: bar[2] as number, low: bar[3] as number, close: bar[4] as number, volume: bar[5] as number });
    }
    since = ohlcv[ohlcv.length - 1][0] as number + 1;
    if (ohlcv.length < 1500) break;
    await new Promise(r => setTimeout(r, 100));
  }

  // 聚合 10m
  const grouped = new Map<number, Candle[]>();
  for (const c of allCandles) {
    const period = Math.floor(c.time / 600000) * 600000;
    if (!grouped.has(period)) grouped.set(period, []);
    grouped.get(period)!.push(c);
  }
  
  const result: Candle[] = [];
  for (const [time, candles] of grouped.entries()) {
    if (candles.length < 5) continue;
    result.push({
      time, open: candles[0].open,
      high: Math.max(...candles.map(c => c.high)),
      low: Math.min(...candles.map(c => c.low)),
      close: candles[candles.length - 1].close,
      volume: candles.reduce((s, c) => s + c.volume, 0),
    });
  }
  
  console.log(`✅ ${result.length} 根 10m K 线\n`);
  return result.sort((a, b) => a.time - b.time);
}

function precompute(candles: Candle[]) {
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  const rsi = RSI.calculate({ values: closes, period: 14 });
  const bb = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const atr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const macd = MACD.calculate({ values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, SimpleMAOscillator: false, SimpleMASignal: false });
  
  return {
    rsi, rsiOff: closes.length - rsi.length,
    bb, bbOff: closes.length - bb.length,
    ema20, ema20Off: closes.length - ema20.length,
    atr, atrOff: closes.length - atr.length,
    macd, macdOff: closes.length - macd.length,
  };
}

function buildCtx(candles: Candle[], i: number, ind: ReturnType<typeof precompute>): MarketContext {
  const c = candles[i];
  const p5 = candles[i - 5]?.close || c.close;
  const p10 = candles[i - 10]?.close || c.close;
  const mom5 = ((c.close - p5) / p5) * 100;
  const mom10 = ((c.close - p10) / p10) * 100;
  
  const rsiIdx = i - ind.rsiOff;
  const rsi = rsiIdx >= 0 ? ind.rsi[rsiIdx] : 50;
  
  const bbIdx = i - ind.bbOff;
  const bbVal = bbIdx >= 0 ? ind.bb[bbIdx] : null;
  const bbWidth = bbVal ? ((bbVal.upper - bbVal.lower) / bbVal.middle) * 100 : 5;
  
  const ema20Idx = i - ind.ema20Off;
  const ema20 = ema20Idx >= 0 ? ind.ema20[ema20Idx] : null;
  const priceVsEma20 = ema20 ? ((c.close - ema20) / ema20) * 100 : 0;
  
  const atrIdx = i - ind.atrOff;
  const atrVal = atrIdx >= 0 ? ind.atr[atrIdx] : 0;
  const atrPrev = atrIdx > 0 ? ind.atr[atrIdx - 1] : atrVal;
  const atrSpike = atrVal > atrPrev * 1.3;
  
  let volSum = 0;
  for (let j = i - 20; j < i; j++) volSum += candles[j]?.volume || 0;
  const volRatio = volSum > 0 ? c.volume / (volSum / 20) : 1;
  const volSpike = volRatio > 1.8;
  
  const body = Math.abs(c.close - c.open);
  const range = c.high - c.low;
  const upperWick = c.high - Math.max(c.close, c.open);
  const lowerWick = Math.min(c.close, c.open) - c.low;
  const doji = range > 0 && body / range < 0.1;
  const hammer = lowerWick > body * 2.5 && upperWick < body * 0.3 && body > 0;
  
  const macdIdx = i - ind.macdOff;
  const macdVal = macdIdx >= 0 ? ind.macd[macdIdx] : null;
  const macdPrev = macdIdx > 0 ? ind.macd[macdIdx - 1] : null;
  const macdHist = macdVal?.histogram || 0;
  const macdHistUp = macdVal && macdPrev ? (macdVal.histogram || 0) > (macdPrev.histogram || 0) : false;
  
  let trend: 'up' | 'down' | 'sideways' = 'sideways';
  if (ema20Idx > 5) {
    const ema5ago = ind.ema20[ema20Idx - 5];
    const emaTrend = ((ema20! - ema5ago) / ema5ago) * 100;
    if (emaTrend > 0.2) trend = 'up';
    else if (emaTrend < -0.2) trend = 'down';
  }
  
  return {
    price: c.close, rsi, mom5, mom10,
    bbUpper: bbVal?.upper || null, bbLower: bbVal?.lower || null, bbWidth,
    ema20, priceVsEma20, atrSpike, volRatio, volSpike,
    doji, hammer, macdHist, macdHistUp,
    session: getSession(c.time), trend,
  };
}

async function main() {
  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  ETH 新策略回测 (${CONFIG.lookbackDays} 天)`);
  console.log(`${'═'.repeat(70)}\n`);
  
  const candles = await fetchData();
  const ind = precompute(candles);
  
  const results: { id: string; name: string; direction: string; histWin: number; wins: number; losses: number; total: number; winRate: number }[] = [];
  
  for (const strat of ETH_STRATEGIES) {
    let wins = 0, losses = 0, lastIdx = -6;
    
    for (let i = 55; i < candles.length - 1; i++) {
      if (i - lastIdx < 5) continue;
      
      const ctx = buildCtx(candles, i, ind);
      
      // 检查所有因子
      let match = true;
      for (const f of strat.factors) {
        if (!FACTOR_CHECKS[f] || !FACTOR_CHECKS[f](ctx)) {
          match = false;
          break;
        }
      }
      if (!match) continue;
      
      const exit = candles[i + 1];
      const win = strat.direction === 'long' ? exit.close > candles[i].close : exit.close < candles[i].close;
      if (win) wins++; else losses++;
      lastIdx = i;
    }
    
    const total = wins + losses;
    results.push({
      id: strat.id,
      name: strat.name,
      direction: strat.direction,
      histWin: strat.winRate,
      wins, losses, total,
      winRate: total > 0 ? (wins / total) * 100 : 0,
    });
  }
  
  // 按实测胜率排序
  results.sort((a, b) => b.winRate - a.winRate);
  
  // 输出
  console.log(`${'═'.repeat(70)}`);
  console.log(`  策略回测结果 (有信号的策略)`);
  console.log(`${'═'.repeat(70)}\n`);
  
  const withSignals = results.filter(r => r.total > 0);
  let totalWins = 0, totalLosses = 0;
  
  for (const r of withSignals) {
    const diff = r.winRate - r.histWin;
    const diffStr = diff >= 0 ? `+${diff.toFixed(1)}` : diff.toFixed(1);
    const emoji = r.winRate >= 66 ? '✅' : r.winRate >= 50 ? '⚠️' : '❌';
    console.log(`${emoji} ${r.name} [${r.direction.toUpperCase()}]`);
    console.log(`   实测: ${r.winRate.toFixed(1)}% (${r.wins}/${r.total}) | 历史: ${r.histWin}% | 差异: ${diffStr}%`);
    totalWins += r.wins;
    totalLosses += r.losses;
  }
  
  const totalSignals = totalWins + totalLosses;
  const overallWinRate = totalSignals > 0 ? (totalWins / totalSignals) * 100 : 0;
  
  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  📊 汇总统计`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`  有信号策略: ${withSignals.length}/${ETH_STRATEGIES.length}`);
  console.log(`  总信号数: ${totalSignals}`);
  console.log(`  总胜率: ${overallWinRate.toFixed(1)}% (${totalWins}/${totalSignals})`);
  console.log(`  胜率>=66%策略: ${withSignals.filter(r => r.winRate >= 66).length}`);
  console.log(`  胜率>=60%策略: ${withSignals.filter(r => r.winRate >= 60).length}`);
  console.log(`${'═'.repeat(70)}\n`);
}

main();
