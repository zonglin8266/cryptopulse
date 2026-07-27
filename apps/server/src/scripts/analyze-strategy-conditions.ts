/**
 * 策略成功/失败案例分析
 * 
 * 目标：对每个策略的成功和失败案例进行深度分析
 * 找出什么条件下执行成功率高，什么条件下容易失败
 * 最终生成AI可读的判断指令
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

interface TradeCase {
  strategy: string;
  direction: Direction;
  regime: Regime;
  session: Session;
  win: boolean;
  // 上下文特征
  rsi: number;
  mom3: number;
  mom5: number;
  mom10: number;
  volRatio: number;
  atrRatio: number;  // ATR / price
  bbPosition: number; // %B (0-1)
  cvdTrend: number;   // CVD变化率
  macdHist: number;
  priceVsEma20: number; // (price - ema20) / ema20
  trendStrength: number; // KER
  hour: number;
  dayOfWeek: number;
  // 前序特征
  prev3Trend: number;  // 前3根的趋势
  prev5Trend: number;  // 前5根的趋势
  recentHighVol: boolean; // 最近3根有放量
  recentReversal: boolean; // 最近有反转信号
}

interface StrategyAnalysis {
  strategy: string;
  direction: Direction;
  regime: Regime;
  session: Session;
  totalCases: number;
  winCases: number;
  winRate: number;
  // 成功案例特征均值
  winFeatures: Record<string, number>;
  // 失败案例特征均值
  lossFeatures: Record<string, number>;
  // 关键区分特征
  keyDifferentiators: Array<{
    feature: string;
    winAvg: number;
    lossAvg: number;
    importance: number;
    recommendation: string;
  }>;
}

const CFG = {
  symbol: 'BTC/USDT',
  lookbackDays: 90,
  holdBars: 2,
  minCasesPerStrategy: 20,
};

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
  if (h >= 0 && h < 8) return 'asia';
  return 'late';
}

// 策略定义
interface StrategyDef {
  code: string;
  regime: Regime;
  session: Session;
  direction: Direction;
  check: (ctx: any) => boolean;
}

const STRATEGIES: StrategyDef[] = [
  // 高胜率组
  { code: 'BB_UPPER', regime: 'VOLATILE', session: 'europe', direction: 'PUT', check: c => c.bbUpper && c.price > c.bbUpper },
  { code: 'BB_UPPER', regime: 'BULLISH', session: 'late', direction: 'PUT', check: c => c.bbUpper && c.price > c.bbUpper },
  { code: 'HIGHVOL_UP', regime: 'VOLATILE', session: 'europe', direction: 'PUT', check: c => c.volRatio > 1.5 && c.mom5 > 0.3 },
  { code: 'CVD_STRONG', regime: 'VOLATILE', session: 'asia', direction: 'PUT', check: c => c.cvdStrong },
  { code: 'MOM10_DN', regime: 'BULLISH', session: 'europe', direction: 'CALL', check: c => c.mom10 < -0.7 },
  { code: 'MOM3_DN', regime: 'VOLATILE', session: 'late', direction: 'CALL', check: c => c.mom3 < -0.4 },
  { code: 'MOM5_UP', regime: 'SIDEWAYS', session: 'late', direction: 'PUT', check: c => c.mom5 > 0.5 },
  { code: 'MOM5_DN', regime: 'VOLATILE', session: 'europe', direction: 'CALL', check: c => c.mom5 < -0.6 },
  { code: 'MOM10_UP', regime: 'BEARISH', session: 'asia', direction: 'PUT', check: c => c.mom10 > 1.0 },
  { code: 'RSI_LOW', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', check: c => c.rsi < 25 },
  { code: 'MOM3_DN', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', check: c => c.mom3 < -0.4 },
  { code: 'MOM10_RSI_UP', regime: 'BEARISH', session: 'us', direction: 'PUT', check: c => c.mom10 > 0.7 && c.rsi > 65 },
  // 中高胜率组
  { code: 'HIGHVOL_DN', regime: 'VOLATILE', session: 'europe', direction: 'CALL', check: c => c.volRatio > 1.5 && c.mom5 < -0.3 },
  { code: 'BB_DN_RSI', regime: 'VOLATILE', session: 'europe', direction: 'CALL', check: c => c.bbLower && c.price < c.bbLower && c.rsi < 35 },
  { code: 'CVD_STRONG', regime: 'SIDEWAYS', session: 'us', direction: 'PUT', check: c => c.cvdStrong },
  { code: 'CVD_STRONG', regime: 'SIDEWAYS', session: 'europe', direction: 'PUT', check: c => c.cvdStrong },
  { code: 'BB_LOWER', regime: 'BULLISH', session: 'europe', direction: 'CALL', check: c => c.bbLower && c.price < c.bbLower },
  { code: 'BB_LOWER', regime: 'VOLATILE', session: 'us', direction: 'CALL', check: c => c.bbLower && c.price < c.bbLower },
  { code: 'RSI_HIGH', regime: 'BULLISH', session: 'europe', direction: 'PUT', check: c => c.rsi > 70 },
  { code: 'RSI_HIGH', regime: 'BEARISH', session: 'europe', direction: 'PUT', check: c => c.rsi > 70 },
  { code: 'MACD_NEGUP', regime: 'VOLATILE', session: 'late', direction: 'CALL', check: c => c.macdHist < -50 && c.macdHistUp },
  // 稳定胜率组
  { code: 'MOM10_DN', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', check: c => c.mom10 < -0.7 },
  { code: 'MOM10_UP', regime: 'BEARISH', session: 'us', direction: 'PUT', check: c => c.mom10 > 0.7 },
  { code: 'BB_UP_RSI', regime: 'VOLATILE', session: 'us', direction: 'PUT', check: c => c.bbUpper && c.price > c.bbUpper && c.rsi > 65 },
  { code: 'RSI_HIGH', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', check: c => c.rsi > 70 },
];

async function main() {
  console.log('🔬 策略成功/失败案例深度分析\n');

  const ex = new ccxt.binance({ enableRateLimit: true, options: { defaultType: 'future' } });
  console.log('📥 获取数据...');

  const [c5, c1, c4] = await Promise.all([
    fetchTF(ex, CFG.symbol, '5m', CFG.lookbackDays),
    fetchTF(ex, CFG.symbol, '1h', CFG.lookbackDays + 5),
    fetchTF(ex, CFG.symbol, '4h', CFG.lookbackDays + 20),
  ]);
  console.log(`   5m=${c5.length} 1h=${c1.length} 4h=${c4.length}\n`);

  // 行情分类
  const reg1h = classifyRegime1h(c1, c4);
  let i1 = 0;
  const reg5m: Regime[] = c5.map((k, i) => {
    while (i1 + 1 < c1.length && c1[i1 + 1].time <= k.time) i1++;
    return reg1h[i1] || 'SIDEWAYS';
  });

  // 预计算指标
  const closes = c5.map(x => x.close);
  const highs = c5.map(x => x.high);
  const lows = c5.map(x => x.low);
  const volumes = c5.map(x => x.volume);

  const rsiArr = RSI.calculate({ values: closes, period: 14 });
  const rsiOff = closes.length - rsiArr.length;

  const atrArr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOff = closes.length - atrArr.length;

  const ema20Arr = EMA.calculate({ values: closes, period: 20 });
  const ema20Off = closes.length - ema20Arr.length;

  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOff = closes.length - bbArr.length;

  const macdArr = MACD.calculate({ values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, SimpleMAOscillator: false, SimpleMASignal: false });
  const macdOff = closes.length - macdArr.length;

  const kerArr = kerSeries(closes, 20);

  // 收集所有交易案例
  const allCases: TradeCase[] = [];

  console.log('📊 收集交易案例...');

  for (let i = 30; i < c5.length - CFG.holdBars; i++) {
    const candle = c5[i];
    const sess = sessionOf(candle.time);
    const reg = reg5m[i];

    // 计算上下文
    const rsiIdx = i - rsiOff;
    const rsi = rsiIdx >= 0 ? rsiArr[rsiIdx] : 50;

    const atrIdx = i - atrOff;
    const atr = atrIdx >= 0 ? atrArr[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrArr[atrIdx - 1] : atr;
    const atrRatio = atr / candle.close * 100;

    const ema20Idx = i - ema20Off;
    const ema20 = ema20Idx >= 0 ? ema20Arr[ema20Idx] : candle.close;
    const priceVsEma20 = ((candle.close - ema20) / ema20) * 100;

    const bbIdx = i - bbOff;
    const bb = bbIdx >= 0 ? bbArr[bbIdx] : null;
    const bbPosition = bb ? (candle.close - bb.lower) / (bb.upper - bb.lower) : 0.5;

    const macdIdx = i - macdOff;
    const macd = macdIdx >= 0 ? macdArr[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdArr[macdIdx - 1] : null;
    const macdHist = macd?.histogram || 0;
    const macdHistUp = macd && macdPrev ? (macd.histogram || 0) > (macdPrev.histogram || 0) : false;

    // Volume ratio
    let volSum = 0;
    for (let j = i - 20; j < i; j++) volSum += volumes[j] || 0;
    const avgVol = volSum / 20;
    const volRatio = avgVol > 0 ? volumes[i] / avgVol : 1;

    // CVD
    let cvdCum = 0;
    for (let j = Math.max(0, i - 10); j <= i; j++) {
      const c = c5[j];
      cvdCum += c.close > c.open ? c.volume : c.close < c.open ? -c.volume : 0;
    }
    const cvdStrong = cvdCum > avgVol * 0.5;
    const cvdWeak = cvdCum < -avgVol * 0.5;
    const cvdTrend = cvdCum / avgVol;

    // Momentum
    const mom3 = i >= 3 ? ((closes[i] - closes[i - 3]) / closes[i - 3]) * 100 : 0;
    const mom5 = i >= 5 ? ((closes[i] - closes[i - 5]) / closes[i - 5]) * 100 : 0;
    const mom10 = i >= 10 ? ((closes[i] - closes[i - 10]) / closes[i - 10]) * 100 : 0;

    const trendStrength = kerArr[i] || 0;

    // 时间特征
    const dt = new Date(candle.time);
    const hour = dt.getUTCHours();
    const dayOfWeek = dt.getUTCDay();

    // 前序特征
    const prev3Trend = i >= 3 ? ((c5[i].close - c5[i - 3].close) / c5[i - 3].close) * 100 : 0;
    const prev5Trend = i >= 5 ? ((c5[i].close - c5[i - 5].close) / c5[i - 5].close) * 100 : 0;
    let recentHighVol = false;
    for (let j = i - 3; j <= i; j++) {
      if (j >= 0 && volumes[j] > avgVol * 1.5) recentHighVol = true;
    }
    // 检测反转
    const recentReversal = (mom3 > 0 && mom5 < 0) || (mom3 < 0 && mom5 > 0);

    const exit = c5[i + CFG.holdBars].close;

    const ctx = {
      price: candle.close,
      rsi,
      mom3,
      mom5,
      mom10,
      volRatio,
      atrRatio,
      bbUpper: bb?.upper,
      bbLower: bb?.lower,
      bbPosition,
      cvdStrong,
      cvdWeak,
      cvdTrend,
      macdHist,
      macdHistUp,
      priceVsEma20,
      trendStrength,
    };

    // 检查每个策略
    for (const strat of STRATEGIES) {
      if (strat.regime !== reg || strat.session !== sess) continue;
      if (!strat.check(ctx)) continue;

      const win = strat.direction === 'PUT' 
        ? candle.close > exit 
        : exit > candle.close;

      allCases.push({
        strategy: strat.code,
        direction: strat.direction,
        regime: reg,
        session: sess,
        win,
        rsi,
        mom3,
        mom5,
        mom10,
        volRatio,
        atrRatio,
        bbPosition,
        cvdTrend,
        macdHist,
        priceVsEma20,
        trendStrength,
        hour,
        dayOfWeek,
        prev3Trend,
        prev5Trend,
        recentHighVol,
        recentReversal,
      });
    }
  }

  console.log(`   收集到 ${allCases.length} 个交易案例\n`);

  // 按策略分组分析
  const strategyGroups = new Map<string, TradeCase[]>();
  for (const c of allCases) {
    const key = `${c.strategy}|${c.regime}|${c.session}`;
    if (!strategyGroups.has(key)) strategyGroups.set(key, []);
    strategyGroups.get(key)!.push(c);
  }

  const analyses: StrategyAnalysis[] = [];

  for (const [key, cases] of strategyGroups) {
    if (cases.length < CFG.minCasesPerStrategy) continue;

    const [code, regime, session] = key.split('|') as [string, Regime, Session];
    const winCases = cases.filter(c => c.win);
    const lossCases = cases.filter(c => !c.win);

    // 计算特征均值
    const features = ['rsi', 'mom3', 'mom5', 'mom10', 'volRatio', 'atrRatio', 'bbPosition', 'cvdTrend', 'macdHist', 'priceVsEma20', 'trendStrength', 'hour', 'prev3Trend', 'prev5Trend'];
    
    const calcMean = (arr: TradeCase[], feat: string) => {
      const vals = arr.map(c => (c as any)[feat]).filter(Number.isFinite);
      return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
    };

    const winFeatures: Record<string, number> = {};
    const lossFeatures: Record<string, number> = {};

    for (const f of features) {
      winFeatures[f] = calcMean(winCases, f);
      lossFeatures[f] = calcMean(lossCases, f);
    }

    // 计算布尔特征
    winFeatures['recentHighVol'] = winCases.filter(c => c.recentHighVol).length / winCases.length;
    lossFeatures['recentHighVol'] = lossCases.length ? lossCases.filter(c => c.recentHighVol).length / lossCases.length : 0;
    winFeatures['recentReversal'] = winCases.filter(c => c.recentReversal).length / winCases.length;
    lossFeatures['recentReversal'] = lossCases.length ? lossCases.filter(c => c.recentReversal).length / lossCases.length : 0;

    // 找关键区分特征
    const keyDifferentiators: StrategyAnalysis['keyDifferentiators'] = [];
    
    for (const f of [...features, 'recentHighVol', 'recentReversal']) {
      const wAvg = winFeatures[f];
      const lAvg = lossFeatures[f];
      const diff = Math.abs(wAvg - lAvg);
      const avgMag = (Math.abs(wAvg) + Math.abs(lAvg)) / 2 || 1;
      const importance = diff / avgMag;

      if (importance > 0.1 || diff > 0.2) {
        let recommendation = '';
        if (wAvg > lAvg) {
          recommendation = `${f} 较高时成功率更高 (成功均值=${wAvg.toFixed(2)}, 失败均值=${lAvg.toFixed(2)})`;
        } else {
          recommendation = `${f} 较低时成功率更高 (成功均值=${wAvg.toFixed(2)}, 失败均值=${lAvg.toFixed(2)})`;
        }
        keyDifferentiators.push({ feature: f, winAvg: wAvg, lossAvg: lAvg, importance, recommendation });
      }
    }

    keyDifferentiators.sort((a, b) => b.importance - a.importance);

    analyses.push({
      strategy: code,
      direction: cases[0].direction,
      regime: regime as Regime,
      session: session as Session,
      totalCases: cases.length,
      winCases: winCases.length,
      winRate: winCases.length / cases.length,
      winFeatures,
      lossFeatures,
      keyDifferentiators: keyDifferentiators.slice(0, 5),
    });
  }

  analyses.sort((a, b) => b.winRate - a.winRate);

  // 输出分析结果
  console.log('='.repeat(100));
  console.log('📊 策略成功/失败案例分析报告');
  console.log('='.repeat(100));

  for (const a of analyses) {
    console.log(`\n${'─'.repeat(80)}`);
    console.log(`🎯 ${a.strategy} | ${a.direction} | ${a.regime} | ${a.session}`);
    console.log(`   总计: ${a.totalCases}次, 胜: ${a.winCases}次, 胜率: ${(a.winRate * 100).toFixed(1)}%`);
    console.log(`   关键区分特征:`);
    for (const kd of a.keyDifferentiators) {
      console.log(`     • ${kd.recommendation}`);
    }
  }

  // 生成 AI 判断指令
  console.log('\n\n' + '='.repeat(100));
  console.log('🤖 AI 判断指令（可直接复制使用）');
  console.log('='.repeat(100));
  
  const aiInstructions = generateAIInstructions(analyses);
  console.log(aiInstructions);

  // 保存到文件
  const outputPath = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/server/src/config/ai-strategy-instructions.md';
  const fs = await import('fs');
  fs.writeFileSync(outputPath, aiInstructions);
  console.log(`\n✅ AI指令已保存到: ${outputPath}`);
}

function generateAIInstructions(analyses: StrategyAnalysis[]): string {
  let md = `# CryptoPulse 10分钟二元期权策略判断指令

> 基于90天历史数据回测，分析${analyses.length}个策略的成功/失败案例特征
> 生成时间: ${new Date().toISOString()}

## 使用说明

当收到交易信号时，按以下规则判断是否执行：

1. **首先确认行情(Regime)和时段(Session)匹配**
2. **检查策略触发条件**
3. **验证增强条件（提升胜率的关键特征）**
4. **检查排除条件（降低胜率的风险因素）**

---

## 策略规则详解

`;

  for (const a of analyses) {
    const winPct = (a.winRate * 100).toFixed(1);
    const emoji = a.winRate >= 0.7 ? '🌟' : a.winRate >= 0.65 ? '✅' : '⭐';
    
    md += `### ${emoji} ${a.strategy} (${a.direction}) - ${a.regime} + ${a.session}
**基础胜率**: ${winPct}% (${a.totalCases}次交易)

**触发条件**:
- 行情: ${a.regime}
- 时段: ${a.session === 'us' ? '美盘 (UTC 14:00-21:00 / 北京 22:00-05:00)' : a.session === 'europe' ? '欧盘 (UTC 08:00-14:00 / 北京 16:00-22:00)' : a.session === 'asia' ? '亚盘 (UTC 00:00-08:00 / 北京 08:00-16:00)' : '晚盘 (UTC 21:00-24:00 / 北京 05:00-08:00)'}
- 方向: ${a.direction === 'PUT' ? '做空 (预期下跌)' : '做多 (预期上涨)'}

`;

    // 增强条件
    const goodConditions = a.keyDifferentiators.filter(kd => 
      (kd.winAvg > kd.lossAvg && kd.importance > 0.15) ||
      (kd.winAvg < kd.lossAvg && kd.importance > 0.15)
    );

    if (goodConditions.length > 0) {
      md += `**✅ 增强条件 (满足越多越好)**:\n`;
      for (const kd of goodConditions.slice(0, 4)) {
        const feat = kd.feature;
        const dir = kd.winAvg > kd.lossAvg ? '>' : '<';
        const threshold = ((kd.winAvg + kd.lossAvg) / 2).toFixed(2);
        
        let desc = '';
        switch (feat) {
          case 'rsi': desc = `RSI ${dir} ${threshold}`; break;
          case 'mom3': desc = `3根动量 ${dir} ${threshold}%`; break;
          case 'mom5': desc = `5根动量 ${dir} ${threshold}%`; break;
          case 'mom10': desc = `10根动量 ${dir} ${threshold}%`; break;
          case 'volRatio': desc = `成交量比 ${dir} ${threshold}`; break;
          case 'atrRatio': desc = `ATR波动率 ${dir} ${threshold}%`; break;
          case 'bbPosition': desc = `布林带位置 ${dir} ${threshold}`; break;
          case 'cvdTrend': desc = `CVD趋势 ${dir} ${threshold}`; break;
          case 'priceVsEma20': desc = `价格相对EMA20 ${dir} ${threshold}%`; break;
          case 'trendStrength': desc = `趋势强度(KER) ${dir} ${threshold}`; break;
          case 'recentHighVol': desc = kd.winAvg > kd.lossAvg ? '近期有放量' : '近期无放量'; break;
          case 'recentReversal': desc = kd.winAvg > kd.lossAvg ? '近期有反转信号' : '近期无反转信号'; break;
          case 'prev3Trend': desc = `前3根趋势 ${dir} ${threshold}%`; break;
          case 'prev5Trend': desc = `前5根趋势 ${dir} ${threshold}%`; break;
          default: desc = `${feat} ${dir} ${threshold}`;
        }
        md += `- ${desc}\n`;
      }
    }

    // 风险提示
    const riskConditions = a.keyDifferentiators.filter(kd => kd.importance > 0.2);
    if (riskConditions.length > 0) {
      md += `
**⚠️ 风险提示 (谨慎条件)**:
`;
      for (const kd of riskConditions.slice(0, 3)) {
        const feat = kd.feature;
        const badDir = kd.winAvg > kd.lossAvg ? '<' : '>';
        const threshold = ((kd.winAvg + kd.lossAvg) / 2).toFixed(2);
        md += `- 当 ${feat} ${badDir} ${threshold} 时，失败概率较高\n`;
      }
    }

    md += `
**执行建议**: ${a.winRate >= 0.7 ? '高优先级，条件满足即可执行' : a.winRate >= 0.65 ? '中优先级，建议满足至少1个增强条件' : '低优先级，建议满足至少2个增强条件'}

---

`;
  }

  // 综合决策流程
  md += `
## 📋 综合决策流程

\`\`\`
1. 接收信号 (策略代码, 方向, 行情, 时段)
2. 查找对应策略规则
3. 检查基础胜率:
   - ≥70%: 高置信度，可直接执行
   - 65-70%: 中置信度，检查1个增强条件
   - 60-65%: 低置信度，检查2个增强条件
4. 验证增强条件通过数量
5. 检查风险条件，如触发则降低置信度
6. 最终决策:
   - 高置信度 + 无风险触发 → 执行
   - 中置信度 + 1个增强通过 → 执行
   - 低置信度 + 2个增强通过 → 执行
   - 其他情况 → 跳过
\`\`\`

## 📊 策略统计摘要

| 策略 | 方向 | 行情 | 时段 | 胜率 | 信号数 | 推荐等级 |
|------|------|------|------|------|--------|----------|
`;

  for (const a of analyses.slice(0, 20)) {
    const level = a.winRate >= 0.7 ? '⭐⭐⭐' : a.winRate >= 0.65 ? '⭐⭐' : '⭐';
    md += `| ${a.strategy} | ${a.direction} | ${a.regime} | ${a.session} | ${(a.winRate * 100).toFixed(1)}% | ${a.totalCases} | ${level} |\n`;
  }

  md += `

---

## 🔧 实时应用示例

**场景**: 收到信号 "BB_UPPER PUT VOLATILE europe"

**判断流程**:
1. 查表：基础胜率 86.4% → 高置信度
2. 检查增强条件（可选）
3. 无风险触发
4. 决策：**执行**

**场景**: 收到信号 "RSI_HIGH PUT SIDEWAYS asia"

**判断流程**:
1. 查表：基础胜率 60.3% → 低置信度
2. 需要检查2个增强条件
3. 如果 RSI > 72 且 volRatio < 1.0 → 通过
4. 决策：**执行** (如果增强条件满足)

---

*本指令基于历史数据生成，实际交易需结合市场实时情况判断*
`;

  return md;
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
