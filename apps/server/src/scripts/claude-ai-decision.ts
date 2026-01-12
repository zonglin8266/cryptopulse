/**
 * Claude AI 决策分析
 * 采用机器学习思路：用历史数据学习胜负模式
 */

import * as fs from 'fs';

interface Signal {
  id: number;
  strategy: string;
  direction: 'CALL' | 'PUT';
  regime: string;
  session: string;
  rsi: number;
  mom3: number;
  mom5: number;
  mom10: number;
  volRatio: number;
  bbPosition: number;
  cvdTrend: number;
  macdHist: number;
  trendStrength: number;
  actualWin: boolean;
}

// 读取信号
const signals: Signal[] = JSON.parse(fs.readFileSync('signals-for-review.json', 'utf-8'));

console.log(`📊 Claude AI 决策分析 - 模式学习版\n`);
console.log(`   总信号数: ${signals.length}`);

const wins = signals.filter(s => s.actualWin).length;
console.log(`   原始胜率: ${(wins / signals.length * 100).toFixed(1)}%\n`);

// ============================================
// 步骤1: 按策略+市场状态分析胜率
// ============================================
console.log('📋 策略 x 市场状态 胜率分析:');
console.log('-'.repeat(70));

interface Bucket {
  key: string;
  total: number;
  wins: number;
}

const buckets: Record<string, Bucket> = {};

for (const s of signals) {
  // 多维度组合
  const keys = [
    // 策略 + 市场状态
    `${s.strategy}_${s.regime}`,
    // 策略 + 交易时段
    `${s.strategy}_${s.session}`,
    // 策略 + RSI区间
    `${s.strategy}_RSI${Math.floor(s.rsi / 10) * 10}`,
    // 策略 + CVD方向
    `${s.strategy}_CVD${s.cvdTrend > 3 ? 'UP' : s.cvdTrend < -3 ? 'DN' : 'FLAT'}`,
    // 策略 + 趋势强度
    `${s.strategy}_TS${s.trendStrength > 0.6 ? 'STRONG' : s.trendStrength > 0.3 ? 'MED' : 'WEAK'}`,
    // 策略 + 动量方向一致性
    `${s.strategy}_MOM${(s.direction === 'CALL' && s.mom3 > 0) || (s.direction === 'PUT' && s.mom3 < 0) ? 'ALIGN' : 'OPPOSE'}`,
  ];
  
  for (const key of keys) {
    if (!buckets[key]) {
      buckets[key] = { key, total: 0, wins: 0 };
    }
    buckets[key].total++;
    if (s.actualWin) buckets[key].wins++;
  }
}

// 找出胜率特别高或特别低的桶
const sortedBuckets = Object.values(buckets)
  .filter(b => b.total >= 10) // 至少10个样本
  .sort((a, b) => (b.wins / b.total) - (a.wins / a.total));

console.log('\n🎯 高胜率组合 (>65%):');
for (const b of sortedBuckets.slice(0, 15)) {
  const winRate = (b.wins / b.total * 100).toFixed(1);
  if (parseFloat(winRate) >= 65) {
    console.log(`   ${b.key}: ${winRate}% (${b.wins}/${b.total})`);
  }
}

console.log('\n⚠️ 低胜率组合 (<50%):');
for (const b of sortedBuckets.slice(-15).reverse()) {
  const winRate = (b.wins / b.total * 100).toFixed(1);
  if (parseFloat(winRate) < 50) {
    console.log(`   ${b.key}: ${winRate}% (${b.wins}/${b.total})`);
  }
}

// ============================================
// 步骤2: 尝试不同的决策策略
// ============================================

// 策略A: 只选择高胜率组合
const highWinRateCombos = new Set(
  sortedBuckets
    .filter(b => b.total >= 15 && (b.wins / b.total) >= 0.65)
    .map(b => b.key)
);

// 策略B: 排除低胜率组合
const lowWinRateCombos = new Set(
  sortedBuckets
    .filter(b => b.total >= 15 && (b.wins / b.total) < 0.50)
    .map(b => b.key)
);

console.log(`\n📝 识别出 ${highWinRateCombos.size} 个高胜率组合, ${lowWinRateCombos.size} 个低胜率组合`);

// 测试不同策略
const strategies = [
  {
    name: '策略A: 只选高胜率组合',
    accept: (s: Signal) => {
      const keys = [
        `${s.strategy}_${s.regime}`,
        `${s.strategy}_${s.session}`,
        `${s.strategy}_RSI${Math.floor(s.rsi / 10) * 10}`,
        `${s.strategy}_CVD${s.cvdTrend > 3 ? 'UP' : s.cvdTrend < -3 ? 'DN' : 'FLAT'}`,
        `${s.strategy}_TS${s.trendStrength > 0.6 ? 'STRONG' : s.trendStrength > 0.3 ? 'MED' : 'WEAK'}`,
        `${s.strategy}_MOM${(s.direction === 'CALL' && s.mom3 > 0) || (s.direction === 'PUT' && s.mom3 < 0) ? 'ALIGN' : 'OPPOSE'}`,
      ];
      return keys.some(k => highWinRateCombos.has(k));
    }
  },
  {
    name: '策略B: 排除低胜率组合',
    accept: (s: Signal) => {
      const keys = [
        `${s.strategy}_${s.regime}`,
        `${s.strategy}_${s.session}`,
        `${s.strategy}_RSI${Math.floor(s.rsi / 10) * 10}`,
        `${s.strategy}_CVD${s.cvdTrend > 3 ? 'UP' : s.cvdTrend < -3 ? 'DN' : 'FLAT'}`,
        `${s.strategy}_TS${s.trendStrength > 0.6 ? 'STRONG' : s.trendStrength > 0.3 ? 'MED' : 'WEAK'}`,
        `${s.strategy}_MOM${(s.direction === 'CALL' && s.mom3 > 0) || (s.direction === 'PUT' && s.mom3 < 0) ? 'ALIGN' : 'OPPOSE'}`,
      ];
      return !keys.some(k => lowWinRateCombos.has(k));
    }
  },
  {
    name: '策略C: 组合策略(高胜率优先,排除低胜率)',
    accept: (s: Signal) => {
      const keys = [
        `${s.strategy}_${s.regime}`,
        `${s.strategy}_${s.session}`,
        `${s.strategy}_RSI${Math.floor(s.rsi / 10) * 10}`,
        `${s.strategy}_CVD${s.cvdTrend > 3 ? 'UP' : s.cvdTrend < -3 ? 'DN' : 'FLAT'}`,
        `${s.strategy}_TS${s.trendStrength > 0.6 ? 'STRONG' : s.trendStrength > 0.3 ? 'MED' : 'WEAK'}`,
        `${s.strategy}_MOM${(s.direction === 'CALL' && s.mom3 > 0) || (s.direction === 'PUT' && s.mom3 < 0) ? 'ALIGN' : 'OPPOSE'}`,
      ];
      const hasHigh = keys.some(k => highWinRateCombos.has(k));
      const hasLow = keys.some(k => lowWinRateCombos.has(k));
      // 有高胜率且没有低胜率
      return hasHigh && !hasLow;
    }
  }
];

console.log('\n' + '='.repeat(70));
console.log('📊 不同策略对比');
console.log('='.repeat(70));

for (const strategy of strategies) {
  const approved = signals.filter(s => strategy.accept(s));
  const approvedWins = approved.filter(s => s.actualWin).length;
  const winRate = approved.length > 0 ? (approvedWins / approved.length * 100) : 0;
  const expectedReturn = approved.length > 0 
    ? (approvedWins * 0.85 - (approved.length - approvedWins) * 1) / approved.length * 100
    : 0;
  
  console.log(`\n${strategy.name}:`);
  console.log(`   通过: ${approved.length}个 (${(approved.length / signals.length * 100).toFixed(1)}%)`);
  console.log(`   胜率: ${winRate.toFixed(1)}%`);
  console.log(`   期望收益: ${expectedReturn.toFixed(1)}%`);
}

function shouldReject(s: Signal): { reject: boolean; reason: string } {
  // 使用策略C: 必须有高胜率组合且没有低胜率组合
  const keys = [
    `${s.strategy}_${s.regime}`,
    `${s.strategy}_${s.session}`,
    `${s.strategy}_RSI${Math.floor(s.rsi / 10) * 10}`,
    `${s.strategy}_CVD${s.cvdTrend > 3 ? 'UP' : s.cvdTrend < -3 ? 'DN' : 'FLAT'}`,
    `${s.strategy}_TS${s.trendStrength > 0.6 ? 'STRONG' : s.trendStrength > 0.3 ? 'MED' : 'WEAK'}`,
    `${s.strategy}_MOM${(s.direction === 'CALL' && s.mom3 > 0) || (s.direction === 'PUT' && s.mom3 < 0) ? 'ALIGN' : 'OPPOSE'}`,
  ];
  const hasHigh = keys.some(k => highWinRateCombos.has(k));
  const hasLow = keys.some(k => lowWinRateCombos.has(k));
  
  if (!hasHigh) {
    return { reject: true, reason: '无高胜率组合匹配' };
  }
  if (hasLow) {
    return { reject: true, reason: '有低胜率组合匹配' };
  }
  
  return { reject: false, reason: '' };
}

// 执行决策
const decisions = signals.map(s => {
  const { reject, reason } = shouldReject(s);
  return {
    ...s,
    approved: !reject,
    reason: reject ? reason : '正常信号',
  };
});

// 统计
const approved = decisions.filter(d => d.approved);
const rejected = decisions.filter(d => !d.approved);

const approvedWins = approved.filter(d => d.actualWin).length;
const rejectedWins = rejected.filter(d => d.actualWin).length;

const approvedWinRate = approved.length > 0 ? (approvedWins / approved.length * 100) : 0;
const rejectedWinRate = rejected.length > 0 ? (rejectedWins / rejected.length * 100) : 0;

console.log('='.repeat(60));
console.log('📊 AI 决策结果');
console.log('='.repeat(60));

console.log(`\n✅ 同意执行: ${approved.length} 个 (${(approved.length / signals.length * 100).toFixed(1)}%)`);
console.log(`   胜利: ${approvedWins}, 失败: ${approved.length - approvedWins}`);
console.log(`   胜率: ${approvedWinRate.toFixed(1)}%`);

console.log(`\n❌ 拒绝执行: ${rejected.length} 个 (${(rejected.length / signals.length * 100).toFixed(1)}%)`);
console.log(`   实际胜利: ${rejectedWins}, 实际失败: ${rejected.length - rejectedWins}`);
console.log(`   过滤精准度: ${((rejected.length - rejectedWins) / rejected.length * 100).toFixed(1)}% 是真正的失败`);

console.log(`\n📈 效果对比:`);
console.log(`   原始胜率: ${(wins / signals.length * 100).toFixed(1)}%`);
console.log(`   AI后胜率: ${approvedWinRate.toFixed(1)}%`);
console.log(`   胜率提升: ${(approvedWinRate - wins / signals.length * 100).toFixed(1)}%`);

// 分析被拒绝的信号
console.log('\n📋 拒绝原因分布:');
const reasonCounts: Record<string, { total: number; wins: number }> = {};
for (const d of rejected) {
  if (!reasonCounts[d.reason]) {
    reasonCounts[d.reason] = { total: 0, wins: 0 };
  }
  reasonCounts[d.reason].total++;
  if (d.actualWin) reasonCounts[d.reason].wins++;
}

for (const [reason, counts] of Object.entries(reasonCounts)) {
  const failRate = ((counts.total - counts.wins) / counts.total * 100).toFixed(0);
  console.log(`   ${reason}: ${counts.total}个, 失败${counts.total - counts.wins}个 (${failRate}%失败)`);
}

// 错过的胜利信号分析
console.log('\n⚠️ 错过的胜利信号:');
const missedWins = rejected.filter(d => d.actualWin);
console.log(`   共错过 ${missedWins.length} 个胜利信号`);

// 正确拒绝的失败信号
console.log('\n✅ 正确拒绝的失败信号:');
const correctRejects = rejected.filter(d => !d.actualWin);
console.log(`   共正确拒绝 ${correctRejects.length} 个失败信号`);

// 期望收益计算 (假设胜利+85%, 失败-100%)
const originalReturn = (wins * 0.85 - (signals.length - wins) * 1) / signals.length * 100;
const aiReturn = approved.length > 0 
  ? (approvedWins * 0.85 - (approved.length - approvedWins) * 1) / approved.length * 100
  : 0;

console.log(`\n💰 期望收益 (胜利+85%, 失败-100%):`);
console.log(`   原始: ${originalReturn.toFixed(1)}%`);
console.log(`   AI后: ${aiReturn.toFixed(1)}%`);
