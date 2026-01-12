/**
 * 生成带上下文特征的信号数据
 * - 在原有 generate-signals-for-review.ts 的基础上，增加 time/price 与“指标之外”特征
 * - 仅依赖历史K线即可回测（不拉取资金费/真实OI）
 */

import ccxt from 'ccxt';
import { RSI, ATR, EMA, BollingerBands, MACD } from 'technicalindicators';
import * as fs from 'fs';

// 类型定义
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
   time: number;
   symbol: string;
   price: number;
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
   // 上下文特征
   dPrevHigh: number; // 相对昨日高的百分比差 (bps)
   dPrevLow: number;  // 相对昨日低的百分比差 (bps)
   dVWAP: number;     // 与当日VWAP的差 (bps)
   nearRound1k: number; // 相对最近1000位的差 (bps)
   nearRound500: number; // 相对最近500位
   nearRound250: number; // 相对最近250位
   bodyRatio: number; // 实体/全幅
   upperWick: number; // 上影线/全幅
   lowerWick: number; // 下影线/全幅
   thrust5: number;   // 过去5根推进占比
   streakSameDir: number; // 与本信号方向一致的连涨/连跌根数
   topOfHourWindow: boolean; // 整点±2分钟
   fundingWindow: boolean;   // 资金费窗口±5分钟 (00/08/16 UTC)
   actualWin: boolean;
 }

 const CFG = {
   symbol: 'BTC/USDT',
   lookbackDays: 90,
   holdBars: 2,
 } as const;

 function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

 async function fetchTF(ex: ccxt.binance, symbol: string, tf: string, days: number): Promise<Candle[]> {
   const since = Date.now() - days * 24 * 60 * 60 * 1000;
   const out: Candle[] = [];
   let cursor = since;
   for (let iter = 0; iter < 60; iter++) {
     const batch = await ex.fetchOHLCV(symbol, tf, cursor, 1500);
     if (!batch.length) break;
     for (const b of batch) out.push({ time: b[0] as number, open: b[1] as number, high: b[2] as number, low: b[3] as number, close: b[4] as number, volume: b[5] as number });
     const lastTime = batch[batch.length - 1][0] as number;
     if (lastTime >= Date.now() - 60000) break;
     cursor = lastTime + 1;
     if (batch.length < 1000) break;
     await sleep(80);
   }
   return out;
 }

 function momSeries(v: number[], n: number): number[] {
   return v.map((_, i) => i < n ? NaN : ((v[i] - v[i - n]) / v[i - n]) * 100);
 }

 function kerSeries(v: number[], n: number): number[] {
   return v.map((_, i) => {
     if (i < n) return NaN;
     const ch = Math.abs(v[i] - v[i - n]);
     let vol = 0; for (let j = i - n + 1; j <= i; j++) vol += Math.abs(v[j] - v[j - 1]);
     return vol === 0 ? 0 : ch / vol;
   });
 }

 function q(arr: number[], p: number): number {
   const a = arr.filter(Number.isFinite).slice().sort((x, y) => x - y);
   if (!a.length) return 0;
   return a[Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)))];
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

 function dayKey(ts: number) { const d = new Date(ts); return `${d.getUTCFullYear()}-${d.getUTCMonth()+1}-${d.getUTCDate()}`; }

 function roundDist(price: number, step: number) {
   const near = Math.round(price / step) * step;
   return ((price - near) / price) * 10000; // bps
 }

 function kshape(c: Candle) {
   const range = Math.max(1e-9, c.high - c.low);
   const body = Math.abs(c.close - c.open);
   const upper = c.high - Math.max(c.open, c.close);
   const lower = Math.min(c.open, c.close) - c.low;
   return { bodyRatio: body / range, upperWick: upper / range, lowerWick: lower / range };
 }

 async function main() {
   console.log('📊 生成带上下文特征的信号...\n');
   const ex = new ccxt.binance({ enableRateLimit: true });

   const [c5, c1h, c4h] = await Promise.all([
     fetchTF(ex, CFG.symbol, '5m', CFG.lookbackDays + 5),
     fetchTF(ex, CFG.symbol, '1h', CFG.lookbackDays + 10),
     fetchTF(ex, CFG.symbol, '4h', CFG.lookbackDays + 20),
   ]);
   console.log(`   5m=${c5.length}, 1h=${c1h.length}, 4h=${c4h.length}`);

   // 1h 行情 regime
   const regimes1h = classifyRegime1h(c1h, c4h);

   // 指标序列
   const closes = c5.map(c => c.close);
   const volumes = c5.map(c => c.volume);
   const rsiArr = RSI.calculate({ values: closes, period: 14 });
   const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
   const macdArr = MACD.calculate({ values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 });

   // 昨日高低、当日VWAP 累计
   const prevHigh: number[] = new Array(c5.length).fill(NaN);
   const prevLow: number[] = new Array(c5.length).fill(NaN);
   const vwap: number[] = new Array(c5.length).fill(NaN);

   let day = dayKey(c5[0].time);
   let curDayHigh = c5[0].high, curDayLow = c5[0].low;
   let accPV = 0, accV = 0; // intraday vwap acc

   // 用前一日的高低在当天生效
   let lastDayHigh = curDayHigh, lastDayLow = curDayLow;
   for (let i = 0; i < c5.length; i++) {
     const d = dayKey(c5[i].time);
     if (d !== day) {
       // 新的一天开始：前一日高低更新
       lastDayHigh = curDayHigh; lastDayLow = curDayLow;
       day = d; curDayHigh = c5[i].high; curDayLow = c5[i].low;
       accPV = 0; accV = 0; // 重置VWAP
     } else {
       curDayHigh = Math.max(curDayHigh, c5[i].high);
       curDayLow = Math.min(curDayLow, c5[i].low);
     }
     prevHigh[i] = lastDayHigh;
     prevLow[i] = lastDayLow;

     const tp = (c5[i].high + c5[i].low + c5[i].close) / 3;
     accPV += tp * c5[i].volume; accV += c5[i].volume;
     vwap[i] = accV > 0 ? accPV / accV : c5[i].close;
   }

   // 规则定义（复用原策略集）
   const RULES: Array<{ code: string; regime: Regime; session: Session; dir: Direction; check: (ctx: any) => boolean; }>= [
     { code: 'BB_UPPER', regime: 'VOLATILE', session: 'europe', dir: 'PUT', check: ctx => ctx.bbPos > 0.45 },
     { code: 'BB_UPPER', regime: 'BULLISH', session: 'late',   dir: 'PUT', check: ctx => ctx.bbPos > 0.45 },
     { code: 'HIGHVOL_UP', regime: 'VOLATILE', session: 'europe', dir: 'PUT', check: ctx => ctx.mom5 > 0.5 && ctx.volRatio > 1.8 },
     { code: 'MOM10_RSI_UP', regime: 'BEARISH', session: 'us', dir: 'PUT', check: ctx => ctx.mom10 > 0.8 && ctx.rsi > 55 },
     { code: 'MOM3_DN', regime: 'VOLATILE', session: 'late',    dir: 'CALL', check: ctx => ctx.mom3 < -0.3 },
     { code: 'MOM5_DN', regime: 'VOLATILE', session: 'europe',  dir: 'CALL', check: ctx => ctx.mom5 < -0.4 },
     { code: 'RSI_LOW', regime: 'SIDEWAYS', session: 'late',     dir: 'CALL', check: ctx => ctx.rsi < 32 },
     { code: 'MOM10_DN', regime: 'BULLISH', session: 'europe',  dir: 'CALL', check: ctx => ctx.mom10 < -0.6 },
     { code: 'MOM5_UP', regime: 'SIDEWAYS', session: 'late',     dir: 'PUT', check: ctx => ctx.mom5 > 0.4 },
     { code: 'HIGHVOL_DN', regime: 'VOLATILE', session: 'europe', dir: 'CALL', check: ctx => ctx.mom5 < -0.5 && ctx.volRatio > 1.8 },
     { code: 'BB_DN_RSI', regime: 'VOLATILE', session: 'europe', dir: 'CALL', check: ctx => ctx.bbPos < -0.35 && ctx.rsi < 38 },
     { code: 'MOM3_DN', regime: 'SIDEWAYS', session: 'late',     dir: 'CALL', check: ctx => ctx.mom3 < -0.25 },
     { code: 'BB_LOWER', regime: 'BULLISH', session: 'europe',  dir: 'CALL', check: ctx => ctx.bbPos < -0.4 },
     { code: 'MACD_NEGUP', regime: 'VOLATILE', session: 'late',  dir: 'CALL', check: ctx => ctx.macdHist < 0 && ctx.macdUp },
     { code: 'RSI_HIGH', regime: 'BEARISH', session: 'europe',  dir: 'PUT', check: ctx => ctx.rsi > 68 },
     { code: 'MOM10_UP', regime: 'BEARISH', session: 'us',      dir: 'PUT', check: ctx => ctx.mom10 > 0.7 },
     { code: 'MOM10_DN', regime: 'SIDEWAYS', session: 'europe', dir: 'CALL', check: ctx => ctx.mom10 < -0.5 },
     { code: 'RSI_HIGH', regime: 'SIDEWAYS', session: 'asia',   dir: 'PUT', check: ctx => ctx.rsi > 68 },
   ];

   const signals: SignalCase[] = [];

   for (let i = 30; i < c5.length - CFG.holdBars; i++) {
     const candle = c5[i];
     const session = sessionOf(candle.time);

     // 找到1h regime
     let idx1h = 0; while (idx1h + 1 < c1h.length && c1h[idx1h + 1].time <= candle.time) idx1h++;
     const regime = regimes1h[idx1h];

     // 指标索引
     const rsiIdx = i - (closes.length - rsiArr.length);
     const bbIdx = i - (closes.length - bbArr.length);
     const macdIdx = i - (closes.length - macdArr.length);
     if (rsiIdx < 1 || bbIdx < 0 || macdIdx < 1) continue;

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

     // CVD代理
     let cvdTrend = 0; for (let j = i - 10; j <= i; j++) { const delta = c5[j].close > c5[j].open ? c5[j].volume : -c5[j].volume; cvdTrend += delta; }
     cvdTrend = cvdTrend / (avgVol || 1);

     // 趋势强度
     let sumChange = 0, sumAbs = 0; for (let j = i - 10; j < i; j++) { const change = c5[j + 1].close - c5[j].close; sumChange += change; sumAbs += Math.abs(change); }
     const trendStrength = sumAbs > 0 ? Math.abs(sumChange) / sumAbs : 0;

     // 上下文特征
     const { bodyRatio, upperWick, lowerWick } = kshape(candle);
     const dPrevHigh = ((candle.close - prevHigh[i]) / candle.close) * 10000; // bps
     const dPrevLow = ((candle.close - prevLow[i]) / candle.close) * 10000;
     const dVWAP = ((candle.close - vwap[i]) / candle.close) * 10000;
     const nearRound1k = roundDist(candle.close, 1000);
     const nearRound500 = roundDist(candle.close, 500);
     const nearRound250 = roundDist(candle.close, 250);
     // thrust5
     let ch=0, ab=0; for (let j=i-5;j<i;j++){ const diff=c5[j+1].close - c5[j].close; ch += diff; ab += Math.abs(diff); }
     const thrust5 = ab>0 ? Math.abs(ch)/ab : 0;
     // streak same direction
     let streakSameDir = 0; const dirUp = candle.close >= candle.open; for (let j=i-1;j>=i-10 && j>0;j--){ const up = c5[j].close>=c5[j].open; if (up===dirUp) streakSameDir++; else break; }
     // 时间窗口
     const m = new Date(candle.time).getUTCMinutes();
     const topOfHourWindow = (m <= 2) || (m >= 58);
     const hour = new Date(candle.time).getUTCHours();
     const fundingHours = [0,8,16]; const isFundingHour = fundingHours.includes(hour) && (m <= 5);

     const ctx = { rsi, mom3, mom5, mom10, volRatio, bbPos, macdHist, macdUp, cvdTrend, trendStrength };

     for (const rule of RULES) {
       if (regime !== rule.regime || session !== rule.session) continue;
       if (!rule.check(ctx)) continue;

       const entry = candle.close; const exit = c5[i + CFG.holdBars].close;
       const dir: Direction = rule.dir;
       const win = dir === 'CALL' ? exit > entry : exit < entry;

       signals.push({
         id: signals.length + 1,
         time: candle.time,
         symbol: CFG.symbol,
         price: entry,
         strategy: rule.code,
         direction: dir,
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
         dPrevHigh: Math.round(dPrevHigh),
         dPrevLow: Math.round(dPrevLow),
         dVWAP: Math.round(dVWAP),
         nearRound1k: Math.round(nearRound1k),
         nearRound500: Math.round(nearRound500),
         nearRound250: Math.round(nearRound250),
         bodyRatio: Math.round(bodyRatio * 100) / 100,
         upperWick: Math.round(upperWick * 100) / 100,
         lowerWick: Math.round(lowerWick * 100) / 100,
         thrust5: Math.round(thrust5 * 100) / 100,
         streakSameDir,
         topOfHourWindow,
         fundingWindow: isFundingHour,
         actualWin: win,
       });
       break;
     }
   }

   console.log(`📊 生成 ${signals.length} 条信号（含上下文特征）`);
   const wins = signals.filter(s => s.actualWin).length;
   console.log(`   原始胜率: ${(wins / signals.length * 100).toFixed(1)}%`);
   fs.writeFileSync('signals-with-context.json', JSON.stringify(signals, null, 2));
   console.log('✅ 已保存 signals-with-context.json');
 }

 main().catch(e => { console.error(e); process.exit(1); });
