/**
 * 生产一致版 策略×行情 回测
 * - 行情判定：与 RegimeService 指标法一致（1h 主周期 + 4h 锚 + 分位数阈值 + 3根投票/最短驻留）
 * - 信号周期：5m
 * - 持有：10m(2根) 与 30m(6根)
 */

import ccxt from 'ccxt';
import { RSI, ATR, EMA, BollingerBands } from 'technicalindicators';
// Inline regime config for standalone backtest
const REGIME_CONFIG = {
  method: 'indicator',
  lookbackDaysForQuantile: 45,
  minDwellBars: 3,
  voteWindow: 3,
  highVolPct: 0.8,
  lowVolPct: 0.2,
  trendUpPct: 0.65,
  trendDownPct: 0.35,
  extremeUpPct: 0.9,
  extremeDownPct: 0.1,
  fourHourOpposePct: 0.7,
} as const;

// ---------------- Types ----------------
interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number; }
type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';

// ---------------- Config ----------------
const CFG = {
  symbol: 'BTC/USDT',
  tf5m: '5m',
  tf1h: '1h',
  tf4h: '4h',
  lookbackDays: parseInt(process.env.LOOKBACK_DAYS || '60', 10),
  holdingBars: [2, 6], // 10m, 30m
  cooldownBars: 1,
};

// ---------------- Utils ----------------
function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function fetchTF(exchange: ccxt.binance, symbol: string, tf: string, days: number): Promise<Candle[]> {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const out: Candle[] = [];
  let cursor = since;
  while (true) {
    const batch = await exchange.fetchOHLCV(symbol, tf, cursor, 1500);
    if (!batch.length) break;
    for (const b of batch) {
      out.push({ time: b[0] as number, open: b[1] as number, high: b[2] as number, low: b[3] as number, close: b[4] as number, volume: b[5] as number });
    }
    cursor = batch[batch.length - 1][0] as number + 1;
    if (batch.length < 1500) break;
    await sleep(50);
  }
  return out;
}

function quantile(arr: number[], p: number): number {
  const a = arr.filter(n => Number.isFinite(n)).slice().sort((x, y) => x - y);
  if (!a.length) return 0; const idx = Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p))); return a[idx];
}

function momentumSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period) { out.push(NaN); continue; }
    out.push((closes[i] - closes[i - period]) / closes[i - period]);
  }
  return out;
}

function kerSeries(closes: number[], period: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period) { out.push(NaN); continue; }
    const change = Math.abs(closes[i] - closes[i - period]);
    let vol = 0; for (let j = i - period + 1; j <= i; j++) vol += Math.abs(closes[j] - closes[j - 1]);
    out.push(vol === 0 ? 0 : change / vol);
  }
  return out;
}

// 生产一致版：1h + 4h 行情路径
function classifyRegime1h(klines1h: Candle[], klines4h: Candle[]): MarketRegime[] {
  const closes = klines1h.map(k => k.close);
  const highs = klines1h.map(k => k.high);
  const lows = klines1h.map(k => k.low);
  const m20 = momentumSeries(closes, 20);
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const ema50 = EMA.calculate({ values: closes, period: 50 });
  const ker = kerSeries(closes, 20);
  const atr14 = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const rATR = atr14.map((a, i) => a / closes[i + (closes.length - atr14.length)]);
  const bb = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbw = bb.map(x => (x.upper - x.lower) / (x.middle || 1));
  const off = {
    ema20: closes.length - ema20.length,
    ema50: closes.length - ema50.length,
    ker: closes.length - ker.length,
    rATR: closes.length - rATR.length,
    bbw: closes.length - bbw.length,
  };
  // 阈值（分位数）
  const thr = {
    m20_up: quantile(m20, REGIME_CONFIG.trendUpPct),
    m20_down: quantile(m20, REGIME_CONFIG.trendDownPct),
    ker_trend: quantile(ker, REGIME_CONFIG.trendUpPct),
    ratr_high: quantile(rATR, REGIME_CONFIG.highVolPct),
    bbw_high: quantile(bbw, REGIME_CONFIG.highVolPct),
    m20_ext_up: quantile(m20, REGIME_CONFIG.extremeUpPct),
    m20_ext_down: quantile(m20, REGIME_CONFIG.extremeDownPct),
  } as const;

  // 4h 动量
  const closes4 = klines4h.map(k => k.close);
  const m20_4h = momentumSeries(closes4, 20);
  const thrOppose = quantile(m20_4h.map(Math.abs), REGIME_CONFIG.fourHourOpposePct);

  const regimes: MarketRegime[] = new Array(klines1h.length).fill('SIDEWAYS');
  let prev: MarketRegime = 'SIDEWAYS';
  let dwell = 0;
  for (let i = 0; i < klines1h.length; i++) {
    const m = m20[i];
    const e20 = i >= off.ema20 ? ema20[i - off.ema20] : NaN;
    const e50 = i >= off.ema50 ? ema50[i - off.ema50] : NaN;
    const k = i >= off.ker ? ker[i - off.ker] : NaN;
    const r = i >= off.rATR ? rATR[i - off.rATR] : NaN;
    const b = i >= off.bbw ? bbw[i - off.bbw] : NaN;

    let cand: MarketRegime = 'SIDEWAYS';
    const bull = m >= thr.m20_up && e20 > e50 && k >= thr.ker_trend;
    const bear = m <= thr.m20_down && e20 < e50 && k >= thr.ker_trend;
    if (bull) cand = 'BULLISH'; else if (bear) cand = 'BEARISH';

    const volHigh = (r >= thr.ratr_high) || (b >= thr.bbw_high);

    // 4h 反向降级
    // 找到覆盖当前1h的4h索引（最靠近且不晚于当前）
    let idx4 = 0; while (idx4 + 1 < klines4h.length && klines4h[idx4 + 1].time <= klines1h[i].time) idx4++;
    const m4 = m20_4h[idx4] ?? 0;
    if (cand === 'BULLISH' && m4 < 0 && Math.abs(m4) >= thrOppose && m < thr.m20_ext_up) cand = 'SIDEWAYS';
    if (cand === 'BEARISH' && m4 > 0 && Math.abs(m4) >= thrOppose && m > thr.m20_ext_down) cand = 'SIDEWAYS';

    // 无方向且高波动 => VOLATILE
    if (cand === 'SIDEWAYS' && volHigh) cand = 'VOLATILE';

    // 最近3根投票
    let votes = { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0 as any, VOLATILE: 0 } as Record<MarketRegime, number>;
    for (let k2 = Math.max(0, i - 2); k2 <= i; k2++) {
      // 简化：直接用 cand 逻辑重算投票（避免重复实现）
      const m_ = m20[k2];
      const e20_ = k2 >= off.ema20 ? ema20[k2 - off.ema20] : NaN;
      const e50_ = k2 >= off.ema50 ? ema50[k2 - off.ema50] : NaN;
      const ker_ = k2 >= off.ker ? ker[k2 - off.ker] : NaN;
      const r_ = k2 >= off.rATR ? rATR[k2 - off.rATR] : NaN;
      const b_ = k2 >= off.bbw ? bbw[k2 - off.bbw] : NaN;
      let c: MarketRegime = 'SIDEWAYS';
      const bull_ = m_ >= thr.m20_up && e20_ > e50_ && ker_ >= thr.ker_trend;
      const bear_ = m_ <= thr.m20_down && e20_ < e50_ && ker_ >= thr.ker_trend;
      if (bull_) c = 'BULLISH'; else if (bear_) c = 'BEARISH';
      const volH_ = (r_ >= thr.ratr_high) || (b_ >= thr.bbw_high);
      if (c === 'SIDEWAYS' && volH_) c = 'VOLATILE';
      votes[c]++;
    }
    let voted: MarketRegime = Object.entries(votes).sort((a,b)=>b[1]-a[1])[0][0] as MarketRegime;

    // 最短驻留 + 至少2/3票
    if (voted !== prev && votes[voted] < 2) voted = prev;
    if (voted !== prev && dwell < REGIME_CONFIG.minDwellBars) {
      voted = prev;
      dwell++;
    } else {
      dwell = 1; // 当前计为1
    }

    regimes[i] = voted;
    prev = voted;
  }
  return regimes;
}

function sessionOf(ts: number): 'asia'|'europe'|'us'|'late' {
  const h = new Date(ts).getUTCHours();
  if (h >= 0 && h < 8) return 'asia';
  if (h >= 8 && h < 14) return 'europe';
  if (h >= 14 && h < 21) return 'us';
  return 'late';
}

// 生成信号（与 backtest-regime.ts 基本一致）
function generateSignals(c5: Candle[], regimes5m: MarketRegime[], holdBars: number) {
  const closes = c5.map(c=>c.close); const highs=c5.map(c=>c.high); const lows=c5.map(c=>c.low);
  const rsiValues = RSI.calculate({ values: closes, period: 14 }); const rsiOff = closes.length - rsiValues.length;
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 }); const atrOff = closes.length - atrValues.length;

  type Sig = { time:number; price:number; direction:'long'|'short'; strategy:string; session:string; regime:MarketRegime; exitPrice:number; win:boolean };
  const sigs: Sig[] = []; let lastIdx = -CFG.cooldownBars - 1;

  for (let i = 30; i < c5.length - holdBars; i++) {
    if (i - lastIdx < CFG.cooldownBars) continue;
    const candle = c5[i]; const session = sessionOf(candle.time);
    if (session === 'asia') continue; // 跳过亚盘
    const regime = regimes5m[i];

    const price10Ago = c5[i - 10]?.close || candle.close; const mom10 = ((candle.close - price10Ago)/price10Ago)*100;
    const rsiIdx = i - rsiOff; const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50; const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx-1] : 50;
    const atrIdx = i - atrOff; const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0; const atrPrev = atrIdx > 0 ? atrValues[atrIdx-1] : atr; const atrSpike = atr > atrPrev * 1.2;
    const price5Ago = c5[i - 5]?.close || candle.close; const mom5 = ((candle.close - price5Ago)/price5Ago)*100;

    let direction: 'long'|'short'|null = null; let strat='';
    if (mom10 > 0.9) { direction='short'; strat='超涨回调'; }
    else if (session==='us' && mom10 > 0.7) { direction='short'; strat='美盘超涨'; }
    else if (session==='late' && mom10 < -0.4) { direction='long'; strat='晚间下跌'; }
    else if (atrSpike && mom5 < -0.3) { direction='long'; strat='波动反弹'; }
    else if (rsi > 35 && rsiPrev < 30) { direction='short'; strat='RSI反弹空'; }
    else if (mom5 > 0.5) { direction='long'; strat='短期追多'; }
    else if (rsi > 70) { direction='short'; strat='RSI超买'; }
    else if (rsi < 30 && (session==='us' || session==='late')) { direction='long'; strat='RSI超卖'; }
    else if (session==='europe' && mom10 > 0.8) { direction='short'; strat='欧盘超涨'; }
    else if (session==='late' && rsi > 70) { direction='short'; strat='晚间RSI高'; }

    if (direction) {
      const exit = c5[i + holdBars].close; const pnl = direction==='long' ? exit - candle.close : candle.close - exit;
      sigs.push({ time: candle.time, price: candle.close, direction, strategy: strat, session, regime, exitPrice: exit, win: pnl > 0 });
      lastIdx = i;
    }
  }
  return sigs;
}

function analyze(signals: ReturnType<typeof generateSignals>) {
  const regimes: MarketRegime[] = ['BULLISH','BEARISH','SIDEWAYS','VOLATILE'];
  const all = signals.length; if (!all) { console.log('⚠️ 无信号'); return; }
  console.log(`\n📈 行情分布:`); for (const r of regimes){ const c = signals.filter(s=>s.regime===r).length; console.log(`   ${r}: ${c}个 (${(c/all*100).toFixed(1)}%)`); }
  const strategies = [...new Set(signals.map(s=>s.strategy))];
  console.log('\n'+'='.repeat(80)); console.log('🎯 策略×行情 胜率矩阵 (信号>=5)'); console.log('='.repeat(80));
  console.log(''); console.log('策略'.padEnd(12)+regimes.map(r=>r.padStart(12)).join('')+'    最佳行情'); console.log('-'.repeat(80));

  const bestCombos: Array<{strategy:string; regime:MarketRegime; count:number; winRate:number}> = [];
  for (const strat of strategies){
    const row: string[] = [strat.padEnd(12)]; let best:MarketRegime='SIDEWAYS'; let bestRate=0;
    for (const r of regimes){ const g=signals.filter(s=>s.strategy===strat && s.regime===r); if (g.length>=5){ const wr = (g.filter(s=>s.win).length/g.length*100); const emoji = wr>=70?'🌟':wr>=60?'✅':wr>=55.56?'':'❌'; row.push(`${emoji}${wr.toFixed(0)}%(${g.length})`.padStart(12)); if (wr>bestRate){bestRate=wr; best=r;} if (wr>=65) bestCombos.push({strategy:strat, regime:r, count:g.length, winRate:wr}); } else { row.push('-'.padStart(12)); } }
    row.push(`   ${best}`); console.log(row.join(''));
  }
  console.log('\n'+'='.repeat(80)); console.log('🌟 高胜率组合 (>65%):'); console.log('='.repeat(80));
  bestCombos.sort((a,b)=>b.winRate-a.winRate); for (const c of bestCombos){ const exp=(c.winRate/100)*0.8-(1-c.winRate/100); console.log(`   🎯 ${c.strategy} + ${c.regime}: ${c.count}个, 胜率${c.winRate.toFixed(1)}%, 期望${(exp*100).toFixed(1)}%`); }
  if (bestCombos.length){ const pick = signals.filter(s=>bestCombos.some(c=>c.strategy===s.strategy && c.regime===s.regime)); const wr=(pick.filter(s=>s.win).length/pick.length*100); const exp=(wr/100)*0.8-(1-wr/100); console.log(`\n📈 只交易高胜率组合:`); console.log(`   组合数: ${bestCombos.length}个`); console.log(`   信号数: ${pick.length}个`); console.log(`   综合胜率: ${wr.toFixed(1)}%`); console.log(`   期望收益: ${(exp*100).toFixed(1)}%`); }
}

async function main(){
  console.log('🚀 生产一致版 策略×行情 回测');
  console.log(`标的: ${CFG.symbol} | 回看: ${CFG.lookbackDays}天 | 持有: 10m/30m (2/6 bar)`);
  const exchange = new ccxt.binance({ enableRateLimit: true, options: { defaultType: 'future' } });
  console.log('\n📥 获取 5m/1h/4h 数据...');
  const [c5, c1, c4] = await Promise.all([
    fetchTF(exchange, CFG.symbol, CFG.tf5m, CFG.lookbackDays),
    fetchTF(exchange, CFG.symbol, CFG.tf1h, CFG.lookbackDays + 5),
    fetchTF(exchange, CFG.symbol, CFG.tf4h, CFG.lookbackDays + 20),
  ]);
  console.log(`   5m: ${c5.length} | 1h: ${c1.length} | 4h: ${c4.length}`);

  console.log('\n🧭 计算 1h 行情序列 (生产口径)...');
  const regimes1h = classifyRegime1h(c1, c4);

  // 将 1h 行情映射到 5m
  console.log('🧭 映射到 5m...');
  let idx1 = 0; const regimes5m: MarketRegime[] = new Array(c5.length).fill('SIDEWAYS');
  for (let i = 0; i < c5.length; i++) {
    while (idx1 + 1 < c1.length && c1[idx1 + 1].time <= c5[i].time) idx1++;
    regimes5m[i] = regimes1h[idx1] || 'SIDEWAYS';
  }

  for (const bars of CFG.holdingBars){
    console.log('\n' + '='.repeat(80));
    console.log(`⏱️ 持有: ${bars===2?'10m':'30m'} (${bars} 根5m)`);
    const sigs = generateSignals(c5, regimes5m, bars);
    console.log(`✅ 生成 ${sigs.length} 个信号`);
    analyze(sigs);
  }
}

main().catch(err => { console.error(err); });
