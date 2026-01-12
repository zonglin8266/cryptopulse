/**
 * 重新评估已有信号 - 让 AI 根据历史数据重新做决策
 */

import * as lancedb from '@lancedb/lancedb';
import * as path from 'path';

const DB_PATH = path.join(process.cwd(), 'data', 'trades');
const TABLE_NAME = 'trade_decisions';

// DeepSeek API
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;
const DEEPSEEK_API_URL = 'https://api.deepseek.com/v1/chat/completions';

interface VectorRecord {
  id: string;
  vector: number[];
  timestamp: number;
  symbol: string;
  duration: string;
  direction: string;
  signalType: string;
  entryPrice: number;
  exitPrice: number;
  result: string;
  regime: string;
  rsi: number;
  cvd: number;
  bollingerPosition: string;
  aiApproved: number;
  aiConfidence: number;
  aiReason: string;
  reviewSummary: string;
  reviewLessons: string;
  textSummary: string;
  strategyId: string;
  session: string;
}

async function callDeepSeek(system: string, user: string): Promise<string> {
  const response = await fetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.3,
      max_tokens: 200,
    }),
  });

  const data = await response.json();
  return data.choices?.[0]?.message?.content || '';
}

function buildPrompt(
  trade: VectorRecord,
  strategyHistory: VectorRecord[]
): { system: string; user: string } {
  const direction = trade.direction === 'CALL' ? '看涨' : '看跌';
  
  // 计算策略历史胜率
  const wins = strategyHistory.filter(t => t.result === 'WIN').length;
  const losses = strategyHistory.filter(t => t.result === 'LOSS').length;
  const total = wins + losses;
  const winRate = total > 0 ? Math.round((wins / total) * 100) : -1;

  // 构建历史记录
  let historySection = '';
  if (total > 0) {
    historySection = `\n该策略最近 ${total} 笔交易: ${wins}胜${losses}负, 胜率${winRate}%`;
    if (winRate < 45) historySection += ' (❗低胜率警告)';
    else if (winRate >= 60) historySection += ' (✅高胜率)';
    
    // 详细历史
    historySection += '\n最近交易:';
    const recent = strategyHistory.slice(0, 5);
    for (const t of recent) {
      const time = new Date(t.timestamp).toLocaleString('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
      });
      const pnl = t.exitPrice && t.entryPrice
        ? ((t.exitPrice - t.entryPrice) / t.entryPrice * 100).toFixed(2)
        : '?';
      const sign = parseFloat(pnl) >= 0 ? '+' : '';
      historySection += `\n  ${time} | ${t.direction} | ${t.result} (${sign}${pnl}%)`;
    }
  }

  const system = `你是二元期权交易信号审核员。根据该策略的历史交易记录判断是否应该执行。

## 核心决策依据 (按优先级):
1. ⭐ 策略历史胜率 (最重要):
   - 胜率>=60% 且样本>=3 → 倾向批准
   - 胜率<45% 且样本>=3 → 倾向拒绝
   - 胜率50-60% → 根据具体情况判断

2. 技术指标确认:
   - RSI: 30-70区间正常
   - BB位置: 与方向一致加分

3. 拒绝条件:
   - 策略胜率<40%且样本>=5
   - 看涨且RSI>75
   - 看跌且RSI<25

## 输出格式:
{"approved": true/false, "confidence": 50-90, "reason": "20字以内"}`;

  const user = `策略: ${trade.strategyId}
方向: ${direction} | 周期: ${trade.duration} | 行情: ${trade.regime}
RSI: ${trade.rsi?.toFixed(1) || 'N/A'} | BB: ${trade.bollingerPosition}
实际结果: ${trade.result} (入场$${trade.entryPrice.toFixed(2)} → 出场$${trade.exitPrice?.toFixed(2) || '?'})
${historySection}`;

  return { system, user };
}

async function main() {
  if (!DEEPSEEK_API_KEY) {
    console.error('❌ DEEPSEEK_API_KEY not set');
    process.exit(1);
  }

  console.log('🔄 重新评估已有信号...\n');

  // 连接 LanceDB
  const db = await lancedb.connect(DB_PATH);
  const table = await db.openTable(TABLE_NAME);
  const allRecords = await table.query().limit(2000).toArray() as VectorRecord[];

  // 过滤出最近 24 小时的已完成交易
  const now = Date.now();
  const last24h = now - 24 * 60 * 60 * 1000;

  const recentTrades = allRecords.filter(r => 
    r.id !== 'init' && 
    r.result !== 'PENDING' &&
    r.timestamp >= last24h
  ).sort((a, b) => b.timestamp - a.timestamp);

  console.log(`📊 找到最近 24 小时 ${recentTrades.length} 笔已完成交易\n`);

  // 按策略分组
  const byStrategy: Record<string, VectorRecord[]> = {};
  for (const trade of allRecords) {
    if (trade.id === 'init' || trade.result === 'PENDING') continue;
    const sid = trade.strategyId || 'unknown';
    if (!byStrategy[sid]) byStrategy[sid] = [];
    byStrategy[sid].push(trade);
  }

  // 排序每个策略的交易
  for (const sid in byStrategy) {
    byStrategy[sid].sort((a, b) => b.timestamp - a.timestamp);
  }

  // 重新评估每笔交易
  const results: Array<{
    id: string;
    time: string;
    symbol: string;
    strategy: string;
    direction: string;
    result: string;
    oldApproved: boolean;
    newApproved: boolean;
    newConfidence: number;
    newReason: string;
  }> = [];

  for (const trade of recentTrades) {
    const strategyHistory = byStrategy[trade.strategyId] || [];
    // 排除当前交易
    const historyWithoutCurrent = strategyHistory.filter(t => t.id !== trade.id);

    const prompt = buildPrompt(trade, historyWithoutCurrent);
    
    console.log(`🎯 评估: ${trade.strategyId}`);
    console.log(`   方向: ${trade.direction} | 结果: ${trade.result}`);
    
    try {
      const response = await callDeepSeek(prompt.system, prompt.user);
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        const newApproved = parsed.approved === true;
        const newConfidence = parsed.confidence || 50;
        const newReason = parsed.reason || 'No reason';

        results.push({
          id: trade.id,
          time: new Date(trade.timestamp).toLocaleString('zh-CN'),
          symbol: trade.symbol.replace('USDT', ''),
          strategy: trade.strategyId,
          direction: trade.direction,
          result: trade.result,
          oldApproved: trade.aiApproved === 1,
          newApproved,
          newConfidence,
          newReason,
        });

        const icon = newApproved ? '✅' : '❌';
        const resultIcon = trade.result === 'WIN' ? '🟢' : '🔴';
        console.log(`   AI: ${icon} ${newReason} (${newConfidence}%) | 实际: ${resultIcon} ${trade.result}\n`);

        // 更新 LanceDB
        await table.update({
          where: `id = '${trade.id}'`,
          values: {
            aiApproved: newApproved ? 1 : 0,
            aiConfidence: newConfidence,
            aiReason: newReason,
          },
        });
      }
    } catch (error: any) {
      console.error(`   ❌ 评估失败: ${error?.message}\n`);
    }

    // 避免 API 限流
    await new Promise(resolve => setTimeout(resolve, 500));
  }

  // 输出汇总
  console.log('\n' + '='.repeat(60));
  console.log('📊 重新评估汇总');
  console.log('='.repeat(60));

  const approved = results.filter(r => r.newApproved);
  const rejected = results.filter(r => !r.newApproved);

  console.log(`\n✅ AI 批准: ${approved.length} 笔`);
  for (const r of approved) {
    const resultIcon = r.result === 'WIN' ? '🟢' : '🔴';
    console.log(`   ${r.time} | ${r.symbol} ${r.direction} | ${resultIcon} ${r.result} | ${r.newReason}`);
  }

  console.log(`\n❌ AI 拒绝: ${rejected.length} 笔`);
  for (const r of rejected) {
    const resultIcon = r.result === 'WIN' ? '🟢' : '🔴';
    console.log(`   ${r.time} | ${r.symbol} ${r.direction} | ${resultIcon} ${r.result} | ${r.newReason}`);
  }

  // 计算如果按 AI 建议执行的胜率
  const approvedWins = approved.filter(r => r.result === 'WIN').length;
  const approvedTotal = approved.length;
  const approvedWinRate = approvedTotal > 0 ? Math.round((approvedWins / approvedTotal) * 100) : 0;

  console.log(`\n📈 如果只执行 AI 批准的交易:`);
  console.log(`   ${approvedWins}/${approvedTotal} 胜率 ${approvedWinRate}%`);

  console.log('\n✅ 已更新 LanceDB 中的 AI 决策');
}

main().catch(console.error);
