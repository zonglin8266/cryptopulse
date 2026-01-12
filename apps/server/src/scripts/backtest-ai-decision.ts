/**
 * 用 DeepSeek AI 真实决策信号
 * 
 * 流程：
 * 1. 获取历史数据，生成信号
 * 2. 把每个信号+上下文发送给 DeepSeek AI
 * 3. AI 按照策略指令判断是否执行
 * 4. 统计 AI 同意执行的信号胜率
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
  strategy: string;
  direction: Direction;
  regime: Regime;
  session: Session;
  price: number;
  time: number;
  // 上下文指标
  rsi: number;
  mom3: number;
  mom5: number;
  mom10: number;
  volRatio: number;
  bbPosition: number;
  cvdTrend: number;
  macdHist: number;
  priceVsEma20: number;
  trendStrength: number;
  recentHighVol: boolean;
  recentReversal: boolean;
  // 结果
  exitPrice: number;
  actualWin: boolean;
}

interface AIDecision {
  approved: boolean;
  reason: string;
  confidence: number;
}

const CFG = {
  symbol: 'BTC/USDT',
  lookbackDays: 90, // 90天完整数据
  holdBars: 2,
  batchSize: 20, // 每批发送20个信号
  apiDelay: 1000, // 批次间延迟
};

// DeepSeek API 配置
const DEEPSEEK_API_URL = 'https://api.deepseek.com/v1/chat/completions';
const DEEPSEEK_MODEL = 'deepseek-chat';

// AI 决策指令 (系统提示) - 聚焦识别失败模式
const AI_SYSTEM_PROMPT = `你是二元期权交易信号的守门员。你的核心任务是：**识别并拒绝那些明显会失败的信号**。

## 核心原则
**默认执行** - 我们的策略本身有67%胜率，除非你发现明确的失败模式，否则应该同意执行。

## 只在以下情况拒绝（满足任一即拒绝）

### 1. 信号严重滞后（追涨杀跌）
- CALL信号但 mom3 > 0.6% 且 mom5 > 0.7%：价格已大涨，追高风险 → 拒绝
- PUT信号但 mom3 < -0.6% 且 mom5 < -0.7%：价格已大跌，追低风险 → 拒绝

### 2. 极端超买超卖反向（信号与RSI严重矛盾）
- CALL信号但 RSI > 72：严重超买还做多 → 拒绝
- PUT信号但 RSI < 28：严重超卖还做空 → 拒绝

### 3. 成交量异常
- volRatio > 4.5：成交量异常放大超过4.5倍，市场可能失控 → 拒绝

### 4. 趋势与信号完全相反
- CALL信号但 mom10 < -1.2% 且 trendStrength > 0.6：强下跌趋势中做多 → 拒绝  
- PUT信号但 mom10 > 1.2% 且 trendStrength > 0.6：强上涨趋势中做空 → 拒绝

## 应该执行的情况（默认）
- 策略本身胜率≥60%
- 指标没有出现上述极端矛盾
- 正常的市场波动

## 重要提醒
- 目标：只过滤10-15%的信号（最差的那些）
- 不要过度过滤！小瑕疵不是拒绝理由
- 信号本身已经是筛选过的高质量策略

## 输出格式
JSON数组：[{"id": 1, "approved": true/false, "reason": "理由"}]
只输出JSON，不要其他内容。`;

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
      out.push({ time: b[0] as number, open: b[1] as number, high: b[2] as number, low: b[3] as number, close: b[4] as number, volume: b[5] as number });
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
  { code: 'BB_UPPER', regime: 'VOLATILE', session: 'europe', direction: 'PUT', check: c => c.bbUpper && c.price > c.bbUpper },
  { code: 'HIGHVOL_UP', regime: 'VOLATILE', session: 'europe', direction: 'PUT', check: c => c.volRatio > 1.5 && c.mom5 > 0.3 },
  { code: 'MOM10_RSI_UP', regime: 'BEARISH', session: 'us', direction: 'PUT', check: c => c.mom10 > 0.7 && c.rsi > 65 },
  { code: 'MOM3_DN', regime: 'VOLATILE', session: 'late', direction: 'CALL', check: c => c.mom3 < -0.4 },
  { code: 'MOM5_DN', regime: 'VOLATILE', session: 'europe', direction: 'CALL', check: c => c.mom5 < -0.6 },
  { code: 'RSI_LOW', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', check: c => c.rsi < 25 },
  { code: 'MOM10_DN', regime: 'BULLISH', session: 'europe', direction: 'CALL', check: c => c.mom10 < -0.7 },
  { code: 'MOM5_UP', regime: 'SIDEWAYS', session: 'late', direction: 'PUT', check: c => c.mom5 > 0.5 },
  { code: 'HIGHVOL_DN', regime: 'VOLATILE', session: 'europe', direction: 'CALL', check: c => c.volRatio > 1.5 && c.mom5 < -0.3 },
  { code: 'BB_DN_RSI', regime: 'VOLATILE', session: 'europe', direction: 'CALL', check: c => c.bbLower && c.price < c.bbLower && c.rsi < 35 },
  { code: 'MOM3_DN', regime: 'SIDEWAYS', session: 'late', direction: 'CALL', check: c => c.mom3 < -0.4 },
  { code: 'BB_LOWER', regime: 'BULLISH', session: 'europe', direction: 'CALL', check: c => c.bbLower && c.price < c.bbLower },
  { code: 'MACD_NEGUP', regime: 'VOLATILE', session: 'late', direction: 'CALL', check: c => c.macdHist < -50 && c.macdHistUp },
  { code: 'RSI_HIGH', regime: 'BEARISH', session: 'europe', direction: 'PUT', check: c => c.rsi > 70 },
  { code: 'MOM10_UP', regime: 'BEARISH', session: 'us', direction: 'PUT', check: c => c.mom10 > 0.7 },
  { code: 'MOM10_DN', regime: 'SIDEWAYS', session: 'europe', direction: 'CALL', check: c => c.mom10 < -0.7 },
  { code: 'RSI_HIGH', regime: 'SIDEWAYS', session: 'asia', direction: 'PUT', check: c => c.rsi > 70 },
];

// 批量调用 DeepSeek API
async function callDeepSeekBatch(signals: SignalCase[], apiKey: string): Promise<AIDecision[]> {
  // 构建批量请求
  const signalList = signals.map((s, idx) => `
【信号${idx + 1}】
策略: ${s.strategy} | 方向: ${s.direction} | 行情: ${s.regime} | 时段: ${s.session}
RSI: ${s.rsi.toFixed(1)} | mom3: ${s.mom3.toFixed(2)}% | mom5: ${s.mom5.toFixed(2)}% | mom10: ${s.mom10.toFixed(2)}%
volRatio: ${s.volRatio.toFixed(2)} | bbPosition: ${s.bbPosition.toFixed(2)} | CVD趋势: ${s.cvdTrend.toFixed(2)}
MACD柱: ${s.macdHist.toFixed(1)} | 趋势强度: ${s.trendStrength.toFixed(2)}
近期放量: ${s.recentHighVol ? '是' : '否'} | 近期反转: ${s.recentReversal ? '是' : '否'}`).join('\n');

  const userPrompt = `请判断以下${signals.length}个交易信号是否应该执行：
${signalList}

请对每个信号输出决策，格式为JSON数组：
[{"id": 1, "approved": true/false, "reason": "简短理由"}, ...]
只输出JSON数组，不要其他内容。`;

  try {
    const response = await fetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        messages: [
          { role: 'system', content: AI_SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.1,
        max_tokens: 2000,
      }),
    });

    if (!response.ok) {
      throw new Error(`API error: ${response.status}`);
    }

    const data = await response.json() as any;
    const content = data.choices?.[0]?.message?.content || '';
    
    // 解析 JSON 数组响应
    const jsonMatch = content.match(/\[[\s\S]*\]/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as Array<{id: number; approved: boolean; reason: string}>;
      return signals.map((_, idx) => {
        const decision = parsed.find(p => p.id === idx + 1) || parsed[idx];
        return {
          approved: Boolean(decision?.approved),
          reason: decision?.reason || '',
          confidence: decision?.approved ? 70 : 30,
        };
      });
    }
    
    // 解析失败，返回默认拒绝
    return signals.map(() => ({ approved: false, reason: 'Failed to parse', confidence: 0 }));
  } catch (error) {
    console.error('API batch call failed:', error);
    return signals.map(() => ({ approved: false, reason: 'API error', confidence: 0 }));
  }
}

async function main() {
  console.log('🤖 DeepSeek AI 真实决策回测\n');

  // 检查 API Key
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    console.error('❌ 请设置 DEEPSEEK_API_KEY 环境变量');
    process.exit(1);
  }
  console.log('✅ DeepSeek API Key 已配置\n');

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
  const reg5m: Regime[] = c5.map((k) => {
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

  // 收集信号
  console.log('📊 收集交易信号...');
  const signals: SignalCase[] = [];

  for (let i = 30; i < c5.length - CFG.holdBars; i++) {
    const candle = c5[i];
    const sess = sessionOf(candle.time);
    const reg = reg5m[i];

    const rsiIdx = i - rsiOff;
    const rsi = rsiIdx >= 0 ? rsiArr[rsiIdx] : 50;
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

    let volSum = 0;
    for (let j = i - 20; j < i; j++) volSum += volumes[j] || 0;
    const avgVol = volSum / 20;
    const volRatio = avgVol > 0 ? volumes[i] / avgVol : 1;

    let cvdCum = 0;
    for (let j = Math.max(0, i - 10); j <= i; j++) {
      const c = c5[j];
      cvdCum += c.close > c.open ? c.volume : c.close < c.open ? -c.volume : 0;
    }
    const cvdTrend = cvdCum / avgVol;

    const mom3 = i >= 3 ? ((closes[i] - closes[i - 3]) / closes[i - 3]) * 100 : 0;
    const mom5 = i >= 5 ? ((closes[i] - closes[i - 5]) / closes[i - 5]) * 100 : 0;
    const mom10 = i >= 10 ? ((closes[i] - closes[i - 10]) / closes[i - 10]) * 100 : 0;
    const trendStrength = kerArr[i] || 0;

    let recentHighVol = false;
    for (let j = i - 3; j <= i; j++) {
      if (j >= 0 && volumes[j] > avgVol * 1.5) recentHighVol = true;
    }
    const recentReversal = (mom3 > 0 && mom5 < 0) || (mom3 < 0 && mom5 > 0);

    const ctx = {
      price: candle.close,
      rsi,
      mom3,
      mom5,
      mom10,
      volRatio,
      bbUpper: bb?.upper,
      bbLower: bb?.lower,
      bbPosition,
      cvdStrong: cvdCum > avgVol * 0.5,
      cvdWeak: cvdCum < -avgVol * 0.5,
      cvdTrend,
      macdHist,
      macdHistUp,
      priceVsEma20,
      trendStrength,
    };

    const exit = c5[i + CFG.holdBars].close;

    for (const strat of STRATEGIES) {
      if (strat.regime !== reg || strat.session !== sess) continue;
      if (!strat.check(ctx)) continue;

      const actualWin = strat.direction === 'PUT' ? candle.close > exit : exit > candle.close;

      signals.push({
        strategy: strat.code,
        direction: strat.direction,
        regime: reg,
        session: sess,
        price: candle.close,
        time: candle.time,
        rsi,
        mom3,
        mom5,
        mom10,
        volRatio,
        bbPosition,
        cvdTrend,
        macdHist,
        priceVsEma20,
        trendStrength,
        recentHighVol,
        recentReversal,
        exitPrice: exit,
        actualWin,
      });
    }
  }

  console.log(`   共收集 ${signals.length} 个信号\n`);

  // 批量 AI 决策
  console.log('🤖 开始批量 AI 决策...\n');

  const results: Array<{
    signal: SignalCase;
    decision: AIDecision;
  }> = [];

  const totalBatches = Math.ceil(signals.length / CFG.batchSize);
  
  for (let batch = 0; batch < totalBatches; batch++) {
    const start = batch * CFG.batchSize;
    const end = Math.min(start + CFG.batchSize, signals.length);
    const batchSignals = signals.slice(start, end);
    
    process.stdout.write(`\r   批次 ${batch + 1}/${totalBatches} (信号 ${start + 1}-${end})...`);
    
    const decisions = await callDeepSeekBatch(batchSignals, apiKey);
    
    for (let i = 0; i < batchSignals.length; i++) {
      results.push({ signal: batchSignals[i], decision: decisions[i] });
    }
    
    if (batch < totalBatches - 1) {
      await sleep(CFG.apiDelay);
    }
  }

  console.log('\n\n' + '='.repeat(80));
  console.log('📊 AI 决策结果统计');
  console.log('='.repeat(80));

  // 统计
  const approved = results.filter(r => r.decision.approved);
  const rejected = results.filter(r => !r.decision.approved);

  const approvedWins = approved.filter(r => r.signal.actualWin).length;
  const rejectedWins = rejected.filter(r => r.signal.actualWin).length;

  const allWins = signals.filter(s => s.actualWin).length;
  const allWinRate = (allWins / signals.length) * 100;

  const approvedWinRate = approved.length > 0 ? (approvedWins / approved.length) * 100 : 0;
  const rejectedWinRate = rejected.length > 0 ? (rejectedWins / rejected.length) * 100 : 0;

  console.log(`\n📈 总体统计:`);
  console.log(`   全部信号: ${signals.length} 个, 胜率: ${allWinRate.toFixed(1)}%`);
  console.log(`   AI 同意: ${approved.length} 个 (${(approved.length / signals.length * 100).toFixed(1)}%)`);
  console.log(`   AI 拒绝: ${rejected.length} 个 (${(rejected.length / signals.length * 100).toFixed(1)}%)`);

  console.log(`\n🎯 胜率对比:`);
  console.log(`   原始胜率:     ${allWinRate.toFixed(1)}%`);
  console.log(`   AI同意胜率:   ${approvedWinRate.toFixed(1)}% ← ${approvedWinRate > allWinRate ? '✅ 提升' : '❌ 下降'}`);
  console.log(`   AI拒绝胜率:   ${rejectedWinRate.toFixed(1)}% ← ${rejectedWinRate < allWinRate ? '✅ 正确拒绝' : '⚠️ 误拒'}`);

  const improvement = approvedWinRate - allWinRate;
  console.log(`\n📊 AI 决策效果:`);
  console.log(`   胜率提升: ${improvement > 0 ? '+' : ''}${improvement.toFixed(1)}%`);
  console.log(`   信号过滤率: ${((rejected.length / signals.length) * 100).toFixed(1)}%`);

  // 按策略分组统计
  console.log(`\n📋 按策略分组:`);
  const byStrategy = new Map<string, { total: number; approved: number; approvedWins: number; totalWins: number }>();
  
  for (const r of results) {
    const key = `${r.signal.strategy}|${r.signal.regime}|${r.signal.session}`;
    if (!byStrategy.has(key)) {
      byStrategy.set(key, { total: 0, approved: 0, approvedWins: 0, totalWins: 0 });
    }
    const stat = byStrategy.get(key)!;
    stat.total++;
    if (r.signal.actualWin) stat.totalWins++;
    if (r.decision.approved) {
      stat.approved++;
      if (r.signal.actualWin) stat.approvedWins++;
    }
  }

  for (const [key, stat] of Array.from(byStrategy.entries()).sort((a, b) => b[1].total - a[1].total)) {
    const origWR = stat.total > 0 ? (stat.totalWins / stat.total * 100).toFixed(1) : '-';
    const aiWR = stat.approved > 0 ? (stat.approvedWins / stat.approved * 100).toFixed(1) : '-';
    console.log(`   ${key.padEnd(35)} | 原始: ${origWR}% (n=${stat.total}) | AI同意: ${aiWR}% (n=${stat.approved})`);
  }

  // 保存详细结果
  const outputPath = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/server/src/scripts/ai-decision-results.json';
  fs.writeFileSync(outputPath, JSON.stringify(results, null, 2));
  console.log(`\n✅ 详细结果已保存到: ${outputPath}`);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
