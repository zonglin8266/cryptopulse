import * as ccxt from 'ccxt';
import { EMA, BollingerBands, ATR } from 'technicalindicators';

const REGIME_CONFIG = {
  lookbackDaysForQuantile: 14,
  highVolPct: 0.75,
  trendUpPct: 0.55,
  trendDownPct: 0.45,
};

function quantile(arr: number[], p: number): number {
  const sorted = [...arr].filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (idx - lower);
}

function momentumSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = period; i < closes.length; i++) {
    out.push((closes[i] - closes[i - period]) / closes[i - period]);
  }
  return out;
}

function kerSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = period; i < closes.length; i++) {
    let sumChange = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sumChange += Math.abs(closes[j] - closes[j - 1]);
    }
    const direction = Math.abs(closes[i] - closes[i - period]);
    out.push(sumChange > 0 ? direction / sumChange : 0);
  }
  return out;
}

function getSession(timestamp: number): string {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

async function main() {
  const exchange = new ccxt.binance({ enableRateLimit: true, options: { defaultType: 'future' } });
  
  console.log('📥 获取 ETH 1H 数据...');
  const since = Date.now() - 26 * 24 * 60 * 60 * 1000;
  const klines: Candle[] = [];
  let cursor = since;
  while (cursor < Date.now()) {
    const batch = await exchange.fetchOHLCV('ETH/USDT:USDT', '1h', cursor, 1000);
    if (batch.length === 0) break;
    for (const k of batch) {
      klines.push({
        time: k[0] as number,
        open: k[1] as number,
        high: k[2] as number,
        low: k[3] as number,
        close: k[4] as number,
        volume: k[5] as number,
      });
    }
    cursor = (batch[batch.length - 1][0] as number) + 1;
    if (batch.length < 1000) break;
  }
  console.log(`   获取 ${klines.length} 根 1H K线\n`);
  
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const stats: Record<string, Record<string, number>> = {
    asia: { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 },
    europe: { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 },
    us: { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 },
    late: { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 },
  };
  
  for (let i = 400; i < klines.length; i++) {
    const k = klines[i];
    if (k.time < sevenDaysAgo) continue;
    
    const session = getSession(k.time);
    const relevant = klines.slice(0, i + 1);
    const closes = relevant.map(x => x.close);
    const highs = relevant.map(x => x.high);
    const lows = relevant.map(x => x.low);
    
    const m20Series = momentumSeries(closes, 20);
    const ema20Series = EMA.calculate({ values: closes, period: 20 });
    const ema50Series = EMA.calculate({ values: closes, period: 50 });
    const kerArr = kerSeries(closes, 20);
    const atrArr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
    const rATRSeries = atrArr.map((atr, j) => atr / closes[j + (closes.length - atrArr.length)]);
    const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
    const bbwSeries = bbArr.map(bb => (bb.upper - bb.lower) / (bb.middle || 1));
    
    const thr = {
      m20_up: quantile(m20Series, REGIME_CONFIG.trendUpPct),
      m20_down: quantile(m20Series, REGIME_CONFIG.trendDownPct),
      ker_trend: quantile(kerArr, REGIME_CONFIG.trendUpPct),
      ratr_high: quantile(rATRSeries, REGIME_CONFIG.highVolPct),
      bbw_high: quantile(bbwSeries, REGIME_CONFIG.highVolPct),
    };
    
    const now = {
      m20: m20Series[m20Series.length - 1] || 0,
      ema20: ema20Series[ema20Series.length - 1],
      ema50: ema50Series[ema50Series.length - 1],
      ker: kerArr[kerArr.length - 1] || 0,
      rATR: rATRSeries[rATRSeries.length - 1] || 0,
      bbw: bbwSeries[bbwSeries.length - 1] || 0,
    };
    
    const bullCond = now.m20 >= thr.m20_up && now.ema20 > now.ema50 && now.ker >= thr.ker_trend;
    const bearCond = now.m20 <= thr.m20_down && now.ema20 < now.ema50 && now.ker >= thr.ker_trend;
    const volHigh = (now.rATR >= thr.ratr_high) || (now.bbw >= thr.bbw_high);
    
    let regime = 'SIDEWAYS';
    if (bullCond) regime = 'BULLISH';
    else if (bearCond) regime = 'BEARISH';
    if (volHigh && regime === 'SIDEWAYS') regime = 'VOLATILE';
    
    stats[session][regime]++;
  }
  
  console.log('📊 过去 7 天各时段行情分布:\n');
  for (const [session, data] of Object.entries(stats)) {
    const total = Object.values(data).reduce((a, b) => a + b, 0);
    console.log(`${session.toUpperCase()}:`);
    for (const [regime, count] of Object.entries(data)) {
      const pct = total > 0 ? (count / total * 100).toFixed(0) : '0';
      const bar = '█'.repeat(Math.round(count / 2));
      console.log(`   ${regime.padEnd(8)}: ${String(count).padStart(2)}h (${pct.padStart(2)}%) ${bar}`);
    }
    console.log();
  }
}

main().catch(console.error);
