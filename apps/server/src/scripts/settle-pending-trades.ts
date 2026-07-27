/**
 * 手动结算 PENDING 状态的交易
 * 
 * 用法: npx tsx src/scripts/settle-pending-trades.ts
 */

import * as lancedb from '@lancedb/lancedb';
import ccxt from 'ccxt';
import dayjs from 'dayjs';

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;
const DB_PATH = './data/trades';
const TABLE_NAME = 'trade_decisions';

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
  shouldApprove: boolean;
  reasoning: string;
}

async function callDeepSeek(systemPrompt: string, userPrompt: string): Promise<string> {
  if (!DEEPSEEK_API_KEY) {
    return '{"summary":"AI未启用","lessonsLearned":"","keyFactors":[],"shouldApprove":true,"reasoning":""}';
  }
  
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
    summary: '无法解析',
    lessonsLearned: '',
    keyFactors: [],
    shouldApprove: false,
    reasoning: '',
  };
}

async function main() {
  console.log('🔄 结算 PENDING 状态的交易...\n');

  // 连接 LanceDB
  const db = await lancedb.connect(DB_PATH);
  const table = await db.openTable(TABLE_NAME);

  // 获取 PENDING 交易
  const allRecords = await table.query().limit(2000).toArray() as VectorRecord[];
  const pendingTrades = allRecords
    .filter(r => r.id !== 'init' && r.result === 'PENDING')
    .sort((a, b) => a.timestamp - b.timestamp);

  console.log(`📊 找到 ${pendingTrades.length} 笔 PENDING 交易\n`);

  if (pendingTrades.length === 0) {
    console.log('✅ 没有需要结算的交易');
    return;
  }

  // 初始化交易所获取历史价格
  const exchange = new ccxt.binance({ enableRateLimit: true });
  
  for (const trade of pendingTrades) {
    const time = dayjs(trade.timestamp).format('YYYY/M/D HH:mm:ss');
    const symbol = trade.symbol.replace('USDT', '');
    const durationMs = trade.duration === '10m' ? 10 * 60 * 1000 : 30 * 60 * 1000;
    const expireTime = trade.timestamp + durationMs;
    const now = Date.now();

    // 检查是否已到期
    if (now < expireTime) {
      const remainingMin = Math.ceil((expireTime - now) / 60000);
      console.log(`⏳ ${symbol} ${trade.direction} | ${time} | 还有 ${remainingMin} 分钟到期`);
      continue;
    }

    console.log(`🎯 结算: ${trade.strategyId || 'unknown'}`);
    console.log(`   ${time} | ${symbol} ${trade.direction} @ $${trade.entryPrice.toFixed(2)}`);

    // 获取到期时的价格
    // 使用到期时间点附近的K线
    let exitPrice: number;
    try {
      // 获取到期时间前后的1分钟K线
      const ohlcv = await exchange.fetchOHLCV(
        trade.symbol.replace('USDT', '/USDT'),
        '1m',
        expireTime - 60000,
        5
      );
      
      if (ohlcv && ohlcv.length > 0) {
        // 找到最接近到期时间的K线
        const targetCandle = ohlcv.find(c => c[0] >= expireTime) || ohlcv[ohlcv.length - 1];
        exitPrice = targetCandle[4]; // close price
      } else {
        // 使用当前价格作为备选
        const ticker = await exchange.fetchTicker(trade.symbol.replace('USDT', '/USDT'));
        exitPrice = ticker.last || trade.entryPrice;
      }
    } catch (e) {
      console.log(`   ⚠️ 无法获取历史价格，使用入场价`);
      exitPrice = trade.entryPrice;
    }

    // 判断结果
    const isWin = trade.direction === 'CALL' 
      ? exitPrice > trade.entryPrice 
      : exitPrice < trade.entryPrice;
    const result = isWin ? 'WIN' : 'LOSS';
    const priceChange = ((exitPrice - trade.entryPrice) / trade.entryPrice * 100).toFixed(3);

    console.log(`   平仓价: $${exitPrice.toFixed(2)} (${priceChange}%) → ${result}`);

    // AI 复盘
    let reviewSummary = '';
    let reviewLessons = '';
    
    if (DEEPSEEK_API_KEY) {
      const direction = trade.direction === 'CALL' ? '看涨' : '看跌';
      const priceDir = exitPrice > trade.entryPrice ? '上涨' : '下跌';
      const aiApproved = trade.aiApproved === 1;
      const aiDecision = aiApproved ? '同意' : '反对';
      const aiCorrect = (aiApproved && result === 'WIN') || (!aiApproved && result === 'LOSS');

      const system = `你是加密货币二元期权复盘分析师。根据交易数据进行深度反思。

## 交易背景:
- 方向: ${direction} (${trade.direction})
- AI 当时决策: ${aiDecision} (置信度 ${trade.aiConfidence}%)
- AI 决策理由: ${trade.aiReason}
- 最终结果: ${result}
- AI 判断${aiCorrect ? '正确 ✅' : '错误 ❌'}

## 输出 JSON:
{
  "summary": "1句话说明${result === 'WIN' ? '盈利' : '亏损'}原因 (15字内)",
  "reasoning": "反思AI${aiDecision}的理由是否合理 (30字内)",
  "shouldApprove": true/false,
  "lessonsLearned": "以后遇到类似情况的具体做法 (25字内)",
  "keyFactors": ["关键因素1", "关键因素2"]
}`;

      const user = `## 技术指标:
- 币种: ${trade.symbol}
- 持仓周期: ${trade.duration}
- 行情状态: ${trade.regime}
- RSI: ${trade.rsi?.toFixed(1) || 'N/A'}

## 价格数据:
- 开仓价: $${trade.entryPrice.toFixed(2)}
- 平仓价: $${exitPrice.toFixed(2)}
- 价格变化: ${priceChange}% (${priceDir})

## AI 决策:
- 决策: ${aiDecision}
- 理由: ${trade.aiReason}

## 最终结果: ${result}`;

      try {
        const response = await callDeepSeek(system, user);
        const review = parseReviewResponse(response);
        reviewSummary = review.summary;
        reviewLessons = review.lessonsLearned;
        
        console.log(`   📝 复盘: ${reviewSummary}`);
        console.log(`   💡 经验: ${reviewLessons}`);
      } catch (e) {
        console.log(`   ⚠️ AI 复盘失败`);
      }
      
      // 避免 API 限流
      await new Promise(r => setTimeout(r, 500));
    }

    // 更新 LanceDB
    const newTextSummary = `${trade.textSummary} → ${result}${reviewLessons ? ' | ' + reviewLessons : ''}`;
    
    await table.update({
      where: `id = '${trade.id}'`,
      values: {
        exitPrice,
        result,
        reviewSummary,
        reviewLessons,
        textSummary: newTextSummary,
      },
    });

    console.log('');
  }

  console.log('\n============================================================');
  console.log('✅ 结算完成，已更新 LanceDB');
  console.log('============================================================');
}

main().catch(console.error);
