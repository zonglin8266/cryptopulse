/**
 * ETH 策略因子网格回测 (3个月)
 * 
 * 使用与服务器 RegimeService 完全一致的行情判断逻辑
 * 测试所有因子 × 行情 × 时段 的组合
 * 
 * 输出胜率 >= 66% 且信号数 >= 20 的最优组合
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR, MACD } from 'technicalindicators';

// ============================================================
// 类型定义
// ============================================================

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

interface ComboStat {
  signals: number;
  wins: number;
}

// ============================================================
// 配置 (与 REGIME_CONFIG 一致)
// ============================================================

const CFG = {
  symbol: 'ETH/USDT',
  lookbackDays: 90,  // 3个月
  holdBars: 2,       // 10m = 2×5m
  minSignals: 15,    // 最小信号数
  minWinRate: 64,    // 最低胜率
};

// 与服务器 regime.ts 一致的配置
const REGIME_CONFIG = {
  lookbackDaysForQuantile: 14,
  minDwellBars: 2,
  voteWindow: 3,
  highVolPct: 0.75,
  trendUpPct: 0.55,
  trendDownPct: 0.45,
  extremeUpPct: 0.85,
  extremeDownPct: 0.15,
  fourHourOpposePct: 0.6,
};

// ============================================================
// 因子定义
// ============================================================

// 单因子类型
const FACTORS = {
  // RSI 类
  rsi_overbought: (ctx: any) => ctx.rsi > 70,
  rsi_oversold: (ctx: any) => ctx.rsi < 30,
  rsi_high: (ctx: any) => ctx.rsi >= 65 && ctx.rsi <= 70,
  rsi_low: (ctx: any) => ctx.rsi >= 30 && ctx.rsi <= 35,
  rsi_recovering: (ctx: any) => ctx.rsi >= 30 && ctx.rsi <= 40 && ctx.rsiPrev < ctx.rsi,
  
  // 动量类
  mom3_pos: (ctx: any) => ctx.mom3 > 0.3,
  mom3_neg: (ctx: any) => ctx.mom3 < -0.3,
  mom5_pos: (ctx: any) => ctx.mom5 > 0.3,
  mom5_neg: (ctx: any) => ctx.mom5 < -0.3,
  mom5_strong_pos: (ctx: any) => ctx.mom5 > 0.5,
  mom5_deep_neg: (ctx: any) => ctx.mom5 < -0.5,
  mom10_pos: (ctx: any) => ctx.mom10 > 0.5,
  mom10_neg: (ctx: any) => ctx.mom10 < -0.5,
  mom10_deep_neg: (ctx: any) => ctx.mom10 < -1.0,
  
  // EMA 类
  above_ema20: (ctx: any) => ctx.price > ctx.ema20,
  below_ema20: (ctx: any) => ctx.price < ctx.ema20,
  deep_above_ema20: (ctx: any) => ctx.emaDeviation > 0.5,
  deep_below_ema20: (ctx: any) => ctx.emaDeviation < -0.5,
  
  // BB 类
  bb_touch_upper: (ctx: any) => ctx.price >= ctx.bbUpper * 0.998,
  bb_touch_lower: (ctx: any) => ctx.price <= ctx.bbLower * 1.002,
  bb_above_upper: (ctx: any) => ctx.price > ctx.bbUpper,
  bb_below_lower: (ctx: any) => ctx.price < ctx.bbLower,
  bb_squeeze: (ctx: any) => ctx.bbWidth < 2,
  
  // 成交量类
  high_vol: (ctx: any) => ctx.volRatio > 1.5,
  low_vol: (ctx: any) => ctx.volRatio < 0.6,
  vol_spike_up: (ctx: any) => ctx.volRatio > 1.5 && ctx.isBullish,
  vol_spike_down: (ctx: any) => ctx.volRatio > 1.5 && ctx.isBearish,
  
  // K线形态
  doji: (ctx: any) => ctx.isDoji,
  hammer: (ctx: any) => ctx.isHammer,
  shooting_star: (ctx: any) => ctx.isShootingStar,
  bullish: (ctx: any) => ctx.isBullish,
  bearish: (ctx: any) => ctx.isBearish,
  
  // 趋势类
  uptrend: (ctx: any) => ctx.mom10 > 0.3,
  downtrend: (ctx: any) => ctx.mom10 < -0.3,
  
  // MACD 类
  macd_hist_up: (ctx: any) => ctx.macdHist > ctx.macdHistPrev,
  macd_hist_down: (ctx: any) => ctx.macdHist < ctx.macdHistPrev,
};

// 因子组合模板 (按方向分类)
const FACTOR_COMBOS: Array<{
  name: string;
  factors: string[];
  direction: Direction;
}> = [
  // ===== 做多组合 =====
  // RSI 回升类
  { name: 'RSI回升', factors: ['rsi_recovering'], direction: 'CALL' },
  { name: 'RSI回升+BB下轨', factors: ['rsi_recovering', 'bb_touch_lower'], direction: 'CALL' },
  { name: 'RSI回升+放量跌', factors: ['rsi_recovering', 'vol_spike_down'], direction: 'CALL' },
  { name: 'RSI回升+动量跌', factors: ['rsi_recovering', 'mom5_neg'], direction: 'CALL' },
  { name: 'RSI回升+EMA下', factors: ['rsi_recovering', 'below_ema20'], direction: 'CALL' },
  { name: 'RSI回升+下跌趋势', factors: ['rsi_recovering', 'downtrend'], direction: 'CALL' },
  
  // BB 下轨类
  { name: 'BB下轨', factors: ['bb_touch_lower'], direction: 'CALL' },
  { name: 'BB下轨+动量跌', factors: ['bb_touch_lower', 'mom5_neg'], direction: 'CALL' },
  { name: 'BB下轨+深度跌', factors: ['bb_touch_lower', 'mom5_deep_neg'], direction: 'CALL' },
  { name: 'BB下轨+EMA下', factors: ['bb_touch_lower', 'below_ema20'], direction: 'CALL' },
  { name: 'BB下轨+深EMA下', factors: ['bb_touch_lower', 'deep_below_ema20'], direction: 'CALL' },
  { name: 'BB下轨+下跌趋势', factors: ['bb_touch_lower', 'downtrend'], direction: 'CALL' },
  { name: 'BB下轨+10期跌', factors: ['bb_touch_lower', 'mom10_neg'], direction: 'CALL' },
  { name: 'BB下轨+MACD上升', factors: ['bb_touch_lower', 'macd_hist_up'], direction: 'CALL' },
  { name: 'BB下轨下+深度跌', factors: ['bb_below_lower', 'mom5_deep_neg'], direction: 'CALL' },
  
  // EMA 下方类
  { name: 'EMA下+动量跌', factors: ['below_ema20', 'mom5_neg'], direction: 'CALL' },
  { name: 'EMA下+下跌趋势', factors: ['below_ema20', 'downtrend'], direction: 'CALL' },
  { name: 'EMA下+锤子线', factors: ['below_ema20', 'hammer'], direction: 'CALL' },
  { name: '深EMA下+BB下轨', factors: ['deep_below_ema20', 'bb_touch_lower'], direction: 'CALL' },
  
  // 动量反转类
  { name: '深跌+缩量', factors: ['mom10_deep_neg', 'low_vol'], direction: 'CALL' },
  { name: '动量跌+放量', factors: ['mom5_deep_neg', 'vol_spike_down'], direction: 'CALL' },
  { name: '动量跌+Doji', factors: ['mom5_neg', 'doji'], direction: 'CALL' },
  
  // ===== 做空组合 =====
  // BB 上轨类
  { name: 'BB上轨', factors: ['bb_touch_upper'], direction: 'PUT' },
  { name: 'BB上轨+上涨趋势', factors: ['bb_touch_upper', 'uptrend'], direction: 'PUT' },
  { name: 'BB上轨+放量涨+Doji', factors: ['bb_touch_upper', 'vol_spike_up', 'doji'], direction: 'PUT' },
  { name: 'BB上轨上', factors: ['bb_above_upper'], direction: 'PUT' },
  { name: 'BB上轨上+上涨趋势', factors: ['bb_above_upper', 'uptrend'], direction: 'PUT' },
  
  // Doji 反转类
  { name: 'Doji+上涨趋势', factors: ['doji', 'uptrend'], direction: 'PUT' },
  { name: 'Doji+动量涨', factors: ['doji', 'mom5_pos'], direction: 'PUT' },
  { name: 'Doji+强动量涨', factors: ['doji', 'mom5_strong_pos'], direction: 'PUT' },
  { name: 'Doji+10期动量涨', factors: ['doji', 'mom10_pos'], direction: 'PUT' },
  { name: 'Doji+深EMA上', factors: ['doji', 'deep_above_ema20'], direction: 'PUT' },
  { name: 'Doji+深EMA上+上涨趋势', factors: ['doji', 'deep_above_ema20', 'uptrend'], direction: 'PUT' },
  
  // RSI 超买类
  { name: 'RSI超买+BB上轨+Doji', factors: ['rsi_overbought', 'bb_touch_upper', 'doji'], direction: 'PUT' },
  { name: 'RSI超买+Doji', factors: ['rsi_overbought', 'doji'], direction: 'PUT' },
  
  // 动量过热类
  { name: '动量涨+上涨趋势', factors: ['mom5_pos', 'uptrend'], direction: 'PUT' },
  { name: '强动量涨+射击星', factors: ['mom5_strong_pos', 'shooting_star'], direction: 'PUT' },
  
  // EMA 偏离类
  { name: '深EMA上+上涨趋势', factors: ['deep_above_ema20', 'uptrend'], direction: 'PUT' },
];

// ============================================================
// 工具函数
// ============================================================

function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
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
    await sleep(50);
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

// ============================================================
// 行情判断 (与服务器 RegimeService.analyzeRegimeIndicator 一致)
// ============================================================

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

  // 分位数阈值
  const thr = {
    m20_up: quantile(m20, REGIME_CONFIG.trendUpPct),
    m20_down: quantile(m20, REGIME_CONFIG.trendDownPct),
    ker_trend: quantile(ker, REGIME_CONFIG.trendUpPct),
    ratr_high: quantile(rATR, REGIME_CONFIG.highVolPct),
    bbw_high: quantile(bbw, REGIME_CONFIG.highVolPct),
    m20_ext_up: quantile(m20, REGIME_CONFIG.extremeUpPct),
    m20_ext_down: quantile(m20, REGIME_CONFIG.extremeDownPct),
  };

  // 4h 动量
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

    // 趋势判定
    let candidate: Regime = 'SIDEWAYS';
    const bullCond = m >= thr.m20_up && e20 > e50 && k >= thr.ker_trend;
    const bearCond = m <= thr.m20_down && e20 < e50 && k >= thr.ker_trend;
    if (bullCond) candidate = 'BULLISH';
    else if (bearCond) candidate = 'BEARISH';

    // 波动判定
    const volHigh = (r >= thr.ratr_high) || (b >= thr.bbw_high);

    // 4h 反向降级
    let idx4 = 0;
    while (idx4 + 1 < c4h.length && c4h[idx4 + 1].time <= c1h[i].time) idx4++;
    const m4 = m20_4h[idx4] ?? 0;
    if (candidate === 'BULLISH' && m4 < 0 && Math.abs(m4) >= thrOppose && m < thr.m20_ext_up) {
      candidate = 'SIDEWAYS';
    } else if (candidate === 'BEARISH' && m4 > 0 && Math.abs(m4) >= thrOppose && m > thr.m20_ext_down) {
      candidate = 'SIDEWAYS';
    }

    // 高波动且无方向 → VOLATILE
    if (volHigh && candidate === 'SIDEWAYS') {
      candidate = 'VOLATILE';
    }

    // 最近3根投票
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

    // 最短驻留
    if (voted !== prev && votes[voted] < 2) {
      voted = prev;
    }
    if (voted !== prev && dwell < REGIME_CONFIG.minDwellBars) {
      voted = prev;
      dwell++;
    } else {
      dwell = 1;
    }

    // 最终高波动检查
    if (volHigh && voted === 'SIDEWAYS') voted = 'VOLATILE';

    out[i] = voted;
    prev = voted;
  }

  return out;
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log('🚀 ETH 策略因子网格回测 (3个月)');
  console.log(`配置: symbol=${CFG.symbol}, days=${CFG.lookbackDays}, minSignals=${CFG.minSignals}, minWinRate=${CFG.minWinRate}%`);
  console.log('');

  const ex = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  // 获取数据
  console.log('📥 获取历史数据...');
  const [c5m, c1h, c4h] = await Promise.all([
    fetchTF(ex, CFG.symbol, '5m', CFG.lookbackDays + 2),
    fetchTF(ex, CFG.symbol, '1h', CFG.lookbackDays + 30),
    fetchTF(ex, CFG.symbol, '4h', CFG.lookbackDays + 60),
  ]);
  console.log(`   5m: ${c5m.length} 根, 1h: ${c1h.length} 根, 4h: ${c4h.length} 根`);
  console.log('');

  // 计算 1h 行情序列
  console.log('🔄 计算行情序列...');
  const regime1h = classifyRegime1h(c1h, c4h);
  
  // 映射到 5m
  let i1h = 0;
  const regime5m: Regime[] = new Array(c5m.length).fill('SIDEWAYS');
  for (let i = 0; i < c5m.length; i++) {
    while (i1h + 1 < c1h.length && c1h[i1h + 1].time <= c5m[i].time) i1h++;
    regime5m[i] = regime1h[i1h] || 'SIDEWAYS';
  }

  // 行情分布统计
  const regimeDist: Record<Regime, number> = { BULLISH: 0, BEARISH: 0, SIDEWAYS: 0, VOLATILE: 0 };
  regime5m.forEach(r => regimeDist[r]++);
  console.log('行情分布:');
  for (const [r, n] of Object.entries(regimeDist)) {
    console.log(`  ${r}: ${n} (${(n / regime5m.length * 100).toFixed(1)}%)`);
  }
  console.log('');

  // 计算 5m 指标
  console.log('📊 计算技术指标...');
  const closes = c5m.map(x => x.close);
  const highs = c5m.map(x => x.high);
  const lows = c5m.map(x => x.low);
  const volumes = c5m.map(x => x.volume);

  const rsiArr = RSI.calculate({ values: closes, period: 14 });
  const ema20Arr = EMA.calculate({ values: closes, period: 20 });
  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const macdArr = MACD.calculate({ values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 });

  const rsiOff = closes.length - rsiArr.length;
  const ema20Off = closes.length - ema20Arr.length;
  const bbOff = closes.length - bbArr.length;
  const macdOff = closes.length - macdArr.length;

  // 成交量均值 (20期)
  const volMa: number[] = [];
  for (let i = 0; i < volumes.length; i++) {
    if (i < 20) { volMa.push(volumes[i]); continue; }
    let sum = 0;
    for (let j = i - 19; j <= i; j++) sum += volumes[j];
    volMa.push(sum / 20);
  }

  console.log('✅ 指标计算完成');
  console.log('');

  // 统计容器
  const stats = new Map<string, ComboStat>();

  function addStat(key: string, win: boolean) {
    const s = stats.get(key) || { signals: 0, wins: 0 };
    s.signals++;
    if (win) s.wins++;
    stats.set(key, s);
  }

  // 遍历所有 K线
  console.log('🔍 回测中...');
  const startTs = Date.now() - CFG.lookbackDays * 24 * 60 * 60 * 1000;

  for (let i = 50; i < c5m.length - CFG.holdBars; i++) {
    if (c5m[i].time < startTs) continue;

    const candle = c5m[i];
    const price = candle.close;
    const session = sessionOf(candle.time);
    const regime = regime5m[i];

    // 计算上下文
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
    const bbWidth = ((bb.upper - bb.lower) / bb.middle) * 100;

    const macdIdx = i - macdOff;
    const macdHist = macdIdx >= 0 ? (macdArr[macdIdx].histogram ?? 0) : 0;
    const macdHistPrev = macdIdx > 0 ? (macdArr[macdIdx - 1].histogram ?? 0) : macdHist;

    const volRatio = volMa[i] > 0 ? candle.volume / volMa[i] : 1;

    // 动量
    const mom3 = i >= 3 ? ((price - c5m[i - 3].close) / c5m[i - 3].close) * 100 : 0;
    const mom5 = i >= 5 ? ((price - c5m[i - 5].close) / c5m[i - 5].close) * 100 : 0;
    const mom10 = i >= 10 ? ((price - c5m[i - 10].close) / c5m[i - 10].close) * 100 : 0;

    // K线形态
    const body = Math.abs(candle.close - candle.open);
    const wick = candle.high - candle.low;
    const isDoji = body < wick * 0.1;
    const isBullish = candle.close > candle.open;
    const isBearish = candle.close < candle.open;
    const lowerWick = Math.min(candle.open, candle.close) - candle.low;
    const upperWick = candle.high - Math.max(candle.open, candle.close);
    const isHammer = lowerWick > body * 2 && upperWick < body * 0.5;
    const isShootingStar = upperWick > body * 2 && lowerWick < body * 0.5;

    // 上下文对象
    const ctx = {
      price, rsi, rsiPrev, ema20, emaDeviation,
      bbUpper, bbLower, bbWidth,
      macdHist, macdHistPrev,
      volRatio, mom3, mom5, mom10,
      isDoji, isBullish, isBearish, isHammer, isShootingStar,
      regime, session,
    };

    // 出场价格
    const exitPrice = c5m[i + CFG.holdBars].close;

    // 测试每个因子组合
    for (const combo of FACTOR_COMBOS) {
      // 检查所有因子是否满足
      let allMatch = true;
      for (const factorName of combo.factors) {
        const fn = FACTORS[factorName as keyof typeof FACTORS];
        if (!fn || !fn(ctx)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;

      // 判定胜负
      let win = false;
      if (combo.direction === 'CALL') {
        win = exitPrice > price;
      } else {
        win = exitPrice < price;
      }

      // 记录统计 (组合 × 行情 × 时段)
      const key = `${combo.name}|${combo.direction}|${regime}|${session}`;
      addStat(key, win);
    }
  }

  // 输出结果
  console.log('');
  console.log('='.repeat(100));
  console.log(`📊 回测结果 (胜率>=${CFG.minWinRate}%, 信号数>=${CFG.minSignals})`);
  console.log('='.repeat(100));

  const rows = Array.from(stats.entries())
    .map(([key, stat]) => ({
      key,
      ...stat,
      winRate: stat.signals > 0 ? (stat.wins / stat.signals) * 100 : 0,
    }))
    .filter(r => r.signals >= CFG.minSignals && r.winRate >= CFG.minWinRate)
    .sort((a, b) => b.winRate - a.winRate);

  console.log(`\n共找到 ${rows.length} 个高胜率组合:\n`);

  // 按胜率分组显示
  const groups = [
    { name: '🏆 顶级 (>=80%)', min: 80, max: 100 },
    { name: '⭐ 高胜率 (75-80%)', min: 75, max: 80 },
    { name: '✅ 优质 (72-75%)', min: 72, max: 75 },
    { name: '📈 稳定 (70-72%)', min: 70, max: 72 },
    { name: '🔹 可靠 (68-70%)', min: 68, max: 70 },
    { name: '📊 合格 (66-68%)', min: 66, max: 68 },
  ];

  for (const group of groups) {
    const groupRows = rows.filter(r => r.winRate >= group.min && r.winRate < group.max);
    if (groupRows.length === 0) continue;

    console.log(`\n${group.name}`);
    console.log('-'.repeat(90));
    console.log('组合名称'.padEnd(30) + '方向'.padEnd(6) + '行情'.padEnd(12) + '时段'.padEnd(8) + '信号数'.padStart(8) + '胜率'.padStart(10));
    console.log('-'.repeat(90));

    for (const r of groupRows) {
      const [name, direction, regime, session] = r.key.split('|');
      console.log(
        name.padEnd(30) +
        direction.padEnd(6) +
        regime.padEnd(12) +
        session.padEnd(8) +
        String(r.signals).padStart(8) +
        `${r.winRate.toFixed(1)}%`.padStart(10)
      );
    }
  }

  // 生成策略配置建议
  console.log('\n');
  console.log('='.repeat(100));
  console.log('📝 策略配置建议 (可直接复制到 eth-strategies.ts)');
  console.log('='.repeat(100));

  const topRows = rows.slice(0, 30);
  for (const r of topRows) {
    const [name, direction, regime, session] = r.key.split('|');
    const regimeFactor = regime === 'BULLISH' ? 'bullish_regime' :
                         regime === 'BEARISH' ? 'bearish_regime' :
                         regime === 'VOLATILE' ? 'volatile' : 'sideways';
    const sessionFactor = `${session}_session`;
    
    console.log(`
  {
    id: 'eth_${name.toLowerCase().replace(/[+\s]/g, '_').replace(/[^a-z0-9_]/g, '')}',
    name: '${name}',
    direction: '${direction === 'CALL' ? 'long' : 'short'}',
    sessions: ['${session}'],
    factors: [/* 原因子 */, '${regimeFactor}', '${sessionFactor}'],
    historicalWinRate: ${r.winRate.toFixed(1)},
    historicalTrades: ${r.signals},
  },`);
  }

  console.log('\n✅ 回测完成');
}

main().catch(e => {
  console.error('❌ 回测失败:', e);
  process.exit(1);
});
