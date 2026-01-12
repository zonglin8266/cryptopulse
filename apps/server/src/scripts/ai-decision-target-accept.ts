/**
 * 目标通过率AI裁决 (约70%)
 * - 读取 signals-with-context.json
 * - 计算风险评分: R = w_r*risk + w_h*hazards + w_l*lowTags - w_c*(edge+highTags)
 * - 在R上按70%分位截断，通过<=阈值的样本
 * - 网格搜索 (w_r, w_h, w_l, w_c) 以最大化 EV，胜率次之
 * - 输出 ai-decisions-70.json
 */

import * as fs from 'fs';

interface S {
  id: number; time: number; strategy: string; direction: 'CALL'|'PUT';
  regime: 'BULLISH'|'BEARISH'|'SIDEWAYS'|'VOLATILE'; session: 'asia'|'europe'|'us'|'late';
  rsi: number; mom3: number; mom5: number; mom10: number; volRatio: number;
  bbPosition: number; cvdTrend: number; macdHist: number; trendStrength: number;
  dPrevHigh: number; dPrevLow: number; dVWAP: number; nearRound1k: number; nearRound500: number; nearRound250: number;
  bodyRatio: number; upperWick: number; lowerWick: number; thrust5: number; streakSameDir: number; topOfHourWindow: boolean; fundingWindow: boolean;
  // 可选精简外部特征
  oi?: number|null; oiDelta1?: number|null; oiDelta3?: number|null; oiDelta6?: number|null;
  takerLongShort?: number|null; minutesToFunding?: number; fundingAbs?: number;
  actualWin: boolean;
}

const TARGET_ACCEPT = parseFloat(process.env.ACCEPT || process.argv[2] || '0.70');

function abs(x:number){return Math.abs(x);} 

// 标签体系（与混合脚本一致，做简版）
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
  // 关键位与影线
  if (isCall) {
    if (s.dPrevLow >= -20 && s.dPrevLow <= 40 && s.lowerWick>=0.25 && s.bodyRatio>=0.25) edge+=2;
    if (s.dPrevHigh > 40) risk+=1; // 追高临近前高
  } else {
    if (s.dPrevHigh <= 20 && s.dPrevHigh >= -40 && s.upperWick>=0.25 && s.bodyRatio>=0.25) edge+=2;
    if (s.dPrevLow < -40) risk+=1; // 追低临近前低
  }
  if (isCall && abs(s.dVWAP)<=20 && s.cvdTrend>0) edge+=1;
  if (!isCall && abs(s.dVWAP)<=20 && s.cvdTrend<0) edge+=1;
  if (abs(s.dVWAP)<=5 && s.bodyRatio<0.15) risk+=1; // VWAP缠绕
  const nearRound = Math.min(abs(s.nearRound1k), abs(s.nearRound500), abs(s.nearRound250));
  if (nearRound<=8 && s.bodyRatio<0.12) risk+=1;
  const cont = (isCall && s.mom5>0.2) || (!isCall && s.mom5<-0.2);
  const rev  = (isCall && s.mom5<=0) || (!isCall && s.mom5>=0);
  if (cont && s.thrust5>=0.6) edge+=1; if (rev && s.thrust5<0.5) edge+=1;
  if (cont && s.streakSameDir>=4 && s.bodyRatio>=0.5) risk+=1; // 过度延伸
  if (s.topOfHourWindow) risk+=1; if (s.fundingWindow) risk+=1;
  if (s.bodyRatio<0.08 && (s.upperWick+s.lowerWick)>0.8) risk+=1; // 十字星噪声
  return {edge,risk};
}

function main(){
  const base = fs.existsSync('signals-with-context+oi.json') ? 'signals-with-context+oi.json' : 'signals-with-context.json';
  const signals: S[] = JSON.parse(fs.readFileSync(base,'utf-8'));
  const baseWins = signals.filter(s=>s.actualWin).length;
  console.log(`总信号=${signals.length}, 原始胜率=${(baseWins/signals.length*100).toFixed(1)}%`);

  // 标签统计，定义高/低胜率标签集合（放宽阈值以保证70%通过率可实现）
  const tagStats = new Map<string,{n:number;w:number}>();
  const tagsOf: string[][] = new Array(signals.length);
  signals.forEach((s,idx)=>{
    const tags = bucketize(s); tagsOf[idx]=tags;
    for (const t of tags){ const st = tagStats.get(t) || {n:0,w:0}; st.n++; if (s.actualWin) st.w++; tagStats.set(t, st);} 
  });
  const HI_THR = 0.65, LO_THR = 0.50, MIN_N = 20;
  const hi = new Set<string>(), lo = new Set<string>();
  for (const [t,st] of tagStats){ if (st.n>=MIN_N){ const wr = st.w/st.n; if (wr>=HI_THR) hi.add(t); if (wr<=LO_THR) lo.add(t);} }

  // 预计算特征
  const feats = signals.map((s,idx)=>{
    const er = computeEdgeRisk(s);
    const tags = tagsOf[idx];
    const highCnt = tags.reduce((acc,t)=> acc + (hi.has(t)?1:0), 0);
    const lowCnt  = tags.reduce((acc,t)=> acc + (lo.has(t)?1:0), 0);
    const chasing = (s.direction==='CALL' && s.mom3>0.6 && s.mom5>0.7) || (s.direction==='PUT' && s.mom3<-0.6 && s.mom5<-0.7) ? 1:0;
    const obos = (s.direction==='CALL' && s.rsi>72) || (s.direction==='PUT' && s.rsi<28) ? 1:0;
    const timeHaz = (s.topOfHourWindow?1:0) + (s.fundingWindow?1:0);
    const chop = (abs(s.dVWAP)<=5 && s.bodyRatio<0.15) ? 1:0;
    const keyChop = (Math.min(abs(s.nearRound1k),abs(s.nearRound500),abs(s.nearRound250))<=8 && s.bodyRatio<0.12) ? 1:0;
    // 外部特征(如有)
    let extEdge = 0, extRisk = 0;
    if (Number.isFinite((s as any).oiDelta3)) {
      const d = Number((s as any).oiDelta3);
      if (s.direction==='CALL' && d>0.1) extEdge++;
      if (s.direction==='PUT' && d<-0.1) extEdge++;
      if (s.direction==='CALL' && d<-0.1) extRisk++;
      if (s.direction==='PUT' && d>0.1) extRisk++;
    }
    if (Number.isFinite((s as any).takerLongShort)) {
      const r = Number((s as any).takerLongShort);
      if (s.direction==='CALL' && r>1.1) extEdge++; // 多强配合做多
      if (s.direction==='CALL' && r<0.9) extRisk++;
      if (s.direction==='PUT' && r<0.9) extEdge++;  // 空强配合做空
      if (s.direction==='PUT' && r>1.1) extRisk++;
    }
    if (Number.isFinite((s as any).minutesToFunding)) {
      const m2f = Number((s as any).minutesToFunding);
      if (m2f <= 10) extRisk++;
    }
    if (Number.isFinite((s as any).fundingAbs)) {
      const f = Math.abs(Number((s as any).fundingAbs));
      if (f >= 0.0003) extRisk++;
    }

    const hazards = chasing + obos + timeHaz + chop + keyChop + extRisk;
    // 把extEdge直接并入edge
    er.edge += extEdge; 

    return { s, er, highCnt, lowCnt, hazards };
  });

  type Weights = {wr:number; wh:number; wl:number; wc:number};
  const grid: Weights[] = [];
  for (const wr of [1,2,3]) for (const wh of [1,2]) for (const wl of [1,2,3]) for (const wc of [1,2,3]) grid.push({wr,wh,wl,wc});

  let best:any=null; let bestDecisions:any[]=[];

  for (const W of grid){
    // 风险评分
    const scored = feats.map(f=>({ f, R: W.wr*f.er.risk + W.wh*f.hazards + W.wl*f.lowCnt - W.wc*(f.er.edge + f.highCnt) }));
    scored.sort((a,b)=> a.R - b.R);
    const cutIndex = Math.round(TARGET_ACCEPT * scored.length)-1;
    const threshold = scored[Math.max(0, Math.min(scored.length-1, cutIndex))].R;
    const approved = scored.filter(x=> x.R <= threshold);

    const n = approved.length;
    const wins = approved.filter(x=> x.f.s.actualWin).length;
    const wr = n ? wins/n : 0;
    const ev = n ? (wins*0.85 - (n-wins)*1)/n : 0;
    const acc = n/scored.length;
    // 可配置通过率窗口：±1%
    const low = Math.max(0, TARGET_ACCEPT - 0.01);
    const high = Math.min(1, TARGET_ACCEPT + 0.01);
    if (acc < low || acc > high) continue;
    const score = ev*100 + wr; // EV优先，再兼顾胜率
    if (!best || score > best.score){
      best = {score, acc, wr, ev, W, threshold};
      bestDecisions = approved.map(x=>({ id: x.f.s.id, time: x.f.s.time, approved: true, reasons: [`R=${x.R.toFixed(2)}`, `edge=${x.f.er.edge}`, `risk=${x.f.er.risk}`, `hi=${x.f.highCnt}`, `lo=${x.f.lowCnt}`, `hz=${x.f.hazards}`] }));
    }
  }

  if (!best){
    console.log('未找到满足通过率窗口的权重组合。尝试放宽窗口或调整特征。');
    process.exit(0);
  }

  // 导出70%方案
  const scoredAll = feats.map(f=>({ f, R: best.W.wr*f.er.risk + best.W.wh*f.hazards + best.W.wl*f.lowCnt - best.W.wc*(f.er.edge + f.highCnt) }));
  const threshold = best.threshold;
  const decisions = scoredAll.map(x=>({ id: x.f.s.id, time: x.f.s.time, approved: x.R <= threshold, reasons: [`R=${x.R.toFixed(2)}`] }));
  const approved = decisions.filter(d=>d.approved);
  const n = approved.length;
  const wins = approved.filter(d=> feats.find(f=>f.s.id===d.id)!.s.actualWin).length;
  const wr = n? wins/n : 0; const ev = n? (wins*0.85 - (n-wins)*1)/n : 0;

  const pct = Math.round(TARGET_ACCEPT*100);
  const out = `ai-decisions-${pct}.json`;
  fs.writeFileSync(out, JSON.stringify(decisions, null, 2));
  console.log(`✅ 目标通过率方案已生成: ${out}`);
  console.log(`   通过率: ${(n/feats.length*100).toFixed(1)}% | 胜率: ${(wr*100).toFixed(1)}% | EV: ${(ev*100).toFixed(1)}%`);
  console.log(`   最优权重: ${JSON.stringify(best.W)} | 阈值: ${threshold.toFixed(2)} | 实际通过数: ${n}`);
}

main();
