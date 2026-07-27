/**
 * 生成信号数据，输出 JSON 供 AI 直接判断
 */

import ccxt from 'ccxt';
import { RSI, ATR, EMA, BollingerBands, MACD } from 'technicalindicators';
import * as fs from 'fs';

type Regime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';
type Session = 'asia' | 'europe' | 'us' | 'late';
type Direction = 'CALL' | 'PUT';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface SignalCase {
  id: number;
  strategy: string;
  direction: Direction;
  regime: Regime;
  session: Session;
  rsi: number;
  mom3: number;
  mom5: number;
  mom10: number;
  volRatio: number;
  bbPosition: number;
  cvdTrend: number;
  macdHist: number;
  trendStrength: number;
  actualWin: boolean;
}

const CFG = {
  symbol: 'BTC/USDT',
  lookbackDays: 90,
  holdBars: 2,
};

function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

async function fetchTF(ex: ccxt.binance, symbol: string, tf: string, days: number): Promise<Candle[]> {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const out: Candle[] = [];
  let cursor = since;
  let iterations = 0;
  while (iterations < 50) { // 最多50次迭代
    iterations++;
    const batch = await ex.fetchOHLCV(symbol, tf, cursor, 1500);
    if (!batch.length) break;
    for (const b of batch) {
      out.push({ time: b[0] as number, open: b[1] as number, high: b[2] as number, low: b[3] as number, close: b[4] as number, volume: b[5] as number });
    }
    const lastTime = batch[batch.length - 1][0] as number;
    if (lastTime >= Date.now() - 60000) break; // 到达当前时间
    cursor = lastTime + 1;
    if (batch.length < 1000) break;
    await sleep(100);
  }
  return out;
}

function q(arr: number[], p: number): number {
  const a = arr.filter(Number.isFinite).slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  return a[Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)))];
}

function momSeries(v: number[], n: number): number[] {
  return v.map((_, i) => i < n ? NaN : ((v[i] - v[i - n]) / v[i - n]) * 100);
}

function kerSeries(v: number[], n: number): number[] {
  return v.map((_, i) => {
    if (i < n) return NaN;
    const ch = Math.abs(v[i] - v[i - n]);
    let vol = 0;
    for (let j = i - n + 1; j <= i; j++) vol += Math.abs(v[j] - v[j - 1]);
    return vol === 0 ? 0 : ch / vol;
  });
}

function classifyRegime1h(c1: Candle[], c4: Candle[]): Regime[] {
  const closes = c1.map(k => k.close), highs = c1.map(k => k.high), lows = c1.map(k => k.low);
  const m20 = momSeries(closes, 20);
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const ema50 = EMA.calculate({ values: closes, period: 50 });
  const ker = kerSeries(closes, 20);
  const atr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const rATR = atr.map((a, i) => a / closes[i + (closes.length - atr.length)]);
  const bb = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbw = bb.map(x => (x.upper - x.lower) / (x.middle || 1));

  const off = { e20: closes.length - ema20.length, e50: closes.length - ema50.length, ker: closes.length - ker.length, r: closes.length - rATR.length, b: closes.length - bbw.length };
  const thr = { up: q(m20, 0.65), dn: q(m20, 0.35), ker: q(ker, 0.65), ratr: q(rATR, 0.8), bbw: q(bbw, 0.8) };
  const m20_4 = momSeries(c4.map(k => k.close), 20);
  const thrOpp = q(m20_4.map(Math.abs), 0.7);

  const out: Regime[] = new Array(c1.length).fill('SIDEWAYS');
  let prev: Regime = 'SIDEWAYS', dwell = 0;

  for (let i = 0; i < c1.length; i++) {
    const m = m20[i], e20 = i >= off.e20 ? ema20[i - off.e20] : NaN, e50 = i >= off.e50 ? ema50[i - off.e50] : NaN;
    const k = i >= off.ker ? ker[i - off.ker] : NaN, r = i >= off.r ? rATR[i - off.r] : NaN, b = i >= off.b ? bbw[i - off.b] : NaN;
    
    let cand: Regime = 'SIDEWAYS';
    if (m >= thr.up && e20 > e50 && k >= thr.ker) cand = 'BULLISH';
    else if (m <= thr.dn && e20 < e50 && k >= thr.ker) cand = 'BEARISH';
    
    const volHigh = r >= thr.ratr || b >= thr.bbw;
    let idx4 = 0; while (idx4 + 1 < c4.length && c4[idx4 + 1].time <= c1[i].time) idx4++;
    const m4 = m20_4[idx4] ?? 0;
    if (cand === 'BULLISH' && m4 < 0 && Math.abs(m4) >= thrOpp) cand = 'SIDEWAYS';
    if (cand === 'BEARISH' && m4 > 0 && Math.abs(m4) >= thrOpp) cand = 'SIDEWAYS';
    if (cand === 'SIDEWAYS' && volHigh) cand = 'VOLATILE';

    if (cand !== prev && dwell < 3) { cand = prev; dwell++; } else dwell = 1;
    out[i] = cand; prev = cand;
  }
  return out;
}

function sessionOf(ts: number): Session {
  const h = new Date(ts).getUTCHours();
  if (h >= 14 && h < 21) return 'us';
  if (h >= 8 && h < 14) return 'europe';
  if (h >= 21 || h < 2) return 'late';
  return 'asia';
}

// 策略规则
const RULES: Array<{
  code: string;
  regime: Regime;
  session: Session;
  dir: Direction;
  winRate: number;
  check: (ctx: any) => boolean;
}> = [
  { code: 'BB_UPPER', regime: 'VOLATILE', session: 'europe', dir: 'PUT', winRate: 86.4, check: ctx => ctx.bbPos > 0.45 },
  { code: 'BB_UPPER', regime: 'BULLISH', session: 'late', dir: 'PUT', winRate: 80.0, check: ctx => ctx.bbPos > 0.45 },
  { code: 'HIGHVOL_UP', regime: 'VOLATILE', session: 'europe', dir: 'PUT', winRate: 79.2, check: ctx => ctx.mom5 > 0.5 && ctx.volRatio > 1.8 },
  { code: 'MOM10_RSI_UP', regime: 'BEARISH', session: 'us', dir: 'PUT', winRate: 78.1, check: ctx => ctx.mom10 > 0.8 && ctx.rsi > 55 },
  { code: 'MOM3_DN', regime: 'VOLATILE', session: 'late', dir: 'CALL', winRate: 75.0, check: ctx => ctx.mom3 < -0.3 },
  { code: 'MOM5_DN', regime: 'VOLATILE', session: 'europe', dir: 'CALL', winRate: 72.7, check: ctx => ctx.mom5 < -0.4 },
  { code: 'RSI_LOW', regime: 'SIDEWAYS', session: 'late', dir: 'CALL', winRate: 72.7, check: ctx => ctx.rsi < 32 },
  { code: 'MOM10_DN', regime: 'BULLISH', session: 'europe', dir: 'CALL', winRate: 71.4, check: ctx => ctx.mom10 < -0.6 },
  { code: 'MOM5_UP', regime: 'SIDEWAYS', session: 'late', dir: 'PUT', winRate: 70.4, check: ctx => ctx.mom5 > 0.4 },
  { code: 'HIGHVOL_DN', regime: 'VOLATILE', session: 'europe', dir: 'CALL', winRate: 69.6, check: ctx => ctx.mom5 < -0.5 && ctx.volRatio > 1.8 },
  { code: 'BB_DN_RSI', regime: 'VOLATILE', session: 'europe', dir: 'CALL', winRate: 69.0, check: ctx => ctx.bbPos < -0.35 && ctx.rsi < 38 },
  { code: 'MOM3_DN', regime: 'SIDEWAYS', session: 'late', dir: 'CALL', winRate: 67.7, check: ctx => ctx.mom3 < -0.25 },
  { code: 'BB_LOWER', regime: 'BULLISH', session: 'europe', dir: 'CALL', winRate: 67.2, check: ctx => ctx.bbPos < -0.4 },
  { code: 'MACD_NEGUP', regime: 'VOLATILE', session: 'late', dir: 'CALL', winRate: 66.7, check: ctx => ctx.macdHist < 0 && ctx.macdUp },
  { code: 'RSI_HIGH', regime: 'BEARISH', session: 'europe', dir: 'PUT', winRate: 64.7, check: ctx => ctx.rsi > 68 },
  { code: 'MOM10_UP', regime: 'BEARISH', session: 'us', dir: 'PUT', winRate: 64.3, check: ctx => ctx.mom10 > 0.7 },
  { code: 'MOM10_DN', regime: 'SIDEWAYS', session: 'europe', dir: 'CALL', winRate: 63.2, check: ctx => ctx.mom10 < -0.5 },
  { code: 'RSI_HIGH', regime: 'SIDEWAYS', session: 'asia', dir: 'PUT', winRate: 61.5, check: ctx => ctx.rsi > 68 },
];

async function main() {
  console.log('📊 生成信号数据...\n');

  const ex = new ccxt.binance({ enableRateLimit: true });
  
  console.log('📥 获取数据...');
  const [c5, c1h, c4h] = await Promise.all([
    fetchTF(ex, CFG.symbol, '5m', CFG.lookbackDays + 5),
    fetchTF(ex, CFG.symbol, '1h', CFG.lookbackDays + 10),
    fetchTF(ex, CFG.symbol, '4h', CFG.lookbackDays + 20),
  ]);
  console.log(`   5m=${c5.length}, 1h=${c1h.length}, 4h=${c4h.length}\n`);

  // 计算行情
  const regimes1h = classifyRegime1h(c1h, c4h);

  // 计算指标
  const closes = c5.map(c => c.close);
  const volumes = c5.map(c => c.volume);
  const rsiArr = RSI.calculate({ values: closes, period: 14 });
  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const ema20Arr = EMA.calculate({ values: closes, period: 20 });
  const macdArr = MACD.calculate({ values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 });

  // 收集信号
  const signals: SignalCase[] = [];

  for (let i = 30; i < c5.length - CFG.holdBars; i++) {
    const candle = c5[i];
    const session = sessionOf(candle.time);
    
    // 获取1h行情
    let idx1h = 0;
    while (idx1h + 1 < c1h.length && c1h[idx1h + 1].time <= candle.time) idx1h++;
    const regime = regimes1h[idx1h];

    // 计算指标
    const rsiIdx = i - (closes.length - rsiArr.length);
    const bbIdx = i - (closes.length - bbArr.length);
    const emaIdx = i - (closes.length - ema20Arr.length);
    const macdIdx = i - (closes.length - macdArr.length);
    
    if (rsiIdx < 1 || bbIdx < 0 || emaIdx < 0 || macdIdx < 1) continue;
    
    const rsi = rsiArr[rsiIdx];
    const bb = bbArr[bbIdx];
    const macd = macdArr[macdIdx];
    const prevMacd = macdArr[macdIdx - 1];
    
    if (!bb || !macd || !prevMacd) continue;

    const mom3 = ((candle.close - c5[i - 3].close) / c5[i - 3].close) * 100;
    const mom5 = ((candle.close - c5[i - 5].close) / c5[i - 5].close) * 100;
    const mom10 = ((candle.close - c5[i - 10].close) / c5[i - 10].close) * 100;
    
    const avgVol = volumes.slice(Math.max(0, i - 20), i).reduce((a, b) => a + b, 0) / 20;
    const volRatio = candle.volume / avgVol;
    
    const bbPos = (candle.close - bb.lower) / (bb.upper - bb.lower) - 0.5;
    const macdHist = macd.histogram || 0;
    const macdUp = macdHist > (prevMacd.histogram || 0);

    // CVD趋势
    let cvdTrend = 0;
    for (let j = i - 10; j <= i; j++) {
      const delta = c5[j].close > c5[j].open ? c5[j].volume : -c5[j].volume;
      cvdTrend += delta;
    }
    cvdTrend = cvdTrend / avgVol;

    // 趋势强度
    let sumChange = 0, sumAbs = 0;
    for (let j = i - 10; j < i; j++) {
      const change = c5[j + 1].close - c5[j].close;
      sumChange += change;
      sumAbs += Math.abs(change);
    }
    const trendStrength = sumAbs > 0 ? Math.abs(sumChange) / sumAbs : 0;

    const ctx = { rsi, mom3, mom5, mom10, volRatio, bbPos, macdHist, macdUp, cvdTrend, trendStrength };

    // 匹配策略
    for (const rule of RULES) {
      if (regime !== rule.regime || session !== rule.session) continue;
      if (!rule.check(ctx)) continue;

      // 判断胜负
      const entry = candle.close;
      const exit = c5[i + CFG.holdBars].close;
      const win = rule.dir === 'CALL' ? exit > entry : exit < entry;

      signals.push({
        id: signals.length + 1,
        strategy: rule.code,
        direction: rule.dir,
        regime,
        session,
        rsi: Math.round(rsi * 10) / 10,
        mom3: Math.round(mom3 * 100) / 100,
        mom5: Math.round(mom5 * 100) / 100,
        mom10: Math.round(mom10 * 100) / 100,
        volRatio: Math.round(volRatio * 100) / 100,
        bbPosition: Math.round(bbPos * 100) / 100,
        cvdTrend: Math.round(cvdTrend * 100) / 100,
        macdHist: Math.round(macdHist),
        trendStrength: Math.round(trendStrength * 100) / 100,
        actualWin: win,
      });
      break; // 每根K线只取一个信号
    }
  }

  console.log(`📊 共生成 ${signals.length} 个信号\n`);
  
  const wins = signals.filter(s => s.actualWin).length;
  console.log(`   原始胜率: ${(wins / signals.length * 100).toFixed(1)}%\n`);

  // 保存到文件
  fs.writeFileSync('signals-for-review.json', JSON.stringify(signals, null, 2));
  console.log('✅ 已保存到 signals-for-review.json');

  // 同时输出简化版本供快速查看
  console.log('\n📋 信号摘要 (前50个):\n');
  console.log('ID  | 策略       | 方向 | 行情     | 时段   | RSI  | mom3  | mom5  | mom10 | volR | 结果');
  console.log('-'.repeat(95));
  
  for (const s of signals.slice(0, 50)) {
    console.log(
      `${s.id.toString().padStart(3)} | ${s.strategy.padEnd(10)} | ${s.direction.padEnd(4)} | ${s.regime.padEnd(8)} | ${s.session.padEnd(6)} | ${s.rsi.toFixed(1).padStart(4)} | ${s.mom3.toFixed(2).padStart(5)} | ${s.mom5.toFixed(2).padStart(5)} | ${s.mom10.toFixed(2).padStart(5)} | ${s.volRatio.toFixed(1).padStart(4)} | ${s.actualWin ? '✅' : '❌'}`
    );
  }
}

main().catch(console.error);
