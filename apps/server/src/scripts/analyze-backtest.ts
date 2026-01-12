/**
 * 回测结果分析脚本
 * 读取 LanceDB 数据，统计 AI 回测结果
 */

import * as lancedb from '@lancedb/lancedb';
import path from 'path';

interface TradeRecord {
  id: string;
  timestamp: number;
  symbol: string;
  direction: string;
  entryPrice: number;
  exitPrice: number;
  result: string;
  aiApproved: boolean;
  aiConfidence: number;
  aiReason: string;
  strategyId: string;
  duration: string;
}

async function analyzeBacktest() {
  const dbPath = path.join(process.cwd(), 'data/trades');
  console.log('连接 LanceDB:', dbPath);
  
  const db = await lancedb.connect(dbPath);
  const table = await db.openTable('trade_decisions');
  
  // 获取所有数据
  const allTrades = await table.query().limit(10000).toArray() as TradeRecord[];
  
  console.log(`\n📊 回测数据总览`);
  console.log(`总记录数: ${allTrades.length}`);
  
  // 打印第一条记录的结构
  if (allTrades.length > 0) {
    console.log('\n样本记录结构:');
    console.log(JSON.stringify(allTrades[0], null, 2));
  }
  
  // 筛选有效的回测记录（有 result 字段且 entryPrice > 0）
  const completedTrades = allTrades.filter(t => {
    const result = (t.result || '').toLowerCase();
    return result && result !== 'pending' && t.entryPrice > 0;
  });
  
  console.log(`已完成交易: ${completedTrades.length}`);
  
  // 按结果分组 (大小写不敏感)
  const wins = completedTrades.filter(t => (t.result || '').toUpperCase() === 'WIN');
  const losses = completedTrades.filter(t => (t.result || '').toUpperCase() === 'LOSS');
  
  console.log(`\n📈 整体统计`);
  console.log(`总信号数: ${completedTrades.length}`);
  console.log(`盈利: ${wins.length}`);
  console.log(`亏损: ${losses.length}`);
  console.log(`胜率: ${(wins.length / completedTrades.length * 100).toFixed(1)}%`);
  
  // AI 同意 vs AI 反对 (aiApproved 可能是数字 0/1 或布尔值)
  const aiApproved = completedTrades.filter(t => t.aiApproved === true || t.aiApproved === 1);
  const aiRejected = completedTrades.filter(t => t.aiApproved === false || t.aiApproved === 0);
  
  const aiApprovedWins = aiApproved.filter(t => (t.result || '').toUpperCase() === 'WIN');
  const aiRejectedWins = aiRejected.filter(t => (t.result || '').toUpperCase() === 'WIN');
  
  console.log(`\n🤖 AI 决策分析`);
  console.log(`AI 同意执行: ${aiApproved.length} (${(aiApproved.length / completedTrades.length * 100).toFixed(1)}%)`);
  console.log(`  - 盈利: ${aiApprovedWins.length}`);
  console.log(`  - 亏损: ${aiApproved.length - aiApprovedWins.length}`);
  console.log(`  - 胜率: ${aiApproved.length > 0 ? (aiApprovedWins.length / aiApproved.length * 100).toFixed(1) : 0}%`);
  
  console.log(`\nAI 反对执行: ${aiRejected.length} (${(aiRejected.length / completedTrades.length * 100).toFixed(1)}%)`);
  console.log(`  - 盈利: ${aiRejectedWins.length}`);
  console.log(`  - 亏损: ${aiRejected.length - aiRejectedWins.length}`);
  console.log(`  - 胜率: ${aiRejected.length > 0 ? (aiRejectedWins.length / aiRejected.length * 100).toFixed(1) : 0}%`);
  
  // 按持仓时间分组
  const by10m = completedTrades.filter(t => t.duration === '10m');
  const by30m = completedTrades.filter(t => t.duration === '30m');
  
  console.log(`\n⏱️ 按持仓时间`);
  if (by10m.length > 0) {
    const by10mWins = by10m.filter(t => (t.result || '').toUpperCase() === 'WIN');
    console.log(`10分钟: ${by10m.length} 单, 胜率 ${(by10mWins.length / by10m.length * 100).toFixed(1)}%`);
  }
  if (by30m.length > 0) {
    const by30mWins = by30m.filter(t => (t.result || '').toUpperCase() === 'WIN');
    console.log(`30分钟: ${by30m.length} 单, 胜率 ${(by30mWins.length / by30m.length * 100).toFixed(1)}%`);
  }
  
  // 按策略分组
  const byStrategy: Record<string, { total: number; wins: number }> = {};
  completedTrades.forEach(t => {
    if (!byStrategy[t.strategyId]) {
      byStrategy[t.strategyId] = { total: 0, wins: 0 };
    }
    byStrategy[t.strategyId].total++;
    if ((t.result || '').toUpperCase() === 'WIN') {
      byStrategy[t.strategyId].wins++;
    }
  });
  
  console.log(`\n📋 按策略统计`);
  const sortedStrategies = Object.entries(byStrategy)
    .sort((a, b) => b[1].total - a[1].total);
  
  for (const [strategyId, stats] of sortedStrategies) {
    const winRate = (stats.wins / stats.total * 100).toFixed(1);
    console.log(`  ${strategyId}: ${stats.total} 单, 胜率 ${winRate}%`);
  }
  
  // AI 置信度分析
  console.log(`\n📊 AI 置信度分析`);
  const confidenceBuckets = [
    { min: 0.9, max: 1.0, label: '90-100%' },
    { min: 0.8, max: 0.9, label: '80-90%' },
    { min: 0.7, max: 0.8, label: '70-80%' },
    { min: 0.6, max: 0.7, label: '60-70%' },
    { min: 0, max: 0.6, label: '<60%' },
  ];
  
  for (const bucket of confidenceBuckets) {
    const inBucket = completedTrades.filter(t => 
      t.aiConfidence >= bucket.min && t.aiConfidence < bucket.max
    );
    if (inBucket.length > 0) {
      const bucketWins = inBucket.filter(t => (t.result || '').toUpperCase() === 'WIN');
      console.log(`  置信度 ${bucket.label}: ${inBucket.length} 单, 胜率 ${(bucketWins.length / inBucket.length * 100).toFixed(1)}%`);
    }
  }
  
  // 显示所有数据
  console.log(`\n📝 所有交易记录`);
  completedTrades.forEach((t, i) => {
    const approved = t.aiApproved === 1 || t.aiApproved === true;
    console.log(`  ${i + 1}. ${new Date(t.timestamp).toLocaleString()} | ${t.direction} | ${t.duration} | AI: ${approved ? '✓' : '✗'} ${(t.aiConfidence * 100).toFixed(0)}% | ${t.result} | ${t.strategyId || 'N/A'}`);
  });
  
  // 关闭连接
  process.exit(0);
}

analyzeBacktest().catch(console.error);
