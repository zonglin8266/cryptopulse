/**
 * ETH 指定策略 3 个月反向回测
 * - 与服务器一致的指标法行情判断
 * - 仅对指定策略生成信号
 * - 同时评估 原方向 与 反向方向 的胜率
 */

import * as ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR } from 'technicalindicators';
import { ETH_ELITE_STRATEGIES } from '../config/eth-strategies.js';

// =============== 配置 ===============
const CONFIG = {
  symbol: 'ETH/USDT:USDT',
  days: 90,                 // 三个月
  holdingBars: 2,           // 20 分钟
  cooldownBars: 3,
  targetIds: [
    'eth_ema_uptrend_short',          // EMA偏离+上涨趋势空（7天胜率最低）
    'eth_bb_above_europe_short',      // BB上轨上+欧盘空（30天仅20%）
  ],
};

// RegimeService 一致配置
const REGIME_CONFIG = {
  lookbackDaysForQuantile: 14,
  highVolPct: 0.75,
  trendUpPct: 0.55,
  trendDownPct: 0.45,
};

type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';
type Session = 'asia' | 'europe' | 'us' | 'late';

interface Candle {
  time: number; open: number; high: number; low: number; close: number; volume: number;
}

// =============== 工具函数 ===============
function getSession(ts: number): Session {
  const h = new Date(ts).getUTCHours();
  if (h < 8) return 'asia';
  if (h < 14) return 'europe';
  if (h < 21) return 'us';
  return 'late';
}

function quantile(arr: number[], p: number): number {
  const s = arr.filter(Number.isFinite).sort((a,b)=>a-b);
  if (!s.length) return 0;
  const i = (s.length-1)*p; const lo=Math.floor(i), hi=Math.ceil(i);
  return lo===hi? s[lo] : s[lo]+(s[hi]-s[lo])*(i-lo);
}
function momentumSeries(v: number[], p: number){ const o:number[]=[]; for(let i=p;i<v.length;i++) o.push((v[i]-v[i-p])/v[i-p]); return o; }
function kerSeries(v:number[], p:number){ const o:number[]=[]; for(let i=p;i<v.length;i++){ let sum=0; for(let j=i-p+1;j<=i;j++) sum+=Math.abs(v[j]-v[j-1]); const dir=Math.abs(v[i]-v[i-p]); o.push(sum>0?dir/sum:0);} return o; }

function calculateRegimeFromIndicators(klines1H:Candle[], idx:number): MarketRegime {
  const lookback = REGIME_CONFIG.lookbackDaysForQuantile*24;
  if (idx < lookback+50) return 'SIDEWAYS';
  const arr = klines1H.slice(0, idx+1);
  const closes = arr.map(k=>k.close), highs=arr.map(k=>k.high), lows=arr.map(k=>k.low);
  const m20 = momentumSeries(closes,20);
  const ema20 = EMA.calculate({values:closes,period:20});
  const ema50 = EMA.calculate({values:closes,period:50});
  const ker = kerSeries(closes,20);
  const atr = ATR.calculate({high:highs, low:lows, close:closes, period:14});
  const rATR = atr.map((a,i)=> a/ closes[i+(closes.length-atr.length)]);
  const bb = BollingerBands.calculate({values:closes, period:20, stdDev:2});
  const bbw = bb.map(b=> (b.upper-b.lower)/(b.middle||1));
  const thr = {
    m20_up: quantile(m20, REGIME_CONFIG.trendUpPct),
    m20_down: quantile(m20, REGIME_CONFIG.trendDownPct),
    ker_trend: quantile(ker, REGIME_CONFIG.trendUpPct),
    ratr_high: quantile(rATR, REGIME_CONFIG.highVolPct),
    bbw_high: quantile(bbw, REGIME_CONFIG.highVolPct),
  };
  const now = {
    m20: m20[m20.length-1]||0,
    ema20: ema20[ema20.length-1]||closes[closes.length-1],
    ema50: ema50[ema50.length-1]||closes[closes.length-1],
    ker: ker[ker.length-1]||0,
    rATR: rATR[rATR.length-1]||0,
    bbw: bbw[bbw.length-1]||0,
  };
  const bull = now.m20 >= thr.m20_up && now.ema20>now.ema50 && now.ker>=thr.ker_trend;
  const bear = now.m20 <= thr.m20_down && now.ema20<now.ema50 && now.ker>=thr.ker_trend;
  let cand: MarketRegime = 'SIDEWAYS';
  if (bull) cand='BULLISH'; else if (bear) cand='BEARISH';
  const volHigh = (now.rATR>=thr.ratr_high) || (now.bbw>=thr.bbw_high);
  if (volHigh && cand==='SIDEWAYS') return 'VOLATILE';
  return cand;
}

function checkFactor(f: string, ctx: any): boolean {
  switch (f) {
    case 'rsi_overbought': return ctx.rsi>70;
    case 'rsi_oversold'  : return ctx.rsi<30;
    case 'rsi_high'      : return ctx.rsi>=65 && ctx.rsi<=70;
    case 'rsi_low'       : return ctx.rsi>=30 && ctx.rsi<=35;
    case 'rsi_recovering': return ctx.rsi>=30 && ctx.rsi<=40 && ctx.rsiPrev<ctx.rsi;
    case 'mom5_pos'      : return ctx.mom5>0.3;
    case 'mom5_neg'      : return ctx.mom5<-0.3;
    case 'mom5_strong_pos':return ctx.mom5>0.5;
    case 'mom5_deep_neg' : return ctx.mom5<-0.5;
    case 'mom10_pos'     : return ctx.mom10>0.5;
    case 'mom10_neg'     : return ctx.mom10<-0.5;
    case 'mom10_deep_neg': return ctx.mom10<-1.0;
    case 'above_ema20'   : return ctx.price>ctx.ema20;
    case 'below_ema20'   : return ctx.price<ctx.ema20;
    case 'deep_above_ema20': return ctx.emaDev>0.5;
    case 'deep_below_ema20': return ctx.emaDev<-0.5;
    case 'bb_touch_upper': return ctx.price>=ctx.bbUpper*0.998;
    case 'bb_touch_lower': return ctx.price<=ctx.bbLower*1.002;
    case 'bb_above_upper': return ctx.price>ctx.bbUpper;
    case 'bb_below_lower': return ctx.price<ctx.bbLower;
    case 'bb_squeeze'    : return ctx.bbWidth<2;
    case 'high_vol'      : return ctx.volRatio>1.5;
    case 'low_vol'       : return ctx.volRatio<0.6;
    case 'vol_spike_up'  : return ctx.volRatio>1.5 && ctx.isBullish;
    case 'vol_spike_down': return ctx.volRatio>1.5 && ctx.isBearish;
    case 'doji'          : return ctx.isDoji;
    case 'hammer'        : return ctx.isHammer;
    case 'shooting_star' : return ctx.isShootingStar;
    case 'bullish'       : return ctx.isBullish;
    case 'bearish'       : return ctx.isBearish;
    case 'uptrend'       : return ctx.mom10>0.3;
    case 'downtrend'     : return ctx.mom10<-0.3;
    case 'asia_session'  : return ctx.session==='asia';
    case 'europe_session': return ctx.session==='europe';
    case 'us_session'    : return ctx.session==='us';
    case 'late_session'  : return ctx.session==='late';
    case 'sideways'      : return ctx.regime==='SIDEWAYS';
    case 'volatile'      : return ctx.regime==='VOLATILE';
    case 'bullish_regime': return ctx.regime==='BULLISH';
    case 'bearish_regime': return ctx.regime==='BEARISH';
    default: return true;
  }
}

function getVolumeRatio(candles:Candle[], i:number){ const n=20; if(i<n) return 1; const vols=candles.slice(i-n,i).map(c=>c.volume); const avg=vols.reduce((a,b)=>a+b,0)/vols.length; return avg>0? candles[i].volume/avg:1; }

// =============== 主流程 ===============
async function main(){
  console.log('═'.repeat(100));
  console.log('  ETH 指定策略 3个月反向回测');
  console.log('═'.repeat(100));
  console.log('目标策略:', CONFIG.targetIds.join(', '));

  // 仅装载目标策略（忽略 enabled）
  const strategies = ETH_ELITE_STRATEGIES.filter(s=> CONFIG.targetIds.includes(s.id));
  if (strategies.length===0){ console.log('未找到目标策略'); return; }

  const ex = new ccxt.binance({ enableRateLimit:true, options:{ defaultType:'future' }});

  // 行情判定用 1H，信号用 5m 聚合为 10m（减小数据量）
  console.log('\n📥 获取历史数据...');
  const since1h = Date.now() - (CONFIG.days + REGIME_CONFIG.lookbackDaysForQuantile + 5)*24*60*60*1000;
  const kl1h:Candle[]=[]; let cur=since1h;
  while(cur<Date.now()){
    const b=await ex.fetchOHLCV(CONFIG.symbol,'1h',cur,1000); if(!b.length) break;
    kl1h.push(...b.map(k=>({time:k[0] as number, open:k[1] as number, high:k[2] as number, low:k[3] as number, close:k[4] as number, volume:k[5] as number})));
    cur=(b[b.length-1][0] as number)+1; if(b.length<1000) break;
  }
  console.log(`   1H: ${kl1h.length}`);

  const since5m = Date.now() - (CONFIG.days+1)*24*60*60*1000;
  const kl5m:Candle[]=[]; let cur5=since5m;
  while(cur5<Date.now()){
    const b=await ex.fetchOHLCV(CONFIG.symbol,'5m',cur5,1000); if(!b.length) break;
    kl5m.push(...b.map(k=>({time:k[0] as number, open:k[1] as number, high:k[2] as number, low:k[3] as number, close:k[4] as number, volume:k[5] as number})));
    cur5=(b[b.length-1][0] as number)+1; if(b.length<1000) break;
  }
  // 聚合 2x5m -> 10m
  const kl10m:Candle[]=[];
  for(let i=1;i<kl5m.length;i+=2){ const a=kl5m[i-1], b=kl5m[i]; if(!a||!b) continue; const t=Math.floor(a.time/600000)*600000; kl10m.push({ time:t, open:a.open, high:Math.max(a.high,b.high), low:Math.min(a.low,b.low), close:b.close, volume:a.volume+b.volume }); }
  console.log(`   10m(由5m聚合): ${kl10m.length}\n`);

  // 预先计算 10m 指标
  const closes10 = kl10m.map(c=>c.close);
  const rsiVals = RSI.calculate({values:closes10, period:14}); const rsiOff = closes10.length-rsiVals.length;
  const bbVals = BollingerBands.calculate({values:closes10, period:20, stdDev:2}); const bbOff = closes10.length-bbVals.length;
  const ema20Vals = EMA.calculate({values:closes10, period:20}); const emaOff=closes10.length-ema20Vals.length;

  const startTs = Date.now()-CONFIG.days*24*60*60*1000;
  const startIdx = kl10m.findIndex(k=>k.time>=startTs);

  type Stat = { total:number; winOrig:number; winRev:number };
  const perStrategy = new Map<string, Stat>();
  for(const s of strategies) perStrategy.set(s.id, { total:0, winOrig:0, winRev:0 });

  let cached:MarketRegime='SIDEWAYS'; let lastHour=-1;

  // 冷却
  const lastSig = new Map<string, number>();

  for(let i=Math.max(startIdx,60); i<kl10m.length-CONFIG.holdingBars; i++){
    const c = kl10m[i];
    const session = getSession(c.time);

    // 每小时计算一次行情
    const hour = Math.floor(c.time/3600000);
    if(hour!==lastHour){ const hIdx = kl1h.findIndex(k=>k.time>c.time)-1; if(hIdx>=0) cached = calculateRegimeFromIndicators(kl1h, hIdx); lastHour=hour; }

    const rsiIdx=i-rsiOff; const rsi = rsiIdx>=0? rsiVals[rsiIdx]:50; const rsiPrev = rsiIdx>0? rsiVals[rsiIdx-1]:50;
    const bbIdx=i-bbOff; const bb = bbIdx>=0? bbVals[bbIdx]:null; const bbWidth = bb? ((bb.upper-bb.lower)/bb.middle)*100:0;
    const emaIdx=i-emaOff; const ema20 = emaIdx>=0? ema20Vals[emaIdx]:c.close;

    const price5=kl10m[i-5]?.close ?? c.close; const price10=kl10m[i-10]?.close ?? c.close;
    const mom5=((c.close-price5)/price5)*100; const mom10=((c.close-price10)/price10)*100;
    const volRatio = getVolumeRatio(kl10m,i);
    const body=Math.abs(c.close-c.open), range=c.high-c.low; const upW=c.high-Math.max(c.close,c.open), loW=Math.min(c.close,c.open)-c.low;

    const ctx = { price:c.close, rsi, rsiPrev, bbUpper:bb?.upper||c.close, bbLower:bb?.lower||c.close, bbMiddle:bb?.middle||c.close, bbWidth,
      ema20, emaDev: ((c.close-ema20)/ema20)*100, mom5, mom10, volRatio, isBullish: c.close>c.open, isBearish:c.close<c.open,
      isDoji: body<range*0.1 && range>0, isHammer: loW>body*2 && upW<body*0.5, isShootingStar: upW>body*2 && loW<body*0.5,
      session, regime: cached };

    for(const s of strategies){
      // 冷却
      const lt = lastSig.get(s.id)||0; if(i-lt<CONFIG.cooldownBars) continue;
      // 时段过滤
      if(s.sessions.length && !s.sessions.includes(session as any)) continue;
      // 因子过滤（包含行情）
      const ok = s.factors.every(f=> checkFactor(f, ctx));
      if(!ok) continue;

      // 触发信号
      const exitC = kl10m[i+CONFIG.holdingBars];
      const exitPrice = exitC.close;
      const winOrig = s.direction==='long' ? exitPrice>c.close : exitPrice<c.close;
      const revDir = s.direction==='long'? 'short':'long';
      const winRev  = revDir==='long' ? exitPrice>c.close : exitPrice<c.close;

      const stat = perStrategy.get(s.id)!; stat.total++; if(winOrig) stat.winOrig++; if(winRev) stat.winRev++;
      lastSig.set(s.id, i);
    }
  }

  console.log('\n结果:');
  for(const s of strategies){
    const st = perStrategy.get(s.id)!;
    const wrO = st.total? (st.winOrig/st.total*100).toFixed(1):'0.0';
    const wrR = st.total? (st.winRev /st.total*100).toFixed(1):'0.0';
    console.log(`- ${s.name} (${s.id}) | 样本 ${st.total} | 原方向 ${wrO}% | 反向 ${wrR}%`);
  }
}

main().catch(console.error);
