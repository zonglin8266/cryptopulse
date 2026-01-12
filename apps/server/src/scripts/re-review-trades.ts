/**
 * 重新触发 AI 复盘分析
 * 
 * 用法: npx tsx src/scripts/re-review-trades.ts
 */

import * as lancedb from '@lancedb/lancedb';
import dayjs from 'dayjs';

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;
const DB_PATH = './data/trades';
const TABLE_NAME = 'trade_decisions';

if (!DEEPSEEK_API_KEY) {
  console.error('❌ DEEPSEEK_API_KEY not set');
  process.exit(1);
}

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
  strategyId?: string;
  session?: string;
}

interface AIReview {
  summary: string;
  lessonsLearned: string;
  keyFactors: string[];
  shouldApprove: boolean;  // AI 认为应该同意还是反对
  reasoning: string;       // 反思判断理由
}

async function callDeepSeek(systemPrompt: string, userPrompt: string): Promise<string> {
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.3,
      max_tokens: 500,
    }),
  });

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`);
  }

  const data = await response.json() as any;
  return data.choices[0]?.message?.content || '';
}

function parseReviewResponse(response: string): AIReview {
  try {
    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      return {
        summary: parsed.summary || '无法生成总结',
        lessonsLearned: parsed.lessonsLearned || '无经验教训',
        keyFactors: Array.isArray(parsed.keyFactors) ? parsed.keyFactors : [],
        shouldApprove: parsed.shouldApprove === true,
        reasoning: parsed.reasoning || '',
      };
    }
  } catch (e) {}

  return {
    summary: response.slice(0, 50) || '无法生成总结',
    lessonsLearned: '无法解析复盘结果',
    keyFactors: [],
    shouldApprove: false,
    reasoning: '',
  };
}

function buildReviewPrompt(
  trade: VectorRecord,
  result: string
): { system: string; user: string } {
  const exitPrice = trade.exitPrice;
  const priceChange = ((exitPrice - trade.entryPrice) / trade.entryPrice * 100).toFixed(3);
  const direction = trade.direction === 'CALL' ? '看涨' : '看跌';
  const priceDir = exitPrice > trade.entryPrice ? '上涨' : '下跌';
  const aiApproved = trade.aiApproved === 1;
  const aiDecision = aiApproved ? '同意' : '反对';
  
  // 判断 AI 决策是否正确
  const aiCorrect = (aiApproved && result === 'WIN') || (!aiApproved && result === 'LOSS');

  const system = `你是加密货币二元期权复盘分析师。根据交易数据进行深度反思。

## 交易背景:
- 方向: ${direction} (${trade.direction})
- AI 当时决策: ${aiDecision} (置信度 ${trade.aiConfidence}%)
- AI 决策理由: ${trade.aiReason}
- 最终结果: ${result}
- AI 判断${aiCorrect ? '正确 ✅' : '错误 ❌'}

## 你需要分析:
1. 根据技术指标，这笔交易为什么${result === 'WIN' ? '赢' : '输'}了?
2. AI 当时${aiDecision}这笔交易，${aiCorrect ? '判断正确' : '判断错误'}，为什么?
3. 以后遇到类似情况(相似RSI、行情、价格位置)，应该同意还是反对?

## 输出 JSON:
{
  "summary": "1句话说明${result === 'WIN' ? '盈利' : '亏损'}原因 (15字内)",
  "reasoning": "反思AI${aiDecision}的理由是否合理，哪里判断对/错 (30字内)",
  "shouldApprove": true/false,  // 以后遇到类似情况应该同意还是反对
  "lessonsLearned": "以后遇到类似情况的具体做法 (25字内)",
  "keyFactors": ["关键因素1", "关键因素2"]  // 4字以内/个
}`;

  const user = `## 技术指标:
- 币种: ${trade.symbol}
- 持仓周期: ${trade.duration}
- 行情状态: ${trade.regime}
- RSI: ${trade.rsi?.toFixed(1) || 'N/A'}
- CVD: ${trade.cvd >= 0 ? '+' : ''}${trade.cvd?.toFixed(2) || 'N/A'}
- 布林带位置: ${trade.bollingerPosition}

## 价格数据:
- 开仓价: $${trade.entryPrice.toFixed(2)}
- 平仓价: $${exitPrice.toFixed(2)}
- 价格变化: ${priceChange}% (${priceDir})

## AI 决策:
- 决策: ${aiDecision}
- 置信度: ${trade.aiConfidence}%
- 理由: ${trade.aiReason}

## 最终结果: ${result}`;

  return { system, user };
}

async function main() {
  console.log('🔄 重新触发 AI 复盘分析...\n');

  // 连接 LanceDB
  const db = await lancedb.connect(DB_PATH);
  const table = await db.openTable(TABLE_NAME);

  // 获取最近 24 小时已完成的交易
  const now = Date.now();
  const oneDayAgo = now - 24 * 60 * 60 * 1000;

  const allRecords = await table.query().limit(2000).toArray() as VectorRecord[];
  const completedTrades = allRecords
    .filter(r => 
      r.id !== 'init' && 
      r.result !== 'PENDING' && 
      r.timestamp > oneDayAgo
    )
    .sort((a, b) => b.timestamp - a.timestamp);

  console.log(`📊 找到最近 24 小时 ${completedTrades.length} 笔已完成交易\n`);

  for (const trade of completedTrades) {
    const time = dayjs(trade.timestamp).format('YYYY/M/D HH:mm:ss');
    const symbol = trade.symbol.replace('USDT', '');
    
    console.log(`🎯 复盘: ${trade.strategyId || 'unknown'}`);
    console.log(`   ${time} | ${symbol} ${trade.direction} | ${trade.result}`);

    // 调用 AI 复盘
    const prompt = buildReviewPrompt(trade, trade.result);
    const response = await callDeepSeek(prompt.system, prompt.user);
    const review = parseReviewResponse(response);

    const aiWas = trade.aiApproved === 1 ? '同意' : '反对';
    const shouldBe = review.shouldApprove ? '同意' : '反对';
    
    console.log(`   📝 总结: ${review.summary}`);
    console.log(`   🔍 反思: ${review.reasoning}`);
    console.log(`   🎯 AI当时: ${aiWas} → 应该: ${shouldBe}`);
    console.log(`   💡 经验: ${review.lessonsLearned}`);
    console.log(`   🏷️  因素: ${review.keyFactors.join(', ')}`);
    console.log('');

    // 更新 LanceDB
    const newTextSummary = `${trade.textSummary} → ${trade.result} | ${review.lessonsLearned}`;
    
    await table.update({
      where: `id = '${trade.id}'`,
      values: {
        reviewSummary: review.summary,
        reviewLessons: review.lessonsLearned,
        textSummary: newTextSummary,
      },
    });

    // 避免 API 限流
    await new Promise(r => setTimeout(r, 500));
  }

  console.log('\n============================================================');
  console.log('✅ 复盘分析完成，已更新 LanceDB');
  console.log('============================================================');
}

main().catch(console.error);
