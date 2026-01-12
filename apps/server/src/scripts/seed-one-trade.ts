/**
 * Seed one trade using DeepSeek decision + review, store into LanceDB
 * 用于前端历史记录显示验证（包含：币种/方向/时长/开始结束时间与价格/结果/AI决策/总结）
 */

import { tradeDecisionService } from '../services/TradeDecisionService.js';
import { regimeService } from '../services/RegimeService.js';
import { IndicatorService } from '../services/IndicatorService.js';
import { marketService } from '../services/MarketService.js';
import type { Signal } from '../types/index.js';

async function main() {
  const symbol = 'BTCUSDT';
  const timeframe = '5m';

  // 启动最基本的行情依赖（只取一次，不保活）
  // 如果无法连接，就用静态值兜底
  try {
    await marketService.start(symbol);
    // 等待少许时间拉到一批K线
    await new Promise(r => setTimeout(r, 1500));
  } catch { /* ignore */ }

  const kline = marketService.getCurrentKline(timeframe as any);
  const closes = marketService.getCloses(timeframe as any);
  const indicators = closes.length >= 20 ? IndicatorService.getLatestIndicators(closes) : { rsi: 50, bollinger: null };
  const price = kline?.close ?? 50000;

  // 1) 构造一条信号（模拟真实）
  const signal: Signal = {
    type: Math.random() > 0.5 ? 'CALL' : 'PUT',
    price,
    time: Date.now(),
    reasons: ['seed-one-trade'],
    confidence: 60,
    symbol,
    timeframe,
  };

  // 2) 市场上下文
  const regime = regimeService.getCurrentRegime?.() ?? 'SIDEWAYS';
  const cvd = marketService.getCurrentCVD(timeframe as any)?.cumulative ?? 0;
  const boll = indicators.bollinger;

  const ctx = {
    regime,
    rsi: indicators.rsi ?? 50,
    cvd,
    bollingerPosition: boll ? (boll.pb < 0 ? 'below_lower' : (boll.pb > 1 ? 'above_upper' : 'middle')) : 'middle',
    price,
  } as const;

  // 3) 初始化DeepSeek/LanceDB
  await tradeDecisionService.initialize();

  // 4) AI决策
  const { decision, tradeId } = await tradeDecisionService.makeDecision(signal, '10m', ctx);

  // 5) 立即给出结果（用于前端验证展示）：
  //    - 若批准，则模拟一个微盈利WIN；若拒绝，则模拟LOSS（便于前端颜色/标签检查）
  const approved = decision.approved;
  const exitPrice = approved
    ? Math.round(price * 1.002 * 100) / 100  // +0.2%
    : Math.round(price * 0.998 * 100) / 100; // -0.2%

  const result = approved
    ? (signal.type.includes('CALL') ? (exitPrice > price ? 'WIN' : 'LOSS') : (exitPrice < price ? 'WIN' : 'LOSS'))
    : 'LOSS';

  const review = await tradeDecisionService.reviewTrade(tradeId, exitPrice, result as 'WIN'|'LOSS');

  // 输出检查信息
  const delta = ((exitPrice - price) / price * 100).toFixed(2);
  console.log('—'.repeat(60));
  console.log('Seed Trade Created');
  console.log({
    id: tradeId,
    symbol,
    direction: signal.type.includes('CALL') ? 'CALL' : 'PUT',
    duration: '10m',
    entry: price,
    exit: exitPrice,
    changePct: `${delta}%`,
    result,
    ai: `${approved ? '执行' : '拒绝'} (${decision.confidence}%) - ${decision.reason}`,
    review: review?.summary || 'N/A',
  });
  console.log('—'.repeat(60));

  // 关闭临时行情连接（不影响正在跑的server）
  try { await marketService.disconnect(); } catch {}
}

main().catch((e) => { console.error(e); process.exit(1); });
