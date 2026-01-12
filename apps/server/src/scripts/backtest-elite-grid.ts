/**
 * Grid backtest: strategy × regime × session (10m hold)
 * - Regime detection: 1h indicator method with 4h anchor (same as prod)
 * - Data: fetch up to LOOKBACK_DAYS (default 90) once, then evaluate 30/60/90 windows
 * - Strategies:
 *   US_OVERBOUGHT(thr in {0.7,0.8,0.9}) => PUT when session=US and mom10>thr
 *   RSI_OVERBOUGHT(thr in {70,75}) => PUT when rsi>thr
 *   VOL_REBOUND(atrFactor in {1.2,1.3}, drop in {-0.3,-0.5}) => CALL when ATR spike and mom5<drop
 */

import ccxt from 'ccxt';
import { RSI, ATR, EMA, BollingerBands } from 'technicalindicators';

type Regime = 'BULLISH'|'BEARISH'|'SIDEWAYS'|'VOLATILE';
interface Candle { time:number; open:number; high:number; low:number; close:number; volume:number; }

const CFG = {
  symbol: 'BTC/USDT',
  lookbackDays: parseInt(process.env.LOOKBACK_DAYS || '90',10),
  holdBars: 2, // 10m
  cooldownBars: 1,
  minSignals: 30,
};

const REGIME_CONFIG = { highVolPct:0.8, trendUpPct:0.65, trendDownPct:0.35, extremeUpPct:0.9, extremeDownPct:0.1, fourHourOpposePct:0.7, minDwellBars:3 } as const;

function sleep(ms:number){ return new Promise(r=>setTimeout(r,ms)); }
async function fetchTF(ex: ccxt.binance, symbol:string, tf:string, days:number){
  const since = Date.now() - days*24*60*60*1000; const out:Candle[]=[]; let cursor=since;
  while(true){ const batch=await ex.fetchOHLCV(symbol, tf, cursor, 1500); if(!batch.length) break; for(const b of batch){ out.push({time:b[0] as number, open:b[1] as number, high:b[2] as number, low:b[3] as number, close:b[4] as number, volume:b[5] as number}); } cursor=(batch[batch.length-1][0] as number)+1; if(batch.length<1500) break; await sleep(40);} return out; }

function q(arr:number[],p:number){ const a=arr.filter(Number.isFinite).slice().sort((x,y)=>x-y); if(!a.length) return 0; const i=Math.min(a.length-1, Math.max(0, Math.floor((a.length-1)*p))); return a[i]; }
function momSeries(v:number[], n:number){ const out:number[]=[]; for(let i=0;i<v.length;i++){ if(i<n){ out.push(NaN); continue; } out.push((v[i]-v[i-n])/v[i-n]*100); } return out; }
function kerSeries(v:number[], n:number){ const out:number[]=[]; for(let i=0;i<v.length;i++){ if(i<n){ out.push(NaN); continue; } const ch=Math.abs(v[i]-v[i-n]); let vol=0; for(let j=i-n+1;j<=i;j++) vol+=Math.abs(v[j]-v[j-1]); out.push(vol===0?0:ch/vol); } return out; }

function classifyRegime1h(c1:Candle[], c4:Candle[]): Regime[]{
  const closes=c1.map(k=>k.close), highs=c1.map(k=>k.high), lows=c1.map(k=>k.low);
  const m20=momSeries(closes,20), ema20=EMA.calculate({values:closes,period:20}), ema50=EMA.calculate({values:closes,period:50}), ker=kerSeries(closes,20);
  const atr=ATR.calculate({high:highs,low:lows,close:closes,period:14}); const rATR=atr.map((a,i)=>a/closes[i+(closes.length-atr.length)]);
  const bb=BollingerBands.calculate({values:closes,period:20,stdDev:2}); const bbw=bb.map(x=>(x.upper-x.lower)/(x.middle||1));
  const off={ e20:closes.length-ema20.length, e50:closes.length-ema50.length, ker:closes.length-ker.length, r:closes.length-rATR.length, b:closes.length-bbw.length };
  const thr={ up:q(m20,REGIME_CONFIG.trendUpPct), dn:q(m20,REGIME_CONFIG.trendDownPct), ker:q(ker,REGIME_CONFIG.trendUpPct), ratr:q(rATR,REGIME_CONFIG.highVolPct), bbw:q(bbw,REGIME_CONFIG.highVolPct), eup:q(m20,REGIME_CONFIG.extremeUpPct), edn:q(m20,REGIME_CONFIG.extremeDownPct) };
  const m20_4=momSeries(c4.map(k=>k.close),20); const thrOpp=q(m20_4.map(Math.abs), REGIME_CONFIG.fourHourOpposePct);
  const out:Regime[]=new Array(c1.length).fill('SIDEWAYS'); let prev:Regime='SIDEWAYS'; let dwell=0;
  for(let i=0;i<c1.length;i++){
    const m=m20[i], e20=i>=off.e20?ema20[i-off.e20]:NaN, e50=i>=off.e50?ema50[i-off.e50]:NaN, k=i>=off.ker?ker[i-off.ker]:NaN, r=i>=off.r?rATR[i-off.r]:NaN, b=i>=off.b?bbw[i-off.b]:NaN;
    let cand:Regime='SIDEWAYS'; const bull=m>=thr.up && e20>e50 && k>=thr.ker, bear=m<=thr.dn && e20<e50 && k>=thr.ker; if(bull) cand='BULLISH'; else if(bear) cand='BEARISH';
    const volHigh = (r>=thr.ratr)||(b>=thr.bbw); let idx4=0; while(idx4+1<c4.length && c4[idx4+1].time<=c1[i].time) idx4++; const m4=m20_4[idx4]??0;
    if(cand==='BULLISH' && m4<0 && Math.abs(m4)>=thrOpp && m<thr.eup) cand='SIDEWAYS';
    if(cand==='BEARISH' && m4>0 && Math.abs(m4)>=thrOpp && m>thr.edn) cand='SIDEWAYS';
    if(cand==='SIDEWAYS' && volHigh) cand='VOLATILE';
    // vote over last 3
    let votes:{[k in Regime]:number}={BULLISH:0,BEARISH:0,SIDEWAYS:0,VOLATILE:0};
    for(let k2=Math.max(0,i-2);k2<=i;k2++){ const m_=m20[k2], e20_=k2>=off.e20?ema20[k2-off.e20]:NaN, e50_=k2>=off.e50?ema50[k2-off.e50]:NaN, ker_=k2>=off.ker?ker[k2-off.ker]:NaN, r_=k2>=off.r?rATR[k2-off.r]:NaN, b_=k2>=off.b?bbw[k2-off.b]:NaN; let c:Regime='SIDEWAYS'; const bull_=m_>=thr.up&&e20_>e50_&&ker_>=thr.ker, bear_=m_<=thr.dn&&e20_<e50_&&ker_>=thr.ker; if(bull_) c='BULLISH'; else if(bear_) c='BEARISH'; const volH=(r_>=thr.ratr)||(b_>=thr.bbw); if(c==='SIDEWAYS'&&volH) c='VOLATILE'; votes[c]++; }
    let voted = (Object.entries(votes).sort((a,b)=>b[1]-a[1])[0][0]) as Regime; if(voted!==prev && votes[voted]<2) voted=prev; if(voted!==prev && dwell<REGIME_CONFIG.minDwellBars){ voted=prev; dwell++; } else { dwell=1; }
    out[i]=voted; prev=voted;
  }
  return out;
}

function sessionOf(ts:number){ const h=new Date(ts).getUTCHours(); return h>=14&&h<21?'us':h>=8&&h<14?'europe':h>=0&&h<8?'asia':'late'; }

async function main(){
  console.log('🚀 Elite Grid Backtest (10m)');
  const ex=new ccxt.binance({ enableRateLimit:true, options:{ defaultType:'future' } });
  console.log('📥 Fetching data...');
  const [c5,c1,c4]=await Promise.all([
    fetchTF(ex, CFG.symbol, '5m', CFG.lookbackDays),
    fetchTF(ex, CFG.symbol, '1h', CFG.lookbackDays+5),
    fetchTF(ex, CFG.symbol, '4h', CFG.lookbackDays+20),
  ]);
  console.log(`   5m=${c5.length} 1h=${c1.length} 4h=${c4.length}`);

  const reg1h=classifyRegime1h(c1,c4);
  let i1=0; const reg5m:Regime[]=new Array(c5.length).fill('SIDEWAYS');
  for(let i=0;i<c5.length;i++){ while(i1+1<c1.length && c1[i1+1].time<=c5[i].time) i1++; reg5m[i]=reg1h[i1]||'SIDEWAYS'; }

  const closes=c5.map(x=>x.close), highs=c5.map(x=>x.high), lows=c5.map(x=>x.low);
  const rsiArr=RSI.calculate({values:closes,period:14}); const rsiOff=closes.length-rsiArr.length;
  const atrArr=ATR.calculate({high:highs,low:lows,close:closes,period:14}); const atrOff=closes.length-atrArr.length;

  // parameter grids
  const usThrs=[0.7,0.8,0.9];
  const rsiThrs=[70,75];
  const volAtr=[1.2,1.3];
  const volDrop=[-0.3,-0.5];
  const windows=[30,60,90];

  type Key = string; type Stat={signals:number; wins:number};

  for(const win of windows){
    const startTs = Date.now() - win*24*60*60*1000;
    console.log(`\n===== Window: ${win}d =====`);
    const stats=new Map<Key,Stat>();

    function add(key:Key, win:boolean){ const s=stats.get(key)||{signals:0,wins:0}; s.signals++; if(win) s.wins++; stats.set(key,s); }

    // iterate bars
    for(let i=30;i<c5.length-CFG.holdBars;i++){
      if (c5[i].time < startTs) continue;
      const sess=sessionOf(c5[i].time); const reg=reg5m[i]; if(sess==='asia') continue; // 可选：跳过亚盘
      const rsiIdx=i-rsiOff; const rsiVal=rsiIdx>=0?rsiArr[rsiIdx]:50;
      const atrIdx=i-atrOff; const atr=atrIdx>=0?atrArr[atrIdx]:0; const atrPrev=atrIdx>0?atrArr[atrIdx-1]:atr; const spike = atrPrev>0 && atr>atrPrev;
      const mom=(n:number)=>{ const p=c5[i-n]?.close ?? c5[i].close; return ((c5[i].close-p)/p)*100; };
      const mom5=mom(5), mom10=mom(10);
      const exit=c5[i+CFG.holdBars].close;

      // US_OVERBOUGHT
      if(sess==='us'){
        for(const thr of usThrs){ if(mom10>thr){ const pnl = c5[i].close - exit; const winL=pnl>0; add(`US_OVERBOUGHT|thr=${thr}|reg=${reg}|sess=${sess}`, winL); } }
      }
      // RSI_OVERBOUGHT
      for(const thr of rsiThrs){ if(rsiVal>thr){ const pnl = c5[i].close - exit; const winL=pnl>0; add(`RSI_OVERBOUGHT|thr=${thr}|reg=${reg}|sess=${sess}`, winL); } }
      // VOL_REBOUND
      for(const a of volAtr){ for(const d of volDrop){ if(atrPrev>0 && atr>atrPrev*a && mom5<d){ const pnl = exit - c5[i].close; const winL=pnl>0; add(`VOL_REBOUND|atr=${a}|drop=${d}|reg=${reg}|sess=${sess}`, winL); } } }
    }

    // summarize per (strategy,regime,session)
    const rows:[string,Stat][]=Array.from(stats.entries());
    const filtered=rows.filter(([k,v])=>v.signals>=CFG.minSignals);
    filtered.sort((a,b)=> (b[1].wins/b[1].signals) - (a[1].wins/a[1].signals));

    console.log(`Top combos (min signals ${CFG.minSignals}):`);
    for(const [k,v] of filtered.slice(0,20)){
      const wr=(v.wins/v.signals*100).toFixed(1);
      console.log(`${k.padEnd(40)} | n=${String(v.signals).padStart(4)} | WR=${wr}%`);
    }
  }
}

main().catch(e=>{ console.error(e); process.exit(1); });
