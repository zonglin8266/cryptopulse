/**
 * 目标：在不引入外部数据的前提下，显著提升70%通过率下的胜率
 * 方法：基于标签的对数几率加和（naive log-odds），自动学习每个标签的权重
 * - 输入：signals-with-context.json
 * - 过程：
 *   1) 构造离散标签（策略/会话/关键位/VWAP/形态/推进/风险窗等）
 *   2) 对每个标签计算平滑对数几率：log((w+α)/(n-w+α)) - log((p0+α)/(1-p0+α))
 *   3) 样本得分 = Σ(tagWeight) + 人工风险项（小幅惩罚），按70%分位截断
 * - 输出：ai-decisions-70-logodds.json
 */

import * as fs from 'fs';

interface S {
  id: number; time: number; strategy: string; direction: 'CALL'|'PUT';
  regime: 'BULLISH'|'BEARISH'|'SIDEWAYS'|'VOLATILE'; session: 'asia'|'europe'|'us'|'late';
  rsi: number; mom3: number; mom5: number; mom10: number; volRatio: number;
  bbPosition: number; cvdTrend: number; macdHist: number; trendStrength: number;
  dPrevHigh: number; dPrevLow: number; dVWAP: number; nearRound1k: number; nearRound500: number; nearRound250: number;
  bodyRatio: number; upperWick: number; lowerWick: number; thrust5: number; streakSameDir: number; topOfHourWindow: boolean; fundingWindow: boolean;
  actualWin: boolean;
}

function abs(x:number){return Math.abs(x);} 

function bucketize(s: S){
  const tags: string[] = [];
  // 基本
  tags.push(`STRAT_${s.strategy}`);
  tags.push(`DIR_${s.direction}`);
  tags.push(`REG_${s.regime}`);
  tags.push(`SES_${s.session}`);
  tags.push(`STRAT_REG_${s.strategy}_${s.regime}`);
  tags.push(`STRAT_SES_${s.strategy}_${s.session}`);

  // VWAP 与昨日高低
  const v = s.dVWAP; const vTag = abs(v)<=10 ? 'NEAR' : (v>10?'ABOVE':'BELOW'); tags.push(`VWAP_${s.direction}_${vTag}`);
  const hi = s.dPrevHigh; const lo = s.dPrevLow;
  const hiBand = hi>40?'ABOVE': hi<-40?'BELOW':'NEAR';
  const loBand = lo>40?'ABOVE': lo<-40?'BELOW':'NEAR';
  tags.push(`PREVHI_${s.direction}_${hiBand}`);
  tags.push(`PREVLO_${s.direction}_${loBand}`);

  // 圆整价近远 + 形态
  const nearRound = Math.min(abs(s.nearRound1k), abs(s.nearRound500), abs(s.nearRound250));
  tags.push(`ROUND_${nearRound<=8?'NEAR':'FAR'}`);
  const wickDom = s.upperWick> s.lowerWick ? 'UPPER' : 'LOWER';
  const bodyTag = s.bodyRatio>=0.5?'WIDE': s.bodyRatio>=0.25?'MID':'THIN';
  tags.push(`K_${wickDom}_${bodyTag}`);

  // 推进结构与连涨跌
  const thrustTag = s.thrust5>=0.7?'STRONG': s.thrust5>=0.4?'MED':'WEAK';
  tags.push(`THRUST_${s.direction}_${thrustTag}`);
  const streakTag = s.streakSameDir>=4? 'LONG': s.streakSameDir>=2? 'MID':'SHORT';
  tags.push(`STREAK_${s.direction}_${streakTag}`);

  // 简单动量方向（仅作标签）
  tags.push(`MOM5_${s.direction}_${s.mom5>0?'POS':'NEG'}`);

  // 风险窗（作为标签也计数）
  if (s.topOfHourWindow) tags.push('W_TOP_OF_HOUR');
  if (s.fundingWindow) tags.push('W_FUNDING');

  return tags;
}

function logit(p:number){ return Math.log(p/(1-p)); }

function main(){
  const signals: S[] = JSON.parse(fs.readFileSync('signals-with-context.json','utf-8'));
  const N = signals.length; const wins0 = signals.filter(s=>s.actualWin).length; const p0 = wins0/N; // 全局基线
  const alpha = 2; // 拉普拉斯平滑
  const baseProb = (wins0 + alpha) / (N + 2*alpha);
  const baseLogit = logit(baseProb);

  // 统计标签
  const tagStats = new Map<string,{n:number;w:number}>();
  const tagsOf: string[][] = new Array(N);
  signals.forEach((s,idx)=>{
    const tags = bucketize(s); tagsOf[idx]=tags;
    for (const t of tags){ const st = tagStats.get(t) || {n:0,w:0}; st.n++; if (s.actualWin) st.w++; tagStats.set(t, st);} 
  });

  // 计算权重（过滤极小样本）
  const MIN_N = 20;
  const weights = new Map<string, number>();
  for (const [t,st] of tagStats){
    if (st.n < MIN_N) continue;
    const pTag = (st.w + alpha) / (st.n + 2*alpha);
    const w = logit(pTag) - baseLogit; // = logit(p_tag) - logit(p0)
    weights.set(t, w);
  }

  // 计算样本得分
  const scored = signals.map((s,idx)=>{
    const tags = tagsOf[idx];
    let score = 0;
    for (const t of tags){ const w = weights.get(t); if (typeof w === 'number') score += w; }
    // 轻度风险罚分（不需要再学权重，避免过拟合）
    if (s.topOfHourWindow) score -= 0.1;
    if (s.fundingWindow) score -= 0.1;
    if (abs(s.dVWAP)<=5 && s.bodyRatio<0.15) score -= 0.15; // 缠绕十字
    return { s, score };
  });

  // 按分数排序并在70%分位截断
  scored.sort((a,b)=> b.score - a.score);
  const cutIdx = Math.round(0.70 * scored.length) - 1;
  const threshold = scored[Math.max(0, Math.min(scored.length-1, cutIdx))].score;
  const approved = scored.filter(x=> x.score >= threshold);

  const n = approved.length;
  const wins = approved.filter(x=> x.s.actualWin).length;
  const wr = n ? wins/n : 0;
  const ev = n ? (wins*0.85 - (n-wins)*1)/n : 0;

  console.log(`70%裁决：通过 ${n} (${(n/N*100).toFixed(1)}%) | 胜率 ${(wr*100).toFixed(1)}% | EV ${(ev*100).toFixed(1)}% | 阈值 ${threshold.toFixed(4)}`);

  const decisions = scored.map(x=>({ id: x.s.id, time: x.s.time, approved: x.score >= threshold, reasons: [`score=${x.score.toFixed(3)}`] }));
  fs.writeFileSync('ai-decisions-70-logodds.json', JSON.stringify(decisions, null, 2));
  console.log('✅ 已保存 ai-decisions-70-logodds.json');
}

main();
