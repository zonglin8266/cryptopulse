/**
 * 将回测数据导入 LanceDB
 * 运行 7 天回测并将信号数据写入数据库
 */

import ccxt from 'ccxt';
import * as lancedb from '@lancedb/lancedb';
import * as path from 'path';
import * as fs from 'fs';
import { RSI, BollingerBands, EMA, ATR } from 'technicalindicators';
import { ETH_ELITE_STRATEGIES } from '../config/eth-strategies.js';
import { BTC_ELITE_STRATEGIES } from '../config/btc-strategies.js';

type Regime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';
type Session = 'asia' | 'europe' | 'us' | 'late';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface VectorRecord {
  id: string;
  vector: number[];
  timestamp: number;
  symbol: string;
  duration: string;
  direction: string;
  signalType: string;
  entryPrice: number;
  exitPrice: number;
  result: string;
  regime: string;
  rsi: number;
  cvd: number;
  bollingerPosition: string;
  aiApproved: number;
  aiConfidence: number;
  aiReason: string;
  reviewSummary: string;
  reviewLessons: string;
  textSummary: string;
  strategyId: string;
  session: string;
}

const CFG = {
  lookbackDays: 7,
  holdBars: 2,
};

const REGIME_CONFIG = {
  minDwellBars: 2,
  highVolPct: 0.75,
  trendUpPct: 0.55,
  trendDownPct: 0.45,
  extremeUpPct: 0.85,
  extremeDownPct: 0.15,
  fourHourOpposePct: 0.6,
};

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function fetchWithRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i === retries - 1) throw e;
      console.log(`   ⚠️ 请求失败，${3 - i - 1} 秒后重试...`);
      await sleep(3000);
    }
  }
  throw new Error('Retry exhausted');
}

async function fetchTF(ex: ccxt.binance, symbol: string, tf: string, days: number): Promise<Candle[]> {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const out: Candle[] = [];
  let cursor = since;
  while (true) {
    const batch = await fetchWithRetry(() => ex.fetchOHLCV(symbol, tf, cursor, 1500));
    if (!batch.length) break;
    for (const b of batch) {
      out.push({ time: b[0] as number, open: b[1] as number, high: b[2] as number, low: b[3] as number, close: b[4] as number, volume: b[5] as number });
    }
    cursor = (batch[batch.length - 1][0] as number) + 1;
    if (batch.length < 1500) break;
    await sleep(100);
  }
  return out;
}

function quantile(arr: number[], p: number): number {
  const a = arr.filter(Number.isFinite).slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  const i = Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)));
  return a[i];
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

function sessionOf(ts: number): Session {
  const h = new Date(ts).getUTCHours();
  if (h >= 0 && h < 8) return 'asia';
  if (h >= 8 && h < 14) return 'europe';
  if (h >= 14 && h < 21) return 'us';
  return 'late';
}

function classifyRegime1h(c1h: Candle[], c4h: Candle[]): Regime[] {
  const closes = c1h.map(k => k.close);
  const highs = c1h.map(k => k.high);
  const lows = c1h.map(k => k.low);

  const m20 = momSeries(closes, 20);
  const ema20Arr = EMA.calculate({ values: closes, period: 20 });
  const ema50Arr = EMA.calculate({ values: closes, period: 50 });
  const ker = kerSeries(closes, 20);
  const atrArr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const rATR = atrArr.map((a, i) => a / closes[i + (closes.length - atrArr.length)]);
  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbw = bbArr.map(x => (x.upper - x.lower) / (x.middle || 1));

  const off = {
    e20: closes.length - ema20Arr.length,
    e50: closes.length - ema50Arr.length,
    ker: closes.length - ker.length,
    r: closes.length - rATR.length,
    b: closes.length - bbw.length,
  };

  const thr = {
    m20_up: quantile(m20, REGIME_CONFIG.trendUpPct),
    m20_down: quantile(m20, REGIME_CONFIG.trendDownPct),
    ker_trend: quantile(ker, REGIME_CONFIG.trendUpPct),
    ratr_high: quantile(rATR, REGIME_CONFIG.highVolPct),
    bbw_high: quantile(bbw, REGIME_CONFIG.highVolPct),
    m20_ext_up: quantile(m20, REGIME_CONFIG.extremeUpPct),
    m20_ext_down: quantile(m20, REGIME_CONFIG.extremeDownPct),
  };

  const closes4h = c4h.map(k => k.close);
  const m20_4h = momSeries(closes4h, 20);
  const thrOppose = quantile(m20_4h.map(Math.abs), REGIME_CONFIG.fourHourOpposePct);

  const out: Regime[] = new Array(c1h.length).fill('SIDEWAYS');
  let prev: Regime = 'SIDEWAYS';
  let dwell = 0;

  for (let i = 0; i < c1h.length; i++) {
    const m = m20[i];
    const e20 = i >= off.e20 ? ema20Arr[i - off.e20] : NaN;
    const e50 = i >= off.e50 ? ema50Arr[i - off.e50] : NaN;
    const k = i >= off.ker ? ker[i - off.ker] : NaN;
    const r = i >= off.r ? rATR[i - off.r] : NaN;
    const b = i >= off.b ? bbw[i - off.b] : NaN;

    let candidate: Regime = 'SIDEWAYS';
    const bullCond = m >= thr.m20_up && e20 > e50 && k >= thr.ker_trend;
    const bearCond = m <= thr.m20_down && e20 < e50 && k >= thr.ker_trend;
    if (bullCond) candidate = 'BULLISH';
    else if (bearCond) candidate = 'BEARISH';

    const volHigh = (r >= thr.ratr_high) || (b >= thr.bbw_high);

    let idx4 = 0;
    while (idx4 + 1 < c4h.length && c4h[idx4 + 1].time <= c1h[i].time) idx4++;
    const m4 = m20_4h[idx4] ?? 0;
    if (candidate === 'BULLISH' && m4 < 0 && Math.abs(m4) >= thrOppose && m < thr.m20_ext_up) {
      candidate = 'SIDEWAYS';
    } else if (candidate === 'BEARISH' && m4 > 0 && Math.abs(m4) >= thrOppose && m > thr.m20_ext_down) {
      candidate = 'SIDEWAYS';
    }

    if (volHigh && candidate === 'SIDEWAYS') {
      candidate = 'VOLATILE';
    }

    const votes: Record<Regime, number> = { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 };
    for (let k2 = Math.max(0, i - 2); k2 <= i; k2++) {
      const m_ = m20[k2];
      const e20_ = k2 >= off.e20 ? ema20Arr[k2 - off.e20] : NaN;
      const e50_ = k2 >= off.e50 ? ema50Arr[k2 - off.e50] : NaN;
      const ker_ = k2 >= off.ker ? ker[k2 - off.ker] : NaN;
      const r_ = k2 >= off.r ? rATR[k2 - off.r] : NaN;
      const b_ = k2 >= off.b ? bbw[k2 - off.b] : NaN;

      let c: Regime = 'SIDEWAYS';
      const bull_ = m_ >= thr.m20_up && e20_ > e50_ && ker_ >= thr.ker_trend;
      const bear_ = m_ <= thr.m20_down && e20_ < e50_ && ker_ >= thr.ker_trend;
      if (bull_) c = 'BULLISH';
      else if (bear_) c = 'BEARISH';
      const volH = (r_ >= thr.ratr_high) || (b_ >= thr.bbw_high);
      if (c === 'SIDEWAYS' && volH) c = 'VOLATILE';
      votes[c]++;
    }

    let voted = (Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0]) as Regime;

    if (voted !== prev && votes[voted] < 2) voted = prev;
    if (voted !== prev && dwell < REGIME_CONFIG.minDwellBars) {
      voted = prev;
      dwell++;
    } else {
      dwell = 1;
    }

    if (volHigh && voted === 'SIDEWAYS') voted = 'VOLATILE';

    out[i] = voted;
    prev = voted;
  }

  return out;
}

// 因子检查
const FACTORS: Record<string, (ctx: any) => boolean> = {
  rsi_overbought: ctx => ctx.rsi > 70,
  rsi_oversold: ctx => ctx.rsi < 30,
  rsi_recovering: ctx => ctx.rsi >= 30 && ctx.rsi <= 40 && ctx.rsiPrev < ctx.rsi,
  mom5_pos: ctx => ctx.mom5 > 0.3,
  mom5_neg: ctx => ctx.mom5 < -0.3,
  mom5_strong_pos: ctx => ctx.mom5 > 0.5,
  mom5_deep_neg: ctx => ctx.mom5 < -0.5,
  mom10_pos: ctx => ctx.mom10 > 0.5,
  mom10_neg: ctx => ctx.mom10 < -0.5,
  above_ema20: ctx => ctx.price > ctx.ema20,
  below_ema20: ctx => ctx.price < ctx.ema20,
  deep_above_ema20: ctx => ctx.emaDeviation > 0.5,
  deep_below_ema20: ctx => ctx.emaDeviation < -0.5,
  bb_touch_upper: ctx => ctx.price >= ctx.bbUpper * 0.998,
  bb_touch_lower: ctx => ctx.price <= ctx.bbLower * 1.002,
  bb_above_upper: ctx => ctx.price > ctx.bbUpper,
  bb_below_lower: ctx => ctx.price < ctx.bbLower,
  vol_spike_down: ctx => ctx.volRatio > 1.5 && ctx.isBearish,
  doji: ctx => ctx.isDoji,
  hammer: ctx => ctx.isHammer,
  uptrend: ctx => ctx.mom10 > 0.3,
  downtrend: ctx => ctx.mom10 < -0.3,
  volatile: ctx => ctx.regime === 'VOLATILE',
  sideways: ctx => ctx.regime === 'SIDEWAYS',
  bullish_regime: ctx => ctx.regime === 'BULLISH',
  bearish_regime: ctx => ctx.regime === 'BEARISH',
  europe_session: ctx => ctx.session === 'europe',
  late_session: ctx => ctx.session === 'late',
  us_session: ctx => ctx.session === 'us',
  asia_session: ctx => ctx.session === 'asia',
};

function buildFeatureVector(direction: 'CALL' | 'PUT', regime: string, rsi: number): number[] {
  const vector = new Array(8).fill(0);
  vector[0] = rsi / 100;
  vector[1] = 0; // CVD
  vector[2] = 0; // BB position
  vector[3] = direction === 'CALL' ? 1 : -1;
  if (regime === 'BULLISH') vector[4] = 1;
  else if (regime === 'BEARISH') vector[5] = 1;
  else if (regime === 'SIDEWAYS') vector[6] = 1;
  else if (regime === 'VOLATILE') vector[7] = 1;
  return vector;
}

async function processSymbol(
  symbol: string,
  strategies: typeof ETH_ELITE_STRATEGIES | typeof BTC_ELITE_STRATEGIES,
  table: lancedb.Table
): Promise<number> {
  console.log(`\n📈 处理 ${symbol}...`);

  const ex = new ccxt.binance({ enableRateLimit: true, options: { defaultType: 'future' } });

  const [c5m, c1h, c4h] = await Promise.all([
    fetchTF(ex, symbol, '5m', CFG.lookbackDays + 2),
    fetchTF(ex, symbol, '1h', CFG.lookbackDays + 30),
    fetchTF(ex, symbol, '4h', CFG.lookbackDays + 60),
  ]);
  console.log(`   5m: ${c5m.length}, 1h: ${c1h.length}, 4h: ${c4h.length}`);

  const regime1h = classifyRegime1h(c1h, c4h);
  let i1h = 0;
  const regime5m: Regime[] = new Array(c5m.length).fill('SIDEWAYS');
  for (let i = 0; i < c5m.length; i++) {
    while (i1h + 1 < c1h.length && c1h[i1h + 1].time <= c5m[i].time) i1h++;
    regime5m[i] = regime1h[i1h] || 'SIDEWAYS';
  }

  const closes = c5m.map(x => x.close);
  const volumes = c5m.map(x => x.volume);
  const rsiArr = RSI.calculate({ values: closes, period: 14 });
  const ema20Arr = EMA.calculate({ values: closes, period: 20 });
  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });

  const rsiOff = closes.length - rsiArr.length;
  const ema20Off = closes.length - ema20Arr.length;
  const bbOff = closes.length - bbArr.length;

  const volMa: number[] = [];
  for (let i = 0; i < volumes.length; i++) {
    if (i < 20) { volMa.push(volumes[i]); continue; }
    let sum = 0;
    for (let j = i - 19; j <= i; j++) sum += volumes[j];
    volMa.push(sum / 20);
  }

  const records: VectorRecord[] = [];
  const startTs = Date.now() - CFG.lookbackDays * 24 * 60 * 60 * 1000;
  const symbolClean = symbol.replace('/', '');

  for (let i = 50; i < c5m.length - CFG.holdBars; i++) {
    if (c5m[i].time < startTs) continue;

    const candle = c5m[i];
    const price = candle.close;
    const session = sessionOf(candle.time);
    const regime = regime5m[i];

    const rsiIdx = i - rsiOff;
    const rsi = rsiIdx >= 0 ? rsiArr[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiArr[rsiIdx - 1] : rsi;

    const ema20Idx = i - ema20Off;
    const ema20 = ema20Idx >= 0 ? ema20Arr[ema20Idx] : price;
    const emaDeviation = ((price - ema20) / ema20) * 100;

    const bbIdx = i - bbOff;
    const bb = bbIdx >= 0 ? bbArr[bbIdx] : { upper: price * 1.02, lower: price * 0.98, middle: price };
    const bbUpper = bb.upper;
    const bbLower = bb.lower;

    const volRatio = volMa[i] > 0 ? candle.volume / volMa[i] : 1;
    const mom5 = i >= 5 ? ((price - c5m[i - 5].close) / c5m[i - 5].close) * 100 : 0;
    const mom10 = i >= 10 ? ((price - c5m[i - 10].close) / c5m[i - 10].close) * 100 : 0;

    const body = Math.abs(candle.close - candle.open);
    const wick = candle.high - candle.low;
    const isDoji = body < wick * 0.1;
    const isBearish = candle.close < candle.open;
    const lowerWick = Math.min(candle.open, candle.close) - candle.low;
    const upperWick = candle.high - Math.max(candle.open, candle.close);
    const isHammer = lowerWick > body * 2 && upperWick < body * 0.5;

    const ctx = {
      price, rsi, rsiPrev, ema20, emaDeviation,
      bbUpper, bbLower, volRatio, mom5, mom10,
      isDoji, isBearish, isHammer, regime, session,
    };

    const exitPrice = c5m[i + CFG.holdBars].close;

    for (const strategy of strategies) {
      if (!strategy.enabled) continue;
      if (!strategy.sessions.includes(session)) continue;

      let allMatch = true;
      for (const factor of strategy.factors) {
        const fn = FACTORS[factor];
        if (!fn || !fn(ctx)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;

      const direction = strategy.direction === 'long' ? 'CALL' : 'PUT';
      let win = false;
      if (strategy.direction === 'long') {
        win = exitPrice > price;
      } else {
        win = exitPrice < price;
      }
      const result = win ? 'WIN' : 'LOSS';

      const bbPos = price > bbUpper ? 'above_upper' : price < bbLower ? 'below_lower' : 'middle';

      const record: VectorRecord = {
        id: `${symbolClean}_${candle.time}_${strategy.id}`,
        vector: buildFeatureVector(direction as 'CALL' | 'PUT', regime, rsi),
        timestamp: candle.time,
        symbol: symbolClean,
        duration: '10m',
        direction,
        signalType: direction,
        entryPrice: price,
        exitPrice,
        result,
        regime,
        rsi,
        cvd: 0,
        bollingerPosition: bbPos,
        aiApproved: 1,
        aiConfidence: Math.round(strategy.historicalWinRate),
        aiReason: `策略: ${strategy.name}`,
        reviewSummary: result === 'WIN' ? '交易成功' : '交易失败',
        reviewLessons: '',
        textSummary: `${symbolClean} 10m ${direction} @ $${price.toFixed(2)} | ${strategy.name} | ${result}`,
        strategyId: strategy.id,
        session,
      };

      records.push(record);
    }
  }

  if (records.length > 0) {
    await table.add(records);
    console.log(`   ✅ 写入 ${records.length} 条记录`);
  }

  return records.length;
}

async function main() {
  console.log('🚀 回测数据导入 LanceDB');
  console.log('');

  const dbPath = path.join(process.cwd(), 'data', 'trades');
  const tableName = 'trade_decisions';

  // 确保目录存在
  if (!fs.existsSync(dbPath)) {
    fs.mkdirSync(dbPath, { recursive: true });
  }

  // 连接数据库
  const db = await lancedb.connect(dbPath);
  
  // 删除旧表
  try {
    await db.dropTable(tableName);
    console.log('🗑️ 已删除旧表');
  } catch (e) {
    // 表不存在
  }

  // 创建新表
  const initRecord: VectorRecord = {
    id: 'init',
    vector: new Array(8).fill(0),
    timestamp: Date.now(),
    symbol: 'INIT',
    duration: '10m',
    direction: 'CALL',
    signalType: 'CALL',
    entryPrice: 0,
    exitPrice: 0,
    result: 'PENDING',
    regime: 'SIDEWAYS',
    rsi: 50,
    cvd: 0,
    bollingerPosition: 'middle',
    aiApproved: 0,
    aiConfidence: 0,
    aiReason: '',
    reviewSummary: '',
    reviewLessons: '',
    textSummary: '',
    strategyId: '',
    session: 'asia',
  };

  const table = await db.createTable(tableName, [initRecord]);
  console.log('✅ 创建新表');

  // 处理 ETH
  const ethCount = await processSymbol('ETH/USDT', ETH_ELITE_STRATEGIES, table);
  
  // 处理 BTC
  const btcCount = await processSymbol('BTC/USDT', BTC_ELITE_STRATEGIES, table);

  console.log('');
  console.log('='.repeat(50));
  console.log(`📊 导入完成`);
  console.log(`   ETH: ${ethCount} 条`);
  console.log(`   BTC: ${btcCount} 条`);
  console.log(`   总计: ${ethCount + btcCount} 条`);
  console.log('='.repeat(50));
  console.log('');
  console.log('💡 现在可以刷新前端页面查看历史信号数据');
}

main().catch(e => {
  console.error('❌ 导入失败:', e);
  process.exit(1);
});
