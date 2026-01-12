/**
 * 精英策略 + DeepSeek AI 决策回测
 * 
 * 基于 backtest-elite-v2 的30个优选策略
 * 每个信号都用 DeepSeek AI 进行决策审核
 * 结果记录到 LanceDB，前端可查看
 */

import ccxt from 'ccxt';
import { RSI, MACD, BollingerBands, ATR, EMA } from 'technicalindicators';
import { tradeDecisionService } from '../services/TradeDecisionService.js';
import type { Signal as AppSignal } from '../types/index.js';
import { log } from '../utils/logger.js';

const CONFIG = {
  symbol: 'BTC/USDT',
  symbolClean: 'BTCUSDT',
  timeframe: '5m',
  lookbackDays: 1,         // 1天回测
  holdingPeriod: 6,        // 30分钟 = 6根5分钟K线
  duration: '30m' as const,
  cooldownBars: 3,         // 冷却期
  delayBetweenCalls: 1500, // DeepSeek调用间隔(ms)
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface LocalSignal {
  time: number;
  price: number;
  direction: 'long' | 'short';
  strategy: string;
  session: string;
  rsi: number;
  bbPosition: string;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function fetchData(): Promise<Candle[]> {
  log.info('📥 获取历史数据...');
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  const allCandles: Candle[] = [];
  let since = Date.now() - CONFIG.lookbackDays * 24 * 60 * 60 * 1000;
  
  while (allCandles.length < CONFIG.lookbackDays * 24 * 12) {
    const ohlcv = await exchange.fetchOHLCV(CONFIG.symbol, CONFIG.timeframe, since, 1500);
    if (ohlcv.length === 0) break;
    
    for (const bar of ohlcv) {
      allCandles.push({
        time: bar[0] as number,
        open: bar[1] as number,
        high: bar[2] as number,
        low: bar[3] as number,
        close: bar[4] as number,
        volume: bar[5] as number,
      });
    }
    
    since = ohlcv[ohlcv.length - 1][0] as number + 1;
    if (ohlcv.length < 1500) break;
    await sleep(100);
  }

  log.info(`✅ 获取 ${allCandles.length} 根K线`);
  return allCandles;
}

function getSession(timestamp: number): { session: string; hour: number } {
  const hour = new Date(timestamp).getUTCHours();
  let session: string;
  if (hour >= 0 && hour < 8) session = 'asia';
  else if (hour >= 8 && hour < 14) session = 'europe';
  else if (hour >= 14 && hour < 21) session = 'us';
  else session = 'late';
  return { session, hour };
}

function getVolumeRatio(candles: Candle[], i: number): number {
  const current = candles[i].volume;
  let sum = 0;
  for (let j = i - 20; j < i; j++) sum += candles[j]?.volume || 0;
  return sum > 0 ? current / (sum / 20) : 1;
}

function generateSignals(candles: Candle[]): LocalSignal[] {
  log.info('📊 运行30个精英策略...');
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 指标计算
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  const macdValues = MACD.calculate({
    values: closes, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9,
    SimpleMAOscillator: false, SimpleMASignal: false,
  });
  const macdOffset = closes.length - macdValues.length;
  
  const ema20 = EMA.calculate({ values: closes, period: 20 });
  const emaOffset = closes.length - ema20.length;
  
  const signals: LocalSignal[] = [];
  let lastSignalIdx = -CONFIG.cooldownBars - 1;
  
  for (let i = 30; i < candles.length - CONFIG.holdingPeriod; i++) {
    if (i - lastSignalIdx < CONFIG.cooldownBars) continue;
    
    const candle = candles[i];
    const { session } = getSession(candle.time);
    
    // 动量
    const price3 = candles[i - 3]?.close || candle.close;
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const price20 = candles[i - 20]?.close || candle.close;
    const mom3 = ((candle.close - price3) / price3) * 100;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    const mom20 = ((candle.close - price20) / price20) * 100;
    
    // RSI
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    const rsiPrev = rsiIdx > 0 ? rsiValues[rsiIdx - 1] : 50;
    
    // BB
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbWidth = bb ? (bb.upper - bb.lower) / bb.middle * 100 : 0;
    
    // ATR
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    const atrSpike = atr > atrPrev * 1.2;
    
    // MACD
    const macdIdx = i - macdOffset;
    const macd = macdIdx >= 0 ? macdValues[macdIdx] : null;
    const macdPrev = macdIdx > 0 ? macdValues[macdIdx - 1] : null;
    const histogram = macd?.histogram || 0;
    const histUp = macd && macdPrev && (macd.histogram || 0) > (macdPrev.histogram || 0);
    const histDown = macd && macdPrev && (macd.histogram || 0) < (macdPrev.histogram || 0);
    
    // EMA
    const emaIdx = i - emaOffset;
    const ema = emaIdx >= 0 ? ema20[emaIdx] : candle.close;
    const aboveEma = candle.close > ema;
    const belowEma = candle.close < ema;
    
    // 成交量
    const volRatio = getVolumeRatio(candles, i);
    const lowVol = volRatio < 0.6;
    const highVol = volRatio > 1.5;
    const veryHighVol = volRatio > 2.0;
    
    // K线形态
    const body = Math.abs(candle.close - candle.open);
    const totalRange = candle.high - candle.low;
    const isBullish = candle.close > candle.open;
    const isBearish = candle.close < candle.open;
    const bigBody = body > totalRange * 0.7;
    const doji = body < totalRange * 0.1 && totalRange > 0;
    
    // 连续K线
    const prev1 = candles[i - 1];
    const prev2 = candles[i - 2];
    const consecutiveUp = prev1.close > prev1.open && prev2.close > prev2.open && isBullish;
    const consecutiveDown = prev1.close < prev1.open && prev2.close < prev2.open && isBearish;
    
    let direction: 'long' | 'short' | null = null;
    let strategy = '';
    
    // ===== 只用胜率>60%的12个精英策略 =====
    
    // 核心高胜率策略 (>70%)
    if (mom20 > 1.5) { direction = 'short'; strategy = '长周期涨'; }  // 82%
    else if (session === 'late' && mom10 < -0.4) { direction = 'long'; strategy = '晚间下跌'; }  // 71%
    else if (session === 'us' && mom10 > 0.7) { direction = 'short'; strategy = '美盘超涨'; }  // 71%
    
    // 高胜率策略 (65-70%)
    else if (doji && mom5 < -0.3 && session !== 'asia') { direction = 'long'; strategy = 'Doji多'; }  // 69%
    else if (bb && bbWidth < 2 && candle.close < bb.lower && session !== 'asia') { direction = 'long'; strategy = 'BB收窄多'; }  // 67%
    else if (lowVol && mom5 < -0.3 && session !== 'asia') { direction = 'long'; strategy = '缩量跌'; }  // 65%
    else if (mom10 > 1.0) { direction = 'short'; strategy = '超涨回调'; }  // 65%
    
    // 中等胜率策略 (60-65%)
    else if (session === 'us' && rsi < 30) { direction = 'long'; strategy = '美盘RSI低'; }  // 64%
    else if (atrSpike && mom5 < -0.3 && session !== 'asia') { direction = 'long'; strategy = '波动反转多'; }  // 64%
    else if (belowEma && rsi < 40 && mom5 < -0.2 && session !== 'asia') { direction = 'long'; strategy = 'EMA下多'; }  // 64%
    else if (bb && candle.close > bb.upper && rsi > 68 && mom5 > 0.2) { direction = 'short'; strategy = 'BB+RSI空'; }  // 62%
    else if (bb && candle.close < bb.lower && rsi < 32 && mom5 < -0.2 && session !== 'asia') { direction = 'long'; strategy = 'BB+RSI多'; }  // 61%
    
    if (direction) {
      // BB位置判断
      let bbPosition = 'middle';
      if (bb) {
        if (candle.close > bb.upper) bbPosition = 'above_upper';
        else if (candle.close < bb.lower) bbPosition = 'below_lower';
      }
      
      signals.push({
        time: candle.time,
        price: candle.close,
        direction,
        strategy,
        session,
        rsi,
        bbPosition,
      });
      
      lastSignalIdx = i;
    }
  }
  
  log.info(`✅ 生成 ${signals.length} 个信号`);
  return signals;
}

async function main() {
  log.info('═══════════════════════════════════════════');
  log.info('  🚀 精英策略 + DeepSeek AI 回测');
  log.info('═══════════════════════════════════════════');
  
  // 初始化
  await tradeDecisionService.initialize();
  const candles = await fetchData();
  const signals = generateSignals(candles);
  
  if (signals.length === 0) {
    log.info('⚠️ 没有生成任何信号');
    return;
  }
  
  // 统计
  let totalSignals = 0;
  let approvedSignals = 0;
  let wins = 0, losses = 0;
  let approvedWins = 0, approvedLosses = 0;
  
  log.info(`\n📈 开始 AI 决策审核 (${signals.length} 个信号)...\n`);
  
  // 为每个信号找到对应的K线索引
  const candleMap = new Map<number, number>();
  candles.forEach((c, i) => candleMap.set(c.time, i));
  
  for (const sig of signals) {
    totalSignals++;
    
    const candleIdx = candleMap.get(sig.time);
    if (candleIdx === undefined || candleIdx + CONFIG.holdingPeriod >= candles.length) continue;
    
    const exitCandle = candles[candleIdx + CONFIG.holdingPeriod];
    const exitPrice = exitCandle.close;
    
    // 判断实际结果
    const pnl = sig.direction === 'long'
      ? exitPrice - sig.price
      : sig.price - exitPrice;
    const actualResult: 'WIN' | 'LOSS' = pnl > 0 ? 'WIN' : 'LOSS';
    const priceDelta = ((exitPrice - sig.price) / sig.price * 100).toFixed(3);
    
    // 构建信号
    const appSignal: AppSignal = {
      type: sig.direction === 'long' ? 'CALL' : 'PUT',
      price: sig.price,
      time: sig.time,
      reasons: [sig.strategy],
      confidence: 60,
      symbol: CONFIG.symbolClean,
      timeframe: CONFIG.timeframe,
    };
    
    // 市场上下文
    const marketContext = {
      regime: 'SIDEWAYS' as const,
      rsi: sig.rsi,
      cvd: 0,
      bollingerPosition: sig.bbPosition as any,
      price: sig.price,
    };
    
    // DeepSeek AI 决策
    const { decision, tradeId } = await tradeDecisionService.makeDecision(
      appSignal,
      CONFIG.duration,
      marketContext
    );
    
    // 等待LanceDB写入完成
    await sleep(100);
    
    // 统计
    if (actualResult === 'WIN') {
      wins++;
      if (decision.approved) approvedWins++;
    } else {
      losses++;
      if (decision.approved) approvedLosses++;
    }
    
    if (decision.approved) approvedSignals++;
    
    // 复盘分析
    const review = await tradeDecisionService.reviewTrade(tradeId, exitPrice, actualResult);
    
    // 判断AI决策是否正确
    const aiCorrect = (decision.approved && actualResult === 'WIN') || (!decision.approved && actualResult === 'LOSS');
    const aiWrong = (decision.approved && actualResult === 'LOSS') || (!decision.approved && actualResult === 'WIN');
    
    // 详细日志
    const dateStr = new Date(sig.time).toLocaleString('zh-CN');
    const aiStatus = decision.approved ? '✅执行' : '❌拒绝';
    const resultEmoji = actualResult === 'WIN' ? '🟢' : '🔴';
    const aiJudge = aiCorrect ? '✅正确' : (aiWrong ? '❌错误' : '');
    
    log.info(
      `#${totalSignals} | ${sig.strategy} | ${sig.direction.toUpperCase()} | ` +
      `RSI:${sig.rsi.toFixed(0)} BB:${sig.bbPosition} | ` +
      `${resultEmoji}${actualResult}(${priceDelta}%) | ` +
      `AI:${aiStatus} | ${aiJudge}`
    );
    
    // 输出AI决策理由和复盘总结
    log.info(`   决策: ${decision.reason}`);
    if (review) {
      log.info(`   复盘: ${review.summary}`);
      if (review.lessonsLearned && review.lessonsLearned !== '无经验教训') {
        log.info(`   改进: ${review.lessonsLearned}`);
      }
    }
    log.info('');
    
    // 中间统计
    if (totalSignals % 50 === 0) {
      const rate = ((wins / totalSignals) * 100).toFixed(1);
      const approvedTotal = approvedWins + approvedLosses;
      const aiRate = approvedTotal > 0 ? ((approvedWins / approvedTotal) * 100).toFixed(1) : 'N/A';
      const passRate = ((approvedSignals / totalSignals) * 100).toFixed(1);
      log.info('='.repeat(70));
      log.info(`📊 进度 ${totalSignals}/${signals.length}`);
      log.info(`   总胜率: ${rate}% | AI执行胜率: ${aiRate}% | 通过率: ${passRate}%`);
      log.info('='.repeat(70) + '\n');
    }
    
    await sleep(CONFIG.delayBetweenCalls);
  }
  
  // 最终统计
  log.info('\n═══════════════════════════════════════════');
  log.info('  📊 回测完成');
  log.info('═══════════════════════════════════════════');
  log.info(`总信号: ${totalSignals}`);
  log.info(`策略胜率: ${((wins / totalSignals) * 100).toFixed(1)}% (${wins}胜/${losses}负)`);
  log.info(`AI通过率: ${((approvedSignals / totalSignals) * 100).toFixed(1)}%`);
  
  const approvedTotal = approvedWins + approvedLosses;
  if (approvedTotal > 0) {
    log.info(`AI执行胜率: ${((approvedWins / approvedTotal) * 100).toFixed(1)}% (${approvedWins}胜/${approvedLosses}负)`);
  }
  
  const rejectedWins = wins - approvedWins;
  const rejectedLosses = losses - approvedLosses;
  const rejectedTotal = rejectedWins + rejectedLosses;
  if (rejectedTotal > 0) {
    log.info(`AI拒绝胜率: ${((rejectedWins / rejectedTotal) * 100).toFixed(1)}% (${rejectedWins}胜/${rejectedLosses}负)`);
  }
  
  log.info('═══════════════════════════════════════════');
  log.info('✅ 数据已保存到 LanceDB');
}

main().catch(e => {
  console.error('回测失败:', e);
  process.exit(1);
});
