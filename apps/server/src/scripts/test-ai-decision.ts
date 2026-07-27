/**
 * 测试 AI 决策对信号的筛选效果
 * 对比：原始信号胜率 vs AI 批准信号胜率
 */
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { RSI } from 'technicalindicators';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const KLINE_DB_PATH = path.join(__dirname, '../../data/klines/klines.db');
const REGIME_DB_PATH = path.join(__dirname, '../../../regime-service/data/regime_cache.db');

import { strategyEngine } from '../services/StrategyEngine.js';

// DeepSeek API
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;

const START_TIME = new Date('2026-01-16T00:00:00Z').getTime();
const END_TIME = Date.now() - 10 * 60 * 1000;

console.log(`\n📊 AI 决策测试 (${new Date(START_TIME).toISOString()} ~ ${new Date(END_TIME).toISOString()})\n`);

if (!DEEPSEEK_API_KEY) {
  console.log('⚠️ 未设置 DEEPSEEK_API_KEY，将只显示信号，不调用 AI');
}

const klineDb = new Database(KLINE_DB_PATH, { readonly: true });
const regimeDb = new Database(REGIME_DB_PATH, { readonly: true });

function getSession(timestamp: number): string {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

function getRegime(symbol: string, timestamp: number): string {
  const stmt = regimeDb.prepare(`
    SELECT regime FROM regime_cache 
    WHERE symbol = ? AND timestamp <= ? 
    ORDER BY timestamp DESC LIMIT 1
  `);
  const row = stmt.get(symbol, timestamp) as { regime: string } | undefined;
  return row?.regime || 'SIDEWAYS';
}

function aggregate10m(m1Candles: any[]): any[] {
  const grouped = new Map<number, any[]>();
  for (const candle of m1Candles) {
    const tenMinPeriod = Math.floor(candle.time / 600) * 600;
    if (!grouped.has(tenMinPeriod)) grouped.set(tenMinPeriod, []);
    grouped.get(tenMinPeriod)!.push(candle);
  }
  const result: any[] = [];
  for (const [time, candles] of grouped.entries()) {
    if (candles.length < 10) continue;
    result.push({
      time,
      open: candles[0].open,
      high: Math.max(...candles.map(c => c.high)),
      low: Math.min(...candles.map(c => c.low)),
      close: candles[candles.length - 1].close,
      volume: candles.reduce((sum, c) => sum + c.volume, 0),
    });
  }
  return result.sort((a, b) => a.time - b.time);
}

function load10mKlines(symbol: string): any[] {
  const stmt = klineDb.prepare(`
    SELECT time, open, high, low, close, volume 
    FROM klines_1m 
    WHERE symbol = ? AND time >= ? AND time <= ?
    ORDER BY time ASC
  `);
  const startSec = Math.floor(START_TIME / 1000) - 3600 * 24;
  const endSec = Math.floor(Date.now() / 1000);
  const m1Candles = stmt.all(symbol, startSec, endSec) as any[];
  return aggregate10m(m1Candles);
}

async function fetchEnabledStrategies(symbol: string): Promise<any[]> {
  const res = await fetch(`http://localhost:3005/api/strategies?symbol=${symbol}`);
  const data = await res.json();
  if (data.success && data.data.strategies) {
    return data.data.strategies.filter((s: any) => s.enabled);
  }
  return [];
}

// 构建市场上下文
function buildMarketContext(buffer: any[], price: number, regime: string) {
  const closes = buffer.map(c => c.close);
  const highs = buffer.map(c => c.high);
  const lows = buffer.map(c => c.low);
  
  // RSI
  const rsiArr = RSI.calculate({ values: closes, period: 14 });
  const rsi = rsiArr.length > 1 ? rsiArr[rsiArr.length - 1] : 50;
  const rsiPrev = rsiArr.length > 2 ? rsiArr[rsiArr.length - 2] : rsi;
  const rsiChange = rsi - rsiPrev;
  
  // 日内高低
  const dayHigh = Math.max(...highs.slice(-144)); // 约1天
  const dayLow = Math.min(...lows.slice(-144));
  const pricePosition = dayHigh !== dayLow ? (price - dayLow) / (dayHigh - dayLow) : 0.5;
  
  // 动量
  const n = closes.length - 1;
  const price5 = n >= 5 ? closes[n - 5] : closes[n];
  const mom5 = ((price - price5) / price5) * 100;
  
  return {
    rsi: Math.round(rsi * 10) / 10,
    rsiChange: Math.round(rsiChange * 10) / 10,
    pricePosition: Math.round(pricePosition * 1000) / 1000,
    momentum: Math.round(mom5 * 1000) / 1000,
    regime,
  };
}

// 过滤行情相关内容的函数
function filterRegimeContent(items: string[] | undefined): string[] {
  if (!items) return [];
  const regimeKeywords = ['行情', 'SIDEWAYS', 'BULLISH', 'BEARISH', 'VOLATILE', '震荡', '上涨行情', '下跌行情', '趋势行情'];
  return items.filter(item => !regimeKeywords.some(kw => item.includes(kw)));
}

// AI 决策
async function aiDecision(
  strategy: any,
  marketContext: any,
  signal: { direction: string; price: number }
): Promise<{ approved: boolean; reason: string }> {
  if (!DEEPSEEK_API_KEY) {
    return { approved: true, reason: '未配置 API，默认通过' };
  }
  
  const instruction = strategy.aiInstruction;
  if (!instruction) {
    return { approved: true, reason: '无 AI 指令，默认通过' };
  }
  
  // 过滤掉行情相关的条件
  const filteredWinFeatures = filterRegimeContent(instruction.winFeatures);
  const filteredLossFeatures = filterRegimeContent(instruction.lossFeatures);
  const filteredApproveConditions = filterRegimeContent(instruction.approveConditions);
  const filteredRejectConditions = filterRegimeContent(instruction.rejectConditions);
  
  const prompt = `你是一个交易决策助手。根据策略的历史经验和当前市场状态，决定是否执行交易。

## 策略信息
- 名称: ${strategy.name}
- 方向: ${signal.direction === 'long' ? '做多(CALL)' : '做空(PUT)'}
- 历史胜率: ${strategy.historicalWinRate}%

## 策略的 AI 经验总结
成功特征: ${filteredWinFeatures.join('; ') || '无'}
失败特征: ${filteredLossFeatures.join('; ') || '无'}
批准条件: ${filteredApproveConditions.join('; ') || '无'}
拒绝条件: ${filteredRejectConditions.join('; ') || '无'}

## 当前市场状态
- RSI: ${marketContext.rsi}
- RSI变化: ${marketContext.rsiChange}
- 价格位置(日内): ${(marketContext.pricePosition * 100).toFixed(1)}%
- 动量: ${marketContext.momentum}%

请根据以上信息，判断是否应该执行此交易。
回复格式(JSON): {"approved": true/false, "reason": "简短理由"}`;

  try {
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
        max_tokens: 200,
      }),
    });
    
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || '';
    
    // 解析 JSON
    const match = content.match(/\{[\s\S]*\}/);
    if (match) {
      const result = JSON.parse(match[0]);
      return {
        approved: result.approved === true,
        reason: result.reason || '无理由',
      };
    }
    
    return { approved: true, reason: '解析失败，默认通过' };
  } catch (e: any) {
    return { approved: true, reason: `API错误: ${e.message}` };
  }
}

async function testWithAI(symbol: string) {
  console.log(`\n=== ${symbol} ===`);
  
  const klines = load10mKlines(symbol);
  const strategies = await fetchEnabledStrategies(symbol);
  console.log(`K线: ${klines.length} | 策略: ${strategies.length}`);
  
  const signals: any[] = [];
  const startIdx = klines.findIndex(k => k.time * 1000 >= START_TIME);
  const effectiveStartIdx = Math.max(30, startIdx >= 0 ? startIdx : 30);
  
  // 收集所有信号
  for (let i = effectiveStartIdx; i < klines.length; i++) {
    const kline = klines[i];
    const timestamp = kline.time * 1000;
    if (timestamp > END_TIME) break;
    
    const session = getSession(timestamp);
    const regime = getRegime(symbol, timestamp);
    const nextKline = klines[i + 1];
    if (!nextKline) continue;
    
    const buffer = klines.slice(Math.max(0, i - 100), i + 1);
    const engineCandles = buffer.map((c: any) => ({
      time: c.time * 1000,
      open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
    }));
    
    if (engineCandles.length < 25) continue;
    
    const ctx = strategyEngine.buildContext(engineCandles);
    const lastIdx = engineCandles.length - 1;
    
    for (const strategy of strategies) {
      if (strategy.sessions && !strategy.sessions.includes(session)) continue;
      
      try {
        const signalFn = strategyEngine.parseStrategy(strategy.name, ctx);
        const result = signalFn(lastIdx);
        
        if (result !== 0) {
          const expectedDir = result > 0 ? 'long' : 'short';
          if (strategy.direction === expectedDir) {
            const priceDiff = nextKline.close - kline.close;
            const isWin = strategy.direction === 'long' ? priceDiff > 0 : priceDiff < 0;
            
            signals.push({
              time: timestamp,
              strategy,
              direction: strategy.direction,
              entryPrice: kline.close,
              exitPrice: nextKline.close,
              priceDiff,
              isWin,
              session,
              regime,
              marketContext: buildMarketContext(buffer, kline.close, regime),
            });
          }
        }
      } catch (e) {}
    }
  }
  
  console.log(`原始信号数: ${signals.length}`);
  
  if (signals.length === 0) return;
  
  // 原始胜率
  const origWins = signals.filter(s => s.isWin).length;
  const origWR = (origWins / signals.length * 100).toFixed(1);
  console.log(`原始胜率: ${origWins}/${signals.length} (${origWR}%)`);
  
  if (!DEEPSEEK_API_KEY) {
    console.log('⚠️ 跳过 AI 决策（未设置 API Key）');
    return;
  }
  
  // AI 决策（测试所有信号）
  const sampledSignals = signals; // 测试所有信号
  
  console.log(`\n对所有 ${sampledSignals.length} 个信号进行 AI 决策...`);
  
  let aiApproved = 0;
  let aiRejected = 0;
  let aiApprovedWins = 0;
  let aiRejectedWins = 0;
  
  for (const sig of sampledSignals) {
    const decision = await aiDecision(sig.strategy, sig.marketContext, {
      direction: sig.direction,
      price: sig.entryPrice,
    });
    
    if (decision.approved) {
      aiApproved++;
      if (sig.isWin) aiApprovedWins++;
    } else {
      aiRejected++;
      if (sig.isWin) aiRejectedWins++;
    }
    
    const arrow = sig.direction === 'long' ? '🟢' : '🔴';
    const result = sig.isWin ? '✅' : '❌';
    const aiResult = decision.approved ? '✓批准' : '✗拒绝';
    console.log(`  ${arrow} ${new Date(sig.time).toISOString().slice(11,16)} | ${sig.strategy.name.slice(0,18).padEnd(18)} | ${result} | ${aiResult} | ${decision.reason.slice(0,30)}`);
    
    // 避免 API 限速
    await new Promise(r => setTimeout(r, 200));
  }
  
  console.log(`\n=== AI 决策统计 ===`);
  console.log(`批准: ${aiApproved} (胜率 ${aiApproved > 0 ? (aiApprovedWins/aiApproved*100).toFixed(0) : 0}%)`);
  console.log(`拒绝: ${aiRejected} (被拒信号胜率 ${aiRejected > 0 ? (aiRejectedWins/aiRejected*100).toFixed(0) : 0}%)`);
  
  if (aiRejected > 0) {
    const improvement = aiApproved > 0 
      ? ((aiApprovedWins/aiApproved) - (origWins/signals.length)) * 100
      : 0;
    console.log(`AI 提升: ${improvement > 0 ? '+' : ''}${improvement.toFixed(1)}%`);
  }
}

async function main() {
  await testWithAI('BTCUSDT');
  
  klineDb.close();
  regimeDb.close();
  
  console.log('\n✅ 测试完成');
}

main().catch(console.error);
