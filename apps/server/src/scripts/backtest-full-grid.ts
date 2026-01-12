/**
 * 全因子网格回测 (10m expiry)
 * 
 * 测试所有策略因子 × 行情 × 时段 的组合
 * 找出胜率>=60%的最优组合，扩大信号覆盖
 * 
 * 策略因子清单：
 * 1. 动量类: mom3, mom5, mom10 (正/负阈值)
 * 2. RSI类: 超买(70/75), 超卖(25/30)
 * 3. 成交量类: 缩量(<0.6), 放量(>1.5)
 * 4. 波动类: ATR spike (1.2/1.3)
 * 5. K线形态: 射击星, 锤子线
 * 6. 布林带: 突破上/下轨
 * 7. CVD: 强涨/强跌
 * 8. MACD: 正/负区反转
 */

import ccxt from 'ccxt';
import { RSI, ATR, EMA, BollingerBands, MACD } from 'technicalindicators';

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

interface SignalResult {
  strategy: string;
  direction: Direction;
  regime: Regime;
  session: Session;
  win: boolean;
}

const CFG = {
  symbol: 'BTC/USDT',
  lookbackDays: 90,
  holdBars: 2, // 10m = 2×5m
  cooldownBars: 1,
  minSignals: 20, // 最小信号数才统计
};

const REGIME_CONFIG = {
  highVolPct: 0.8,
  trendUpPct: 0.65,
  trendDownPct: 0.35,
  extremeUpPct: 0.9,
  extremeDownPct: 0.1,
  fourHourOpposePct: 0.7,
  minDwellBars: 3,
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchTF(ex: ccxt.binance, symbol: string, tf: string, days: number): Promise<Candle[]> {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const out: Candle[] = [];
  let cursor = since;
  while (true) {
    const batch = await ex.fetchOHLCV(symbol, tf, cursor, 1500);
    if (!batch.length) break;
    for (const b of batch) {
      out.push({
        time: b[0] as number,
        open: b[1] as number,
        high: b[2] as number,
        low: b[3] as number,
        close: b[4] as number,
        volume: b[5] as number,
      });
    }
    cursor = (batch[batch.length - 1][0] as number) + 1;
    if (batch.length < 1500) break;
    await sleep(40);
  }
  return out;
}

function q(arr: number[], p: number): number {
  const a = arr.filter(Number.isFinite).slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  const i = Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)));
  return a[i];
}

function momSeries(v: number[], n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < v.length; i++) {
    if (i < n) {
      out.push(NaN);
      continue;
    }
    out.push(((v[i] - v[i - n]) / v[i - n]) * 100);
  }
  return out;
}

function kerSeries(v: number[], n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < v.length; i++) {
    if (i < n) {
      out.push(NaN);
      continue;
    }
    const ch = Math.abs(v[i] - v[i - n]);
    let vol = 0;
    for (let j = i - n + 1; j <= i; j++) vol += Math.abs(v[j] - v[j - 1]);
    out.push(vol === 0 ? 0 : ch / vol);
  }
  return out;
}

function classifyRegime1h(c1: Candle[], c4: Candle[]): Regime[] {
  const closes = c1.map((k) => k.close);
  const highs = c1.map((k) => k.high);
  const lows = c1.map((k) => k.low);

  const m20 = momSeries(closes, 20);
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const ema50 = EMA.calculate({ values: closes, period: 50 });
  const ker = kerSeries(closes, 20);
  const atr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const rATR = atr.map((a, i) => a / closes[i + (closes.length - atr.length)]);
  const bb = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbw = bb.map((x) => (x.upper - x.lower) / (x.middle || 1));

  const off = {
    e20: closes.length - ema20.length,
    e50: closes.length - ema50.length,
    ker: closes.length - ker.length,
    r: closes.length - rATR.length,
    b: closes.length - bbw.length,
  };

  const thr = {
    up: q(m20, REGIME_CONFIG.trendUpPct),
    dn: q(m20, REGIME_CONFIG.trendDownPct),
    ker: q(ker, REGIME_CONFIG.trendUpPct),
    ratr: q(rATR, REGIME_CONFIG.highVolPct),
    bbw: q(bbw, REGIME_CONFIG.highVolPct),
    eup: q(m20, REGIME_CONFIG.extremeUpPct),
    edn: q(m20, REGIME_CONFIG.extremeDownPct),
  };

  const m20_4 = momSeries(c4.map((k) => k.close), 20);
  const thrOpp = q(m20_4.map(Math.abs), REGIME_CONFIG.fourHourOpposePct);

  const out: Regime[] = new Array(c1.length).fill('SIDEWAYS');
  let prev: Regime = 'SIDEWAYS';
  let dwell = 0;

  for (let i = 0; i < c1.length; i++) {
    const m = m20[i];
    const e20 = i >= off.e20 ? ema20[i - off.e20] : NaN;
    const e50 = i >= off.e50 ? ema50[i - off.e50] : NaN;
    const k = i >= off.ker ? ker[i - off.ker] : NaN;
    const r = i >= off.r ? rATR[i - off.r] : NaN;
    const b = i >= off.b ? bbw[i - off.b] : NaN;

    let cand: Regime = 'SIDEWAYS';
    const bull = m >= thr.up && e20 > e50 && k >= thr.ker;
    const bear = m <= thr.dn && e20 < e50 && k >= thr.ker;
    if (bull) cand = 'BULLISH';
    else if (bear) cand = 'BEARISH';

    const volHigh = r >= thr.ratr || b >= thr.bbw;
    let idx4 = 0;
    while (idx4 + 1 < c4.length && c4[idx4 + 1].time <= c1[i].time) idx4++;
    const m4 = m20_4[idx4] ?? 0;

    if (cand === 'BULLISH' && m4 < 0 && Math.abs(m4) >= thrOpp && m < thr.eup) cand = 'SIDEWAYS';
    if (cand === 'BEARISH' && m4 > 0 && Math.abs(m4) >= thrOpp && m > thr.edn) cand = 'SIDEWAYS';
    if (cand === 'SIDEWAYS' && volHigh) cand = 'VOLATILE';

    // vote over last 3
    const votes: Record<Regime, number> = { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 };
    for (let k2 = Math.max(0, i - 2); k2 <= i; k2++) {
      const m_ = m20[k2];
      const e20_ = k2 >= off.e20 ? ema20[k2 - off.e20] : NaN;
      const e50_ = k2 >= off.e50 ? ema50[k2 - off.e50] : NaN;
      const ker_ = k2 >= off.ker ? ker[k2 - off.ker] : NaN;
      const r_ = k2 >= off.r ? rATR[k2 - off.r] : NaN;
      const b_ = k2 >= off.b ? bbw[k2 - off.b] : NaN;

      let c: Regime = 'SIDEWAYS';
      const bull_ = m_ >= thr.up && e20_ > e50_ && ker_ >= thr.ker;
      const bear_ = m_ <= thr.dn && e20_ < e50_ && ker_ >= thr.ker;
      if (bull_) c = 'BULLISH';
      else if (bear_) c = 'BEARISH';
      const volH = r_ >= thr.ratr || b_ >= thr.bbw;
      if (c === 'SIDEWAYS' && volH) c = 'VOLATILE';
      votes[c]++;
    }

    let voted = Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0] as Regime;
    if (voted !== prev && votes[voted] < 2) voted = prev;
    if (voted !== prev && dwell < REGIME_CONFIG.minDwellBars) {
      voted = prev;
      dwell++;
    } else {
      dwell = 1;
    }
    out[i] = voted;
    prev = voted;
  }
  return out;
}

function sessionOf(ts: number): Session {
  const h = new Date(ts).getUTCHours();
  if (h >= 14 && h < 21) return 'us';
  if (h >= 8 && h < 14) return 'europe';
  if (h >= 0 && h < 8) return 'asia';
  return 'late';
}

function getVolumeRatio(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

function calculateCVD(candles: Candle[]): number[] {
  const cvd: number[] = [];
  let cumulative = 0;
  for (const c of candles) {
    const delta = c.close > c.open ? c.volume : c.close < c.open ? -c.volume : 0;
    cumulative += delta;
    cvd.push(cumulative);
  }
  return cvd;
}

async function main() {
  console.log('🚀 全因子网格回测 (10m expiry)');
  console.log(`   目标: 找出所有胜率>=60%的 策略×行情×时段 组合\n`);

  const ex = new ccxt.binance({ enableRateLimit: true, options: { defaultType: 'future' } });
  console.log('📥 获取数据...');

  const [c5, c1, c4] = await Promise.all([
    fetchTF(ex, CFG.symbol, '5m', CFG.lookbackDays),
    fetchTF(ex, CFG.symbol, '1h', CFG.lookbackDays + 5),
    fetchTF(ex, CFG.symbol, '4h', CFG.lookbackDays + 20),
  ]);
  console.log(`   5m=${c5.length} 1h=${c1.length} 4h=${c4.length}`);

  // 行情分类
  const reg1h = classifyRegime1h(c1, c4);
  let i1 = 0;
  const reg5m: Regime[] = new Array(c5.length).fill('SIDEWAYS');
  for (let i = 0; i < c5.length; i++) {
    while (i1 + 1 < c1.length && c1[i1 + 1].time <= c5[i].time) i1++;
    reg5m[i] = reg1h[i1] || 'SIDEWAYS';
  }

  // 预计算所有指标
  const closes = c5.map((x) => x.close);
  const highs = c5.map((x) => x.high);
  const lows = c5.map((x) => x.low);

  const rsiArr = RSI.calculate({ values: closes, period: 14 });
  const rsiOff = closes.length - rsiArr.length;

  const atrArr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOff = closes.length - atrArr.length;

  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOff = closes.length - bbArr.length;

  const macdArr = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  const macdOff = closes.length - macdArr.length;

  const cvdArr = calculateCVD(c5);

  // 收集所有信号
  const results: SignalResult[] = [];

  console.log('📊 扫描策略因子...\n');

  for (let i = 30; i < c5.length - CFG.holdBars; i++) {
    const candle = c5[i];
    const sess = sessionOf(candle.time);
    const reg = reg5m[i];

    // 计算各类指标
    const rsiIdx = i - rsiOff;
    const rsi = rsiIdx >= 0 ? rsiArr[rsiIdx] : 50;

    const atrIdx = i - atrOff;
    const atr = atrIdx >= 0 ? atrArr[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrArr[atrIdx - 1] : atr;
    const atrSpike12 = atrPrev > 0 && atr > atrPrev * 1.2;
    const atrSpike13 = atrPrev > 0 && atr > atrPrev * 1.3;

    const bbIdx = i - bbOff;
    const bb = bbIdx >= 0 ? bbArr[bbIdx] : null;

    const macdIdx = i - macdOff;
    const macd = macdIdx >= 0 ? macdArr[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdArr[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histUp = macd && macdPrev && (macd.histogram || 0) > (macdPrev.histogram || 0);
    const histDn = macd && macdPrev && (macd.histogram || 0) < (macdPrev.histogram || 0);

    const volRatio = getVolumeRatio(c5, i);
    const lowVol = volRatio < 0.6;
    const highVol = volRatio > 1.5;

    const cvdNow = cvdArr[i];
    const cvd10 = cvdArr[i - 10] || cvdNow;
    const cvdChange = cvdNow - cvd10;
    const cvdPct = Math.abs(cvd10) > 0 ? (cvdChange / Math.abs(cvd10)) * 100 : 0;
    const cvdStrong = cvdChange > 0 && cvdPct >= 5;
    const cvdWeak = cvdChange < 0 && cvdPct <= -5;

    // 动量
    const mom = (n: number) => {
      const p = c5[i - n]?.close ?? candle.close;
      return ((candle.close - p) / p) * 100;
    };
    const mom3 = mom(3);
    const mom5 = mom(5);
    const mom10 = mom(10);

    // K线形态
    const body = Math.abs(candle.close - candle.open);
    const upperWick = candle.high - Math.max(candle.close, candle.open);
    const lowerWick = Math.min(candle.close, candle.open) - candle.low;
    const shootingStar = upperWick > body * 2.5 && lowerWick < body * 0.3 && body > 0;
    const hammer = lowerWick > body * 2.5 && upperWick < body * 0.3 && body > 0;

    const exit = c5[i + CFG.holdBars].close;
    const checkWin = (dir: Direction) => (dir === 'PUT' ? candle.close > exit : exit > candle.close);

    // =====================================================
    // 策略因子检测
    // =====================================================

    const addSignal = (strategy: string, dir: Direction) => {
      results.push({ strategy, direction: dir, regime: reg, session: sess, win: checkWin(dir) });
    };

    // 1. 动量类 - 超涨回调
    if (mom10 > 0.7) addSignal('MOM10>0.7', 'PUT');
    if (mom10 > 0.8) addSignal('MOM10>0.8', 'PUT');
    if (mom10 > 1.0) addSignal('MOM10>1.0', 'PUT');
    if (mom10 > 1.2) addSignal('MOM10>1.2', 'PUT');
    if (mom5 > 0.5) addSignal('MOM5>0.5', 'PUT');
    if (mom5 > 0.6) addSignal('MOM5>0.6', 'PUT');
    if (mom3 > 0.4) addSignal('MOM3>0.4', 'PUT');
    if (mom3 > 0.6) addSignal('MOM3>0.6', 'PUT');

    // 2. 动量类 - 超跌反弹
    if (mom10 < -0.7) addSignal('MOM10<-0.7', 'CALL');
    if (mom10 < -1.0) addSignal('MOM10<-1.0', 'CALL');
    if (mom10 < -1.2) addSignal('MOM10<-1.2', 'CALL');
    if (mom5 < -0.5) addSignal('MOM5<-0.5', 'CALL');
    if (mom5 < -0.6) addSignal('MOM5<-0.6', 'CALL');
    if (mom3 < -0.4) addSignal('MOM3<-0.4', 'CALL');
    if (mom3 < -0.6) addSignal('MOM3<-0.6', 'CALL');

    // 3. RSI类
    if (rsi > 70) addSignal('RSI>70', 'PUT');
    if (rsi > 75) addSignal('RSI>75', 'PUT');
    if (rsi > 80) addSignal('RSI>80', 'PUT');
    if (rsi < 30) addSignal('RSI<30', 'CALL');
    if (rsi < 25) addSignal('RSI<25', 'CALL');
    if (rsi < 20) addSignal('RSI<20', 'CALL');

    // 4. 成交量类
    if (lowVol && mom5 > 0.3) addSignal('LowVol+Up', 'PUT');
    if (lowVol && mom5 < -0.3) addSignal('LowVol+Dn', 'CALL');
    if (highVol && mom5 > 0.3) addSignal('HighVol+Up', 'PUT');
    if (highVol && mom5 < -0.3) addSignal('HighVol+Dn', 'CALL');

    // 5. 波动类
    if (atrSpike12 && mom5 < -0.3) addSignal('ATR1.2+Dn', 'CALL');
    if (atrSpike12 && mom5 > 0.3) addSignal('ATR1.2+Up', 'PUT');
    if (atrSpike13 && mom5 < -0.4) addSignal('ATR1.3+Dn', 'CALL');
    if (atrSpike13 && mom5 > 0.4) addSignal('ATR1.3+Up', 'PUT');

    // 6. K线形态
    if (shootingStar && mom5 > 0.2) addSignal('ShootStar+Up', 'PUT');
    if (hammer && mom5 < -0.2) addSignal('Hammer+Dn', 'CALL');

    // 7. 布林带
    if (bb) {
      if (candle.close > bb.upper) addSignal('BB_Upper', 'PUT');
      if (candle.close < bb.lower) addSignal('BB_Lower', 'CALL');
      if (candle.close > bb.upper && rsi > 65) addSignal('BB_Up+RSI65', 'PUT');
      if (candle.close < bb.lower && rsi < 35) addSignal('BB_Dn+RSI35', 'CALL');
    }

    // 8. CVD类
    if (cvdStrong) addSignal('CVD_Strong', 'PUT');
    if (cvdWeak) addSignal('CVD_Weak', 'CALL');

    // 9. MACD类
    if (histogram > 50 && histDn) addSignal('MACD_PosDown', 'PUT');
    if (histogram < -50 && histUp) addSignal('MACD_NegUp', 'CALL');

    // 10. 组合类
    if (lowVol && rsi > 70) addSignal('LowVol+RSI>70', 'PUT');
    if (lowVol && rsi < 30) addSignal('LowVol+RSI<30', 'CALL');
    if (atrSpike12 && rsi > 70) addSignal('ATR+RSI>70', 'PUT');
    if (atrSpike12 && rsi < 30) addSignal('ATR+RSI<30', 'CALL');
    if (mom10 > 0.7 && rsi > 65) addSignal('MOM10>0.7+RSI65', 'PUT');
    if (mom10 < -0.7 && rsi < 35) addSignal('MOM10<-0.7+RSI35', 'CALL');
  }

  console.log(`📈 共收集 ${results.length} 个信号样本\n`);

  // 汇总统计
  type Key = string;
  type Stat = { signals: number; wins: number };
  const stats = new Map<Key, Stat>();

  for (const r of results) {
    // 按 策略×行情×时段 汇总
    const key = `${r.strategy}|${r.direction}|${r.regime}|${r.session}`;
    const s = stats.get(key) || { signals: 0, wins: 0 };
    s.signals++;
    if (r.win) s.wins++;
    stats.set(key, s);
  }

  // 筛选 >=60% 胜率且 >=minSignals 的组合
  const rows = Array.from(stats.entries())
    .map(([k, v]) => ({ key: k, ...v, winRate: v.wins / v.signals }))
    .filter((r) => r.signals >= CFG.minSignals && r.winRate >= 0.6)
    .sort((a, b) => b.winRate - a.winRate);

  console.log('='.repeat(80));
  console.log(`🎯 胜率>=60%且信号数>=${CFG.minSignals}的组合 (共${rows.length}个):`);
  console.log('='.repeat(80));

  for (const r of rows) {
    const exp = r.winRate * 0.8 - (1 - r.winRate);
    const perDay = (r.signals / CFG.lookbackDays).toFixed(2);
    const emoji = r.winRate >= 0.7 ? '🌟' : r.winRate >= 0.65 ? '✅' : '⭐';
    console.log(
      `${emoji} ${r.key.padEnd(45)} | n=${String(r.signals).padStart(4)} (${perDay}/天) | WR=${(r.winRate * 100).toFixed(1)}% | Exp=${(exp * 100).toFixed(1)}%`
    );
  }

  // 按行情汇总
  console.log('\n' + '='.repeat(80));
  console.log('📊 按行情汇总 (胜率>=60%组合):');
  console.log('='.repeat(80));

  for (const regime of ['BULLISH', 'BEARISH', 'SIDEWAYS', 'VOLATILE'] as Regime[]) {
    const regRows = rows.filter((r) => r.key.includes(`|${regime}|`));
    if (regRows.length === 0) continue;

    const totalSignals = regRows.reduce((s, r) => s + r.signals, 0);
    const totalWins = regRows.reduce((s, r) => s + r.wins, 0);
    const avgWR = totalWins / totalSignals;
    const perDay = (totalSignals / CFG.lookbackDays).toFixed(2);

    console.log(`\n[${regime}] ${regRows.length}个组合, ${totalSignals}信号 (${perDay}/天), 平均WR=${(avgWR * 100).toFixed(1)}%`);
    for (const r of regRows.slice(0, 10)) {
      const parts = r.key.split('|');
      console.log(`   ${parts[0].padEnd(20)} ${parts[1]} ${parts[3].padEnd(6)} | n=${r.signals} WR=${(r.winRate * 100).toFixed(1)}%`);
    }
  }

  // 按时段汇总
  console.log('\n' + '='.repeat(80));
  console.log('📊 按时段汇总 (胜率>=60%组合):');
  console.log('='.repeat(80));

  for (const sess of ['us', 'europe', 'late', 'asia'] as Session[]) {
    const sessRows = rows.filter((r) => r.key.endsWith(`|${sess}`));
    if (sessRows.length === 0) continue;

    const totalSignals = sessRows.reduce((s, r) => s + r.signals, 0);
    const totalWins = sessRows.reduce((s, r) => s + r.wins, 0);
    const avgWR = totalWins / totalSignals;
    const perDay = (totalSignals / CFG.lookbackDays).toFixed(2);

    console.log(`\n[${sess.toUpperCase()}] ${sessRows.length}个组合, ${totalSignals}信号 (${perDay}/天), 平均WR=${(avgWR * 100).toFixed(1)}%`);
    for (const r of sessRows.slice(0, 8)) {
      const parts = r.key.split('|');
      console.log(`   ${parts[0].padEnd(20)} ${parts[1]} ${parts[2].padEnd(8)} | n=${r.signals} WR=${(r.winRate * 100).toFixed(1)}%`);
    }
  }

  // 整体最优组合推荐
  console.log('\n' + '='.repeat(80));
  console.log('🏆 最优组合推荐 (Top 20 by Expected Return):');
  console.log('='.repeat(80));

  const byExp = rows
    .map((r) => ({ ...r, exp: r.winRate * 0.8 - (1 - r.winRate) }))
    .sort((a, b) => b.exp * b.signals - a.exp * a.signals); // 按期望×频次排序

  for (const r of byExp.slice(0, 20)) {
    const parts = r.key.split('|');
    const perDay = (r.signals / CFG.lookbackDays).toFixed(2);
    console.log(
      `   ${parts[0].padEnd(20)} ${parts[1].padEnd(4)} ${parts[2].padEnd(8)} ${parts[3].padEnd(6)} | n=${String(r.signals).padStart(3)} (${perDay}/天) | WR=${(r.winRate * 100).toFixed(1)}% | Exp=${(r.exp * 100).toFixed(1)}%`
    );
  }

  // 生成最终推荐配置
  console.log('\n' + '='.repeat(80));
  console.log('📋 可直接落地的策略配置 (去重后):');
  console.log('='.repeat(80));

  // 按策略×行情×时段去重，保留最高胜率的阈值
  const uniqueStrategies = new Map<string, typeof byExp[0]>();
  for (const r of byExp) {
    const parts = r.key.split('|');
    const baseStrategy = parts[0].replace(/[0-9.]+/, 'X'); // 归一化阈值
    const uniqueKey = `${baseStrategy}|${parts[1]}|${parts[2]}|${parts[3]}`;
    if (!uniqueStrategies.has(uniqueKey) || r.winRate > uniqueStrategies.get(uniqueKey)!.winRate) {
      uniqueStrategies.set(uniqueKey, r);
    }
  }

  const finalList = Array.from(uniqueStrategies.values())
    .filter((r) => r.winRate >= 0.6)
    .sort((a, b) => b.exp * b.signals - a.exp * a.signals);

  let totalFinalSignals = 0;
  let totalFinalWins = 0;

  for (const r of finalList.slice(0, 30)) {
    const parts = r.key.split('|');
    const perDay = (r.signals / CFG.lookbackDays).toFixed(2);
    console.log(
      `   ${parts[0].padEnd(20)} ${parts[1].padEnd(4)} ${parts[2].padEnd(8)} ${parts[3].padEnd(6)} | n=${String(r.signals).padStart(3)} | WR=${(r.winRate * 100).toFixed(1)}%`
    );
    totalFinalSignals += r.signals;
    totalFinalWins += r.wins;
  }

  const finalWR = totalFinalWins / totalFinalSignals;
  const finalExp = finalWR * 0.8 - (1 - finalWR);
  const finalPerDay = (totalFinalSignals / CFG.lookbackDays).toFixed(1);

  console.log('\n' + '-'.repeat(60));
  console.log(`📈 最终组合 (Top 30): ${totalFinalSignals}信号 (${finalPerDay}/天), WR=${(finalWR * 100).toFixed(1)}%, Exp=${(finalExp * 100).toFixed(1)}%`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
