/**
 * 接受率-胜率前沿扫描 (Frontier)
 * 约束：减少X%频率 => 胜率至少提高 (X/30%)*5% （相对基线）
 * 目标：在满足约束下最大化 EV，并导出裁决集
 */

import * as fs from 'fs';

interface S {
  id: number; time: number; strategy: string; direction: 'CALL'|'PUT';
  regime: 'BULLISH'|'BEARISH'|'SIDEWAYS'|'VOLATILE'; session: 'asia'|'europe'|'us'|'late';
  rsi: number; mom3: number; mom5: number; mom10: number; volRatio: number;
  bbPosition: number; cvdTrend: number; macdHist: number; trendStrength: number;
  dPrevHigh: number; dPrevLow: number; dVWAP: number; nearRound1k: number; nearRound500: number; nearRound250: number;
  bodyRatio: number; upperWick: number; lowerWick: number; thrust5: number; streakSameDir: number; topOfHourWindow: boolean; fundingWindow: boolean;
  // 可选外部精简特征
  oi?: number|null; oiDelta1?: number|null; oiDelta3?: number|null; oiDelta6?: number|null;
  takerLongShort?: number|null; minutesToFunding?: number; fundingAbs?: number;
  actualWin: boolean;
}

function abs(x:number){return Math.abs(x);} 

function bucketize(s: S){
  const tags: string[] = [];
  tags.push(`STRAT_${s.strategy}_${s.regime}_${s.session}`);
  const v = s.dVWAP; const vTag = abs(v)<=10 ? 'NEAR' : (v>10?'ABOVE':'BELOW'); tags.push(`VWAP_${s.direction}_${vTag}`);
  const hi = s.dPrevHigh; const lo = s.dPrevLow;
  const hiBand = hi>40?'ABOVE': hi<-40?'BELOW':'NEAR';
  const loBand = lo>40?'ABOVE': lo<-40?'BELOW':'NEAR';
  tags.push(`PREVHI_${s.direction}_${hiBand}`);
  tags.push(`PREVLO_${s.direction}_${loBand}`);
  const nearRound = Math.min(abs(s.nearRound1k), abs(s.nearRound500), abs(s.nearRound250));
  tags.push(`ROUND_${nearRound<=8?'NEAR':'FAR'}`);
  const bodyTag = s.bodyRatio>=0.5?'WIDE': s.bodyRatio>=0.25?'MID':'THIN';
  tags.push(`K_${bodyTag}`);
  tags.push(`SESSION_${s.session}`);
  return tags;
}

function computeEdgeRisk(s: S){
  let edge=0, risk=0; const isCall = s.direction==='CALL';
  if (isCall) {
    if (s.dPrevLow >= -20 && s.dPrevLow <= 40 && s.lowerWick>=0.25 && s.bodyRatio>=0.25) edge+=2;
    if (s.dPrevHigh > 40) risk+=1;
  } else {
    if (s.dPrevHigh <= 20 && s.dPrevHigh >= -40 && s.upperWick>=0.25 && s.bodyRatio>=0.25) edge+=2;
    if (s.dPrevLow < -40) risk+=1;
  }
  if (isCall && abs(s.dVWAP)<=20 && s.cvdTrend>0) edge+=1;
  if (!isCall && abs(s.dVWAP)<=20 && s.cvdTrend<0) edge+=1;
  if (abs(s.dVWAP)<=5 && s.bodyRatio<0.15) risk+=1;
  const nearRound = Math.min(abs(s.nearRound1k), abs(s.nearRound500), abs(s.nearRound250));
  if (nearRound<=8 && s.bodyRatio<0.12) risk+=1;
  const cont = (isCall && s.mom5>0.2) || (!isCall && s.mom5<-0.2);
  const rev  = (isCall && s.mom5<=0) || (!isCall && s.mom5>=0);
  if (cont && s.thrust5>=0.6) edge+=1; if (rev && s.thrust5<0.5) edge+=1;
  if (cont && s.streakSameDir>=4 && s.bodyRatio>=0.5) risk+=1;
  if (s.topOfHourWindow) risk+=1; if (s.fundingWindow) risk+=1;

  // 外部精简特征
  if (Number.isFinite((s as any).oiDelta3)) {
    const d = Number((s as any).oiDelta3);
    if (isCall && d>0.1) edge++;
    if (!isCall && d<-0.1) edge++;
    if (isCall && d<-0.1) risk++;
    if (!isCall && d>0.1) risk++;
  }
  if (Number.isFinite((s as any).takerLongShort)) {
    const r = Number((s as any).takerLongShort);
    if (isCall && r>1.1) edge++;
    if (isCall && r<0.9) risk++;
    if (!isCall && r<0.9) edge++;
    if (!isCall && r>1.1) risk++;
  }
  if (Number.isFinite((s as any).minutesToFunding)) { const m2f = Number((s as any).minutesToFunding); if (m2f <= 10) risk++; }
  if (Number.isFinite((s as any).fundingAbs)) { const f = Math.abs(Number((s as any).fundingAbs)); if (f >= 0.0003) risk++; }

  return {edge,risk};
}

function main(){
  const baseFile = fs.existsSync('signals-with-context+oi.json') ? 'signals-with-context+oi.json' : 'signals-with-context.json';
  const signals: S[] = JSON.parse(fs.readFileSync(baseFile,'utf-8'));
  const N = signals.length; const baseWins = signals.filter(s=>s.actualWin).length;
  const baseWR = baseWins/N; // 0.575

  // 标签统计
  const tagStats = new Map<string,{n:number;w:number}>();
  const tagsOf: string[][] = new Array(N);
  signals.forEach((s,idx)=>{
    const tags = bucketize(s); tagsOf[idx]=tags;
    for (const t of tags){ const st = tagStats.get(t) || {n:0,w:0}; st.n++; if (s.actualWin) st.w++; tagStats.set(t, st);} 
  });
  const MIN_N = 20, HI_THR = 0.65, LO_THR = 0.50;
  const hi = new Set<string>(), lo = new Set<string>();
  for (const [t,st] of tagStats){ if (st.n>=MIN_N){ const wr = st.w/st.n; if (wr>=HI_THR) hi.add(t); if (wr<=LO_THR) lo.add(t);} }

  // 特征与风控分
  const feats = signals.map((s,idx)=>{
    const er = computeEdgeRisk(s);
    const tags = tagsOf[idx];
    const highCnt = tags.reduce((acc,t)=> acc + (hi.has(t)?1:0), 0);
    const lowCnt  = tags.reduce((acc,t)=> acc + (lo.has(t)?1:0), 0);
    // 追高/追低等显式风险
    const chasing = (s.direction==='CALL' && s.mom3>0.6 && s.mom5>0.7) || (s.direction==='PUT' && s.mom3<-0.6 && s.mom5<-0.7) ? 1:0;
    const obos = (s.direction==='CALL' && s.rsi>72) || (s.direction==='PUT' && s.rsi<28) ? 1:0;
    const timeHaz = (s.topOfHourWindow?1:0) + (s.fundingWindow?1:0);
    const chop = (Math.abs(s.dVWAP)<=5 && s.bodyRatio<0.15) ? 1:0;
    const keyChop = (Math.min(abs(s.nearRound1k),abs(s.nearRound500),abs(s.nearRound250))<=8 && s.bodyRatio<0.12) ? 1:0;
    const hazards = chasing + obos + timeHaz + chop + keyChop;
    return { s, er, highCnt, lowCnt, hazards };
  });

  type W = {wr:number; wh:number; wl:number; wc:number};
  const grid: W[] = [];
  for (const wr of [1,2,3]) for (const wh of [1,2]) for (const wl of [1,2,3]) for (const wc of [1,2,3]) grid.push({wr,wh,wl,wc});

  let best:any=null;

  for (const W of grid){
    const scored = feats.map(f=>({ f, R: W.wr*f.er.risk + W.wh*f.hazards + W.wl*f.lowCnt - W.wc*(f.er.edge + f.highCnt) }))
                        .sort((a,b)=> a.R - b.R); // R越小越好

    for (let acc=0.50; acc<=0.90; acc+=0.02){
      const cutIndex = Math.round(acc * scored.length) - 1;
      const thr = scored[Math.max(0, Math.min(scored.length-1, cutIndex))].R;
      const approved = scored.filter(x=> x.R <= thr);
      const n = approved.length; const wins = approved.filter(x=> x.f.s.actualWin).length;
      const wr = n? wins/n : 0; const ev = n? (wins*0.85 - (n-wins)*1)/n : 0;
      const reduction = 1 - acc; // e.g. 0.30
      const reqLift = 0.05 * (reduction / 0.30); // 线性放缩
      const needWR = baseWR + reqLift; // 最低需要达到的胜率
      if (wr + 1e-9 < needWR) continue; // 不满足质量约束
      const score = ev; // 在满足约束前提下最大化EV
      if (!best || score > best.score){ best = {score, W, acc, wr, ev, thr, n}; }
    }
  }

  if (!best){
    console.log('❌ 未找到满足质量约束（频率-胜率权衡）的方案。建议：允许外部特征 OI/Taker/资金费后再试，或放宽频率减少幅度。');
    process.exit(0);
  }

  // 导出最优方案
  console.log(`✅ 最优方案: 接受率 ${(best.acc*100).toFixed(1)}% | 胜率 ${(best.wr*100).toFixed(1)}% | EV ${(best.ev*100).toFixed(1)}% | 权重 ${JSON.stringify(best.W)} | 阈值 ${best.thr.toFixed(2)} | 数量 ${best.n}`);
  const baseFile2 = fs.existsSync('signals-with-context+oi.json') ? 'signals-with-context+oi.json' : 'signals-with-context.json';
  const signals2: S[] = JSON.parse(fs.readFileSync(baseFile2,'utf-8'));
  const feats2 = signals2.map((s,idx)=>{
    const er = computeEdgeRisk(s);
    const tags = bucketize(s);
    const highCnt = tags.reduce((acc,t)=> acc + (hi.has(t)?1:0), 0);
    const lowCnt  = tags.reduce((acc,t)=> acc + (lo.has(t)?1:0), 0);
    const chasing = (s.direction==='CALL' && s.mom3>0.6 && s.mom5>0.7) || (s.direction==='PUT' && s.mom3<-0.6 && s.mom5<-0.7) ? 1:0;
    const obos = (s.direction==='CALL' && s.rsi>72) || (s.direction==='PUT' && s.rsi<28) ? 1:0;
    const timeHaz = (s.topOfHourWindow?1:0) + (s.fundingWindow?1:0);
    const chop = (Math.abs(s.dVWAP)<=5 && s.bodyRatio<0.15) ? 1:0;
    const keyChop = (Math.min(abs(s.nearRound1k),abs(s.nearRound500),abs(s.nearRound250))<=8 && s.bodyRatio<0.12) ? 1:0;
    const hazards = chasing + obos + timeHaz + chop + keyChop;
    return { s, er, highCnt, lowCnt, hazards };
  });
  const scored2 = feats2.map(f=>({ f, R: best.W.wr*f.er.risk + best.W.wh*f.hazards + best.W.wl*f.lowCnt - best.W.wc*(f.er.edge + f.highCnt) }))
                        .sort((a,b)=> a.R - b.R);
  const cutIdx = Math.round(best.acc * scored2.length) - 1; const thr = scored2[Math.max(0, Math.min(scored2.length-1, cutIdx))].R;
  const decisions = scored2.map(x=>({ id: x.f.s.id, time: x.f.s.time, approved: x.R <= thr, reasons: [`R=${x.R.toFixed(2)}`] }));
  fs.writeFileSync('ai-decisions-frontier.json', JSON.stringify(decisions, null, 2));
  console.log('✅ 已保存 ai-decisions-frontier.json');
}

main();
