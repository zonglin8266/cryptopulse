/**
 * AI 决策（上下文特征版）
 * 思路：
 * - 从 signals-with-context.json 读取样本
 * - 为每条样本计算 Edge 分与 Risk 分（解释型规则）
 * - 扫描不同门槛，输出 接受率/胜率/期望收益 的权衡
 */

import * as fs from 'fs';

type Dir = 'CALL' | 'PUT';

interface S {
  id: number;
  time: number;
  symbol: string;
  price: number;
  strategy: string;
  direction: Dir;
  regime: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' | 'VOLATILE';
  session: 'asia' | 'europe' | 'us' | 'late';
  rsi: number; mom3: number; mom5: number; mom10: number; volRatio: number;
  bbPosition: number; cvdTrend: number; macdHist: number; trendStrength: number;
  dPrevHigh: number; dPrevLow: number; dVWAP: number;
  nearRound1k: number; nearRound500: number; nearRound250: number;
  bodyRatio: number; upperWick: number; lowerWick: number; thrust5: number;
  streakSameDir: number; topOfHourWindow: boolean; fundingWindow: boolean;
  actualWin: boolean;
}

function abs(x:number){return Math.abs(x);} 

function computeEdgeRisk(s: S) {
  let edge = 0; let risk = 0; const positives: string[] = []; const negatives: string[] = [];
  const isCall = s.direction === 'CALL';

  // 1) 昨日高低位的反应
  if (isCall) {
    if (s.dPrevLow >= -20 && s.dPrevLow <= 40 && s.lowerWick >= 0.25 && s.bodyRatio >= 0.25) { edge+=2; positives.push('昨日低位企稳+下影线'); }
    if (s.dPrevHigh > 40) { risk+=1; negatives.push('临近前高上方追多'); }
  } else {
    if (s.dPrevHigh <= 20 && s.dPrevHigh >= -40 && s.upperWick >= 0.25 && s.bodyRatio >= 0.25) { edge+=2; positives.push('昨日高位受阻+上影线'); }
    if (s.dPrevLow < -40) { risk+=1; negatives.push('临近前低下方追空'); }
  }

  // 2) VWAP 支撑/压制
  if (isCall && abs(s.dVWAP) <= 20 && s.cvdTrend > 0) { edge+=1; positives.push('VWAP支撑+买盘占优'); }
  if (!isCall && abs(s.dVWAP) <= 20 && s.cvdTrend < 0) { edge+=1; positives.push('VWAP压制+卖盘占优'); }
  if (abs(s.dVWAP) <= 5 && s.bodyRatio < 0.15) { risk+=1; negatives.push('VWAP缠绕/无趋势'); }

  // 3) 圆整价位
  const nearRound = Math.min(abs(s.nearRound1k), abs(s.nearRound500), abs(s.nearRound250));
  if (nearRound <= 8) { // 极近关键价
    if (isCall && s.lowerWick > s.upperWick) { edge+=1; positives.push('关键位下影线支撑'); }
    if (!isCall && s.upperWick > s.lowerWick) { edge+=1; positives.push('关键位上影线压制'); }
    if (s.bodyRatio < 0.12) { risk+=1; negatives.push('关键位震荡/纤细实体'); }
  }

  // 4) 推进/回撤结构
  const dirAlign = (isCall && s.mom5 <= 0) || (!isCall && s.mom5 >= 0); // 反转型
  const contAlign = (isCall && s.mom5 > 0.2) || (!isCall && s.mom5 < -0.2); // 顺势推进
  if (dirAlign && s.thrust5 < 0.5) { edge+=1; positives.push('回撤后拐点(低推进)'); }
  if (contAlign && s.thrust5 >= 0.6) { edge+=1; positives.push('顺势推进(高推进)'); }
  if (contAlign && s.streakSameDir >= 4 && s.bodyRatio >= 0.5) { risk+=1; negatives.push('过度延伸后追单'); }

  // 5) 时窗风险
  if (s.topOfHourWindow) { risk+=1; negatives.push('整点冲击'); }
  if (s.fundingWindow) { risk+=1; negatives.push('资金费窗口'); }

  // 6) 噪声K线
  if (s.bodyRatio < 0.08 && (s.upperWick + s.lowerWick) > 0.8) { risk+=1; negatives.push('十字星/长影噪声'); }

  return { edge, risk, positives, negatives };
}

function evaluate(signals: S[], predicate: (er: ReturnType<typeof computeEdgeRisk>) => boolean, label: string){
  const decided = signals.map(s => ({ s, er: computeEdgeRisk(s) })).filter(x => predicate(x.er));
  const wins = decided.filter(x => x.s.actualWin).length;
  const winRate = decided.length ? wins / decided.length : 0;
  const ev = decided.length ? ((wins * 0.85 - (decided.length - wins) * 1) / decided.length) : 0;
  console.log(`\n${label}`);
  console.log(`   通过: ${decided.length} (${(decided.length / signals.length * 100).toFixed(1)}%) | 胜率: ${(winRate*100).toFixed(1)}% | EV: ${(ev*100).toFixed(1)}%`);
  return { n: decided.length, winRate, ev, sample: decided.slice(0, 5).map(x => ({ id: x.s.id, er: x.er })) };
}

function main(){
  const signals: S[] = JSON.parse(fs.readFileSync('signals-with-context.json','utf-8'));
  const baseWins = signals.filter(s => s.actualWin).length;
  console.log(`总信号: ${signals.length}, 原始胜率: ${(baseWins/signals.length*100).toFixed(1)}%`);

  // 扫描门槛
  const tests: Array<{label: string; pred: (er: ReturnType<typeof computeEdgeRisk>)=>boolean}> = [];
  for (const eMin of [2,3,4,5]){
    for (const rMax of [0,1]){
      tests.push({ label: `规则: edge>=${eMin} 且 risk<=${rMax}` , pred: (er)=> er.edge>=eMin && er.risk<=rMax });
    }
  }
  for (const k of [2,3,4,5]){
    tests.push({ label: `规则: edge - risk >= ${k}` , pred: (er)=> (er.edge - er.risk) >= k });
  }

  const results = tests.map(t => ({ t: t.label, ...evaluate(signals, t.pred, t.label) }));

  // 选出胜率≥85%的方案（若存在）
  const highWin = results.filter(r => r.winRate >= 0.85).sort((a,b)=> b.ev - a.ev);
  if (highWin.length){
    console.log('\n✅ 推荐方案 (胜率≥85% 中EV最高):');
    console.log(`   ${highWin[0].t} | 接受: ${highWin[0].n} | 胜率: ${(highWin[0].winRate*100).toFixed(1)}% | EV: ${(highWin[0].ev*100).toFixed(1)}%`);
  } else {
    // 若达不到85%，给出最高EV方案
    const bestEV = results.slice().sort((a,b)=> b.ev - a.ev)[0];
    console.log('\n⚠️ 未找到胜率≥85%的方案，给出最高EV方案:');
    console.log(`   ${bestEV.t} | 接受: ${bestEV.n} | 胜率: ${(bestEV.winRate*100).toFixed(1)}% | EV: ${(bestEV.ev*100).toFixed(1)}%`);
  }
}

main();
