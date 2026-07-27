/**
 * AI 决策（混合版）：
 * - 学习“高胜率标签”（策略/会话/关键位/昨日高低/VWAP/形态等离散标签）
 * - 结合 Edge/Risk 解释特征，联合筛选
 * - 扫描参数以寻找 85%-90% 胜率下的可接受样本量
 */

import * as fs from 'fs';

interface S {
  id: number; time: number; symbol: string; price: number;
  strategy: string; direction: 'CALL' | 'PUT'; regime: 'BULLISH'|'BEARISH'|'SIDEWAYS'|'VOLATILE'; session: 'asia'|'europe'|'us'|'late';
  rsi: number; mom3: number; mom5: number; mom10: number; volRatio: number; bbPosition: number; cvdTrend: number; macdHist: number; trendStrength: number;
  dPrevHigh: number; dPrevLow: number; dVWAP: number; nearRound1k: number; nearRound500: number; nearRound250: number;
  bodyRatio: number; upperWick: number; lowerWick: number; thrust5: number; streakSameDir: number; topOfHourWindow: boolean; fundingWindow: boolean;
  actualWin: boolean;
}

function abs(x:number){return Math.abs(x);} 

function bucketize(s: S){
  const tags: string[] = [];
  // 基本组合
  tags.push(`STRAT_${s.strategy}_${s.regime}_${s.session}`);
  tags.push(`DIR_${s.direction}_${s.regime}`);
  // VWAP 相对位置
  const v = s.dVWAP; const vTag = abs(v)<=10 ? 'NEAR' : (v>10?'ABOVE':'BELOW'); tags.push(`VWAP_${s.direction}_${vTag}`);
  // 昨日高/低相对
  const hi = s.dPrevHigh; const lo = s.dPrevLow;
  const hiBand = hi>40?'ABOVE': hi<-40?'BELOW':'NEAR';
  const loBand = lo>40?'ABOVE': lo<-40?'BELOW':'NEAR';
  tags.push(`PREVHI_${s.direction}_${hiBand}`);
  tags.push(`PREVLO_${s.direction}_${loBand}`);
  // 圆整价
  const nearRound = Math.min(abs(s.nearRound1k), abs(s.nearRound500), abs(s.nearRound250));
  tags.push(`ROUND_${nearRound<=8?'NEAR':'FAR'}`);
  // 形态
  const wickDom = s.upperWick> s.lowerWick ? 'UPPER' : 'LOWER';
  const bodyTag = s.bodyRatio>=0.5?'WIDE': s.bodyRatio>=0.25?'MID':'THIN';
  tags.push(`K_${wickDom}_${bodyTag}`);
  // 推进结构
  const thrustTag = s.thrust5>=0.7?'STRONG': s.thrust5>=0.4?'MED':'WEAK';
  tags.push(`THRUST_${s.direction}_${thrustTag}`);
  // 会话时间窗
  tags.push(`SESSION_${s.session}`);
  return tags;
}

function computeEdgeRisk(s: S){
  let edge=0, risk=0; const pos: string[] = [], neg: string[]=[];
  const isCall = s.direction==='CALL';
  // 关键位反应
  if (isCall) {
    if (s.dPrevLow >= -20 && s.dPrevLow <= 40 && s.lowerWick>=0.25 && s.bodyRatio>=0.25) { edge+=2; pos.push('昨日低企稳'); }
  } else {
    if (s.dPrevHigh <= 20 && s.dPrevHigh >= -40 && s.upperWick>=0.25 && s.bodyRatio>=0.25) { edge+=2; pos.push('昨日高受阻'); }
  }
  // VWAP + CVD
  if (isCall && abs(s.dVWAP)<=20 && s.cvdTrend>0) { edge+=1; }
  if (!isCall && abs(s.dVWAP)<=20 && s.cvdTrend<0) { edge+=1; }
  if (abs(s.dVWAP)<=5 && s.bodyRatio<0.15) { risk+=1; }
  // 圆整价
  const nearRound = Math.min(abs(s.nearRound1k), abs(s.nearRound500), abs(s.nearRound250));
  if (nearRound<=8) {
    if (isCall && s.lowerWick> s.upperWick) edge+=1; else if (!isCall && s.upperWick> s.lowerWick) edge+=1;
    if (s.bodyRatio<0.12) risk+=1;
  }
  // 推进/回撤
  const cont = (isCall && s.mom5>0.2) || (!isCall && s.mom5<-0.2);
  const rev  = (isCall && s.mom5<=0) || (!isCall && s.mom5>=0);
  if (cont && s.thrust5>=0.6) edge+=1; if (rev && s.thrust5<0.5) edge+=1;
  if (cont && s.streakSameDir>=4 && s.bodyRatio>=0.5) risk+=1;
  // 时间窗
  if (s.topOfHourWindow) risk+=1; if (s.fundingWindow) risk+=1;
  // 噪声
  if (s.bodyRatio<0.08 && (s.upperWick + s.lowerWick)>0.8) risk+=1;
  return {edge,risk};
}

function main(){
  const signals: S[] = JSON.parse(fs.readFileSync('signals-with-context.json','utf-8'));
  const baseWins = signals.filter(s=>s.actualWin).length;
  console.log(`总信号=${signals.length}, 原始胜率=${(baseWins/signals.length*100).toFixed(1)}%`);

  // 建桶
  const tagStats = new Map<string,{n:number;w:number}>();
  const tagsOf: string[][] = new Array(signals.length);
  signals.forEach((s,idx)=>{
    const tags = bucketize(s); tagsOf[idx]=tags;
    for (const t of tags){ const st = tagStats.get(t) || {n:0,w:0}; st.n++; if (s.actualWin) st.w++; tagStats.set(t, st);} 
  });

  // 扫描参数
  const highThrList = [0.70, 0.75, 0.80, 0.85];
  const minCountList = [20, 30, 50];
  const needHighMatchesList = [1, 2];
  const eMinList = [1,2,3];
  const rMaxList = [0,1];

  let best:any=null;
  let bestSets:any=null;

  for (const highThr of highThrList){
    for (const minN of minCountList){
      // 生成高胜率/低胜率标签集合
      const hi = new Set<string>(); const lo = new Set<string>();
      for (const [t,st] of tagStats){
        if (st.n < minN) continue;
        const wr = st.w/st.n;
        if (wr >= highThr) hi.add(t);
        if (wr <= 0.45) lo.add(t);
      }

      for (const needHigh of needHighMatchesList){
        for (const eMin of eMinList){
          for (const rMax of rMaxList){
            const decided = signals.map((s,idx)=>({s, idx, tags: tagsOf[idx], er: computeEdgeRisk(s)}))
              .filter(x=>{
                const highCnt = x.tags.reduce((acc,t)=> acc + (hi.has(t)?1:0), 0);
                const lowHit  = x.tags.some(t=> lo.has(t));
                const passLR = (highCnt >= needHigh) && !lowHit;
                const passER = x.er.edge >= eMin && x.er.risk <= rMax;
                return passLR && passER;
              });
            const n = decided.length; if (!n) continue;
            const w = decided.filter(x=>x.s.actualWin).length;
            const wr = w/n; const ev = (w*0.85 - (n-w)*1)/n;
            const label = `thr=${highThr}, minN=${minN}, needHigh=${needHigh}, eMin=${eMin}, rMax=${rMax}`;
            console.log(`\n${label} => 通过 ${n} (${(n/signals.length*100).toFixed(1)}%), 胜率 ${(wr*100).toFixed(1)}%, EV ${(ev*100).toFixed(1)}%`);
            const score = (wr>=0.85?2:0) + ev; // 优先是否达成85%胜率，其次EV
            if (!best || score > best.score) { best = {score, label, n, wr, ev}; bestSets = {hi, lo, needHigh, eMin, rMax}; }
          }
        }
      }
    }
  }

  if (best && bestSets){
    console.log(`\n✅ 最优方案: ${best.label} | 接受 ${best.n} | 胜率 ${(best.wr*100).toFixed(1)}% | EV ${(best.ev*100).toFixed(1)}%`);

    // 产出最终AI决策文件
    const decisions = signals.map((s, idx) => {
      const tags = tagsOf[idx];
      const er = computeEdgeRisk(s);
      const highCnt = tags.reduce((acc,t)=> acc + (bestSets.hi.has(t)?1:0), 0);
      const lowHit  = tags.some(t=> bestSets.lo.has(t));
      const passLR = (highCnt >= bestSets.needHigh) && !lowHit;
      const passER = er.edge >= bestSets.eMin && er.risk <= bestSets.rMax;
      const approved = passLR && passER;
      return {
        id: s.id,
        time: s.time,
        strategy: s.strategy,
        direction: s.direction,
        regime: s.regime,
        session: s.session,
        approved,
        reasons: approved ? [
          `highTags=${highCnt} (need>=${bestSets.needHigh})`,
          `edge=${er.edge} risk=${er.risk}`
        ] : [
          `lowTagHit=${lowHit}`,
          `highTags=${highCnt} edge=${er.edge} risk=${er.risk}`
        ]
      };
    });
    const wins = decisions.filter(d=>d.approved).map(d=>signals.find(s=>s.id===d.id)!).filter(s=>s.actualWin).length;
    const n = decisions.filter(d=>d.approved).length;
    const wr = n? wins/n : 0;
    console.log(`\n📦 导出决策: 批准 ${n} | 胜率 ${(wr*100).toFixed(1)}%`);
    fs.writeFileSync('ai-decisions.json', JSON.stringify(decisions, null, 2));
    console.log('✅ 已保存 ai-decisions.json');
  }
}

main();
