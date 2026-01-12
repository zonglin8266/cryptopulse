/**
 * Elite 10m backtest (production-consistent gating)
 * - Regime: 1h indicator method (+4h anchor, quantile thresholds, vote/dwell)
 * - Signals: 5m stream, hold 2 bars (10m)
 * - Strategies (codes): US_OVERBOUGHT, RSI_OVERBOUGHT, VOL_REBOUND (+STRICT variants for SIDEWAYS)
 */

import ccxt from 'ccxt';
import { RSI, ATR, EMA, BollingerBands } from 'technicalindicators';

interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number; }
 type MarketRegime = 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';

const CFG = {
  symbol: 'BTC/USDT',
  lookbackDays: parseInt(process.env.LOOKBACK_DAYS || '90', 10),
  holdBars: 2,
  cooldownBars: 1,
};

// Inline regime config (same as RegimeService)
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

function sleep(ms: number){ return new Promise(r=>setTimeout(r, ms)); }
async function fetchTF(exchange: ccxt.binance, symbol: string, tf: string, days: number): Promise<Candle[]> {
  const since = Date.now() - days*24*60*60*1000;
  const out: Candle[] = []; let cursor = since;
  while(true){
    const batch = await exchange.fetchOHLCV(symbol, tf, cursor, 1500);
    if (!batch.length) break;
    for (const b of batch){ out.push({ time: b[0] as number, open: b[1] as number, high: b[2] as number, low: b[3] as number, close: b[4] as number, volume: b[5] as number }); }
    cursor = batch[batch.length-1][0] as number + 1;
    if (batch.length < 1500) break;
    await sleep(50);
  }
  return out;
}

function quantile(arr: number[], p: number): number { const a=arr.filter(n=>Number.isFinite(n)).slice().sort((x,y)=>x-y); if(!a.length) return 0; const i=Math.min(a.length-1, Math.max(0, Math.floor((a.length-1)*p))); return a[i]; }
function momentumSeries(closes: number[], period: number): number[] { const out:number[]=[]; for(let i=0;i<closes.length;i++){ if(i<period){ out.push(NaN); continue; } out.push((closes[i]-closes[i-period])/closes[i-period]); } return out; }
function kerSeries(closes: number[], period: number): number[] { const out:number[]=[]; for(let i=0;i<closes.length;i++){ if(i<period){ out.push(NaN); continue; } const ch=Math.abs(closes[i]-closes[i-period]); let vol=0; for(let j=i-period+1;j<=i;j++) vol += Math.abs(closes[j]-closes[j-1]); out.push(vol===0?0:ch/vol); } return out; }

function classifyRegime1h(c1: Candle[], c4: Candle[]): MarketRegime[] {
  const closes=c1.map(k=>k.close), highs=c1.map(k=>k.high), lows=c1.map(k=>k.low);
  const m20 = momentumSeries(closes,20), ema20=EMA.calculate({values:closes,period:20}), ema50=EMA.calculate({values:closes,period:50}), ker=kerSeries(closes,20);
  const atr14 = ATR.calculate({high:highs,low:lows,close:closes,period:14}); const rATR = atr14.map((a,i)=>a/closes[i+(closes.length-atr14.length)]);
  const bb = BollingerBands.calculate({values:closes,period:20,stdDev:2}); const bbw = bb.map(x=>(x.upper-x.lower)/(x.middle||1));
  const off={ ema20: closes.length-ema20.length, ema50: closes.length-ema50.length, ker: closes.length-ker.length, rATR: closes.length-rATR.length, bbw: closes.length-bbw.length };
  const thr={ m20_up: quantile(m20, REGIME_CONFIG.trendUpPct), m20_down: quantile(m20, REGIME_CONFIG.trendDownPct), ker_trend: quantile(ker, REGIME_CONFIG.trendUpPct), ratr_high: quantile(rATR, REGIME_CONFIG.highVolPct), bbw_high: quantile(bbw, REGIME_CONFIG.highVolPct), m20_ext_up: quantile(m20, REGIME_CONFIG.extremeUpPct), m20_ext_down: quantile(m20, REGIME_CONFIG.extremeDownPct) } as const;
  const closes4=c4.map(k=>k.close), m20_4h = momentumSeries(closes4,20); const thrOppose = quantile(m20_4h.map(Math.abs), REGIME_CONFIG.fourHourOpposePct);
  const regimes: MarketRegime[] = new Array(c1.length).fill('SIDEWAYS'); let prev:MarketRegime='SIDEWAYS'; let dwell=0;
  for(let i=0;i<c1.length;i++){
    const m=m20[i], e20=i>=off.ema20?ema20[i-off.ema20]:NaN, e50=i>=off.ema50?ema50[i-off.ema50]:NaN, k=i>=off.ker?ker[i-off.ker]:NaN, r=i>=off.rATR?rATR[i-off.rATR]:NaN, b=i>=off.bbw?bbw[i-off.bbw]:NaN;
    let cand:MarketRegime='SIDEWAYS'; const bull = m>=thr.m20_up && e20>e50 && k>=thr.ker_trend; const bear = m<=thr.m20_down && e20<e50 && k>=thr.ker_trend; if(bull) cand='BULLISH'; else if(bear) cand='BEARISH';
    const volHigh = (r>=thr.ratr_high)||(b>=thr.bbw_high);
    let idx4=0; while(idx4+1<c4.length && c4[idx4+1].time<=c1[i].time) idx4++; const m4=m20_4h[idx4]??0;
    if(cand==='BULLISH' && m4<0 && Math.abs(m4)>=thrOppose && m<thr.m20_ext_up) cand='SIDEWAYS';
    if(cand==='BEARISH' && m4>0 && Math.abs(m4)>=thrOppose && m>thr.m20_ext_down) cand='SIDEWAYS';
    if(cand==='SIDEWAYS' && volHigh) cand='VOLATILE';
    // vote of last 3 bars
    let votes:{[k in MarketRegime]:number}={BULLISH:0,BEARISH:0,SIDEWAYS:0,VOLATILE:0};
    for(let k2=Math.max(0,i-2);k2<=i;k2++){
      const m_=m20[k2], e20_=k2>=off.ema20?ema20[k2-off.ema20]:NaN, e50_=k2>=off.ema50?ema50[k2-off.ema50]:NaN, ker_=k2>=off.ker?ker[k2-off.ker]:NaN, r_=k2>=off.rATR?rATR[k2-off.rATR]:NaN, b_=k2>=off.bbw?bbw[k2-off.bbw]:NaN;
      let c:MarketRegime='SIDEWAYS'; const bull_=m_>=thr.m20_up && e20_>e50_ && ker_>=thr.ker_trend, bear_=m_<=thr.m20_down && e20_<e50_ && ker_>=thr.ker_trend; if(bull_) c='BULLISH'; else if(bear_) c='BEARISH'; const volH=(r_>=thr.ratr_high)||(b_>=thr.bbw_high); if(c==='SIDEWAYS' && volH) c='VOLATILE'; votes[c]++; }
    let voted = (Object.entries(votes).sort((a,b)=>b[1]-a[1])[0][0]) as MarketRegime;
    if(voted!==prev && votes[voted]<2) voted=prev; if(voted!==prev && dwell<REGIME_CONFIG.minDwellBars){ voted=prev; dwell++; } else { dwell=1; }
    regimes[i]=voted; prev=voted;
  }
  return regimes;
}

function sessionOf(ts: number){ const h=new Date(ts).getUTCHours(); return h>=14&&h<21?'us':h>=8&&h<14?'europe':h>=0&&h<8?'asia':'late'; }

async function main(){
  console.log('🚀 Elite 10m Backtest | symbol=BTC/USDT | lookback='+CFG.lookbackDays+'d');
  const ex = new ccxt.binance({ enableRateLimit: true, options: { defaultType: 'future' } });
  console.log('📥 fetch 5m/1h/4h ...');
  const [c5,c1,c4] = await Promise.all([
    fetchTF(ex, CFG.symbol, '5m', CFG.lookbackDays),
    fetchTF(ex, CFG.symbol, '1h', CFG.lookbackDays+5),
    fetchTF(ex, CFG.symbol, '4h', CFG.lookbackDays+20),
  ]);
  console.log(`   5m=${c5.length} 1h=${c1.length} 4h=${c4.length}`);

  console.log('🧭 build regimes (1h) & map to 5m');
  const reg1h = classifyRegime1h(c1,c4);
  let i1=0; const reg5m: MarketRegime[] = new Array(c5.length).fill('SIDEWAYS');
  for(let i=0;i<c5.length;i++){ while(i1+1<c1.length && c1[i1+1].time<=c5[i].time) i1++; reg5m[i]=reg1h[i1] || 'SIDEWAYS'; }

  const closes=c5.map(c=>c.close), highs=c5.map(c=>c.high), lows=c5.map(c=>c.low);
  const rsiArr=RSI.calculate({values:closes,period:14}); const rsiOff=closes.length-rsiArr.length;
  const atrArr=ATR.calculate({high:highs,low:lows,close:closes,period:14}); const atrOff=closes.length-atrArr.length;

  type Code = 'US_OVERBOUGHT'|'RSI_OVERBOUGHT'|'VOL_REBOUND';
  const perf: Record<Code, {signals:number; wins:number}> = {
    US_OVERBOUGHT:{signals:0,wins:0}, RSI_OVERBOUGHT:{signals:0,wins:0}, VOL_REBOUND:{signals:0,wins:0},
  };
  let totalSignals=0, totalWins=0; let lastIdx=-CFG.cooldownBars-1;

  for(let i=30;i<c5.length-CFG.holdBars;i++){
    if(i - lastIdx < CFG.cooldownBars) continue;
    const reg = reg5m[i]; const k=c5[i]; const sess=sessionOf(k.time);

    const mom = (bars:number)=>{ const p = c5[i-bars]?.close ?? k.close; return ((k.close - p)/p)*100; };
    const mom5 = mom(5), mom10 = mom(10);
    const rsiIdx=i-rsiOff; const rsiVal = rsiIdx>=0 ? rsiArr[rsiIdx] : 50;
    const atrIdx=i-atrOff; const atr = atrIdx>=0? atrArr[atrIdx] : 0; const atrPrev = atrIdx>0? atrArr[atrIdx-1] : atr; const atrSpike = atrPrev>0 && atr>atrPrev*1.2;

    // gating helper
    const allow = (code: Code): boolean => {
      if (reg==='BULLISH') return code==='RSI_OVERBOUGHT' || code==='US_OVERBOUGHT';
      if (reg==='SIDEWAYS') return code==='US_OVERBOUGHT' || code==='VOL_REBOUND';
      if (reg==='VOLATILE') return code==='US_OVERBOUGHT';
      if (reg==='BEARISH') return false; // disabled
      return false;
    };

    let picked: {code: Code; dir:'long'|'short'}|null = null;

    // per-regime priority
    const priority = reg==='BULLISH' ? ['RSI_OVERBOUGHT','US_OVERBOUGHT']
                    : reg==='SIDEWAYS' ? ['US_OVERBOUGHT','VOL_REBOUND']
                    : reg==='VOLATILE' ? ['US_OVERBOUGHT'] : [];

    for (const code of priority){
      if (code==='US_OVERBOUGHT'){
        if (sess!=='us') continue;
        const thr = reg==='VOLATILE'?0.9:0.7;
        if (allow('US_OVERBOUGHT') && mom10 > thr){ picked = { code:'US_OVERBOUGHT', dir:'short' }; break; }
      }
      if (code==='RSI_OVERBOUGHT'){
        const thr = 70;
        if (allow('RSI_OVERBOUGHT') && rsiVal > thr){ picked = { code:'RSI_OVERBOUGHT', dir:'short' }; break; }
      }
      if (code==='VOL_REBOUND'){
        if (allow('VOL_REBOUND') && atrSpike && mom5 < -0.3){ picked = { code:'VOL_REBOUND', dir:'long' }; break; }
      }
    }

    if(picked){
      const exit = c5[i+CFG.holdBars].close; const pnl = picked.dir==='long' ? exit - k.close : k.close - exit; const win = pnl>0;
      perf[picked.code].signals++; if(win) perf[picked.code].wins++;
      totalSignals++; if(win) totalWins++;
      lastIdx=i;
    }
  }

  console.log('\n=== Elite 10m Results (90d) ===');
  const entries = Object.entries(perf) as [Code,{signals:number;wins:number}][];
  for(const [code,stats] of entries){ if(stats.signals>0){ const wr = stats.wins/stats.signals*100; console.log(`${code.padEnd(24)} | signals: ${String(stats.signals).padStart(4)} | win: ${String(stats.wins).padStart(4)} | WR: ${wr.toFixed(1)}%`); } }
  const wrTot = totalSignals? (totalWins/totalSignals*100):0; console.log(`\nTotal: signals=${totalSignals}, wins=${totalWins}, WR=${wrTot.toFixed(1)}% (~${(totalSignals/CFG.lookbackDays).toFixed(2)}/day)`);
}

main().catch(e=>{ console.error(e); process.exit(1); });
