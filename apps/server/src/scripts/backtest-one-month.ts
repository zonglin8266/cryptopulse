/**
 * 回测脚本 - 1个月历史数据
 * 
 * 流程:
 * 1. 从 Binance 获取过去1个月的 5m K线数据
 * 2. 使用 IndicatorService 计算 RSI/Bollinger
 * 3. 使用 StrategyService 生成信号
 * 4. 每个信号用 DeepSeek AI 决策
 * 5. 计算实际结果 (10分钟后价格)
 * 6. 记录到 LanceDB
 */

import ccxt from 'ccxt';
import { tradeDecisionService } from '../services/TradeDecisionService.js';
import { IndicatorService } from '../services/IndicatorService.js';
import { StrategyService } from '../services/StrategyService.js';
import type { Signal } from '../types/index.js';
import { log } from '../utils/logger.js';

// 配置
const CONFIG = {
  symbol: 'BTCUSDT',
  timeframe: '5m',
  duration: '10m' as const,
  daysBack: 30,           // 回测天数
  minSignalGap: 30,       // 信号最小间隔(分钟)，避免过于频繁
  maxSignalsPerDay: 10,   // 每天最多信号数
  delayBetweenCalls: 2000, // DeepSeek调用间隔(ms)，避免限流
};

// 休眠函数
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// 获取历史K线
async function fetchHistoricalKlines(exchange: ccxt.binance, days: number) {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const allKlines: any[] = [];
  let fetchSince = since;
  
  log.info(`📊 获取过去 ${days} 天的 ${CONFIG.timeframe} K线数据...`);
  
  while (fetchSince < Date.now()) {
    const klines = await exchange.fetchOHLCV(
      CONFIG.symbol.replace('USDT', '/USDT'),
      CONFIG.timeframe,
      fetchSince,
      1000
    );
    
    if (klines.length === 0) break;
    
    allKlines.push(...klines);
    fetchSince = klines[klines.length - 1][0] + 1;
    
    // 避免限流
    await sleep(200);
  }
  
  log.info(`✅ 获取了 ${allKlines.length} 根K线`);
  return allKlines;
}

// 判断结果
function determineResult(
  direction: 'CALL' | 'PUT',
  entryPrice: number,
  exitPrice: number
): 'WIN' | 'LOSS' {
  if (direction === 'CALL') {
    return exitPrice > entryPrice ? 'WIN' : 'LOSS';
  } else {
    return exitPrice < entryPrice ? 'WIN' : 'LOSS';
  }
}

// 主函数
async function main() {
  log.info('═══════════════════════════════════════════');
  log.info('  🔄 CryptoPulse 1个月回测');
  log.info('═══════════════════════════════════════════');
  
  // 初始化
  const exchange = new ccxt.binance({ enableRateLimit: true });
  await tradeDecisionService.initialize();
  
  // 获取历史数据
  const klines = await fetchHistoricalKlines(exchange, CONFIG.daysBack);
  
  // 转换为标准格式
  const candles = klines.map(([time, open, high, low, close, volume]) => ({
    time: Math.floor(time / 1000),
    open, high, low, close, volume,
  }));
  
  // 统计
  let totalSignals = 0;
  let approvedSignals = 0;
  let rejectedSignals = 0;
  let wins = 0;
  let losses = 0;
  let approvedWins = 0;
  let approvedLosses = 0;
  
  // 上次信号时间 (避免过于频繁)
  let lastSignalTime = 0;
  let signalsToday = 0;
  let currentDay = '';
  
  // 遍历K线，寻找信号
  log.info(`\n📈 开始分析 ${candles.length} 根K线...\n`);
  
  // 从第100根开始（需要足够数据计算指标）
  for (let i = 100; i < candles.length - 2; i++) {
    const candle = candles[i];
    const candleDay = new Date(candle.time * 1000).toISOString().split('T')[0];
    
    // 重置每日计数
    if (candleDay !== currentDay) {
      currentDay = candleDay;
      signalsToday = 0;
    }
    
    // 检查每日限制
    if (signalsToday >= CONFIG.maxSignalsPerDay) continue;
    
    // 检查信号间隔
    const timeSinceLastSignal = (candle.time * 1000 - lastSignalTime) / 60000;
    if (timeSinceLastSignal < CONFIG.minSignalGap) continue;
    
    // 获取历史数据用于计算指标
    const historicalCandles = candles.slice(Math.max(0, i - 100), i + 1);
    const closes = historicalCandles.map(c => c.close);
    
    if (closes.length < 20) continue;
    
    // 计算指标
    const indicators = IndicatorService.getLatestIndicators(closes);
    if (!indicators.rsi || !indicators.bollinger) continue;
    
    // 生成信号
    const signal = StrategyService.analyze({
      price: candle.close,
      cvd: 0, // 回测时没有CVD
      rsi: indicators.rsi,
      bollinger: indicators.bollinger,
    });
    
    // 只处理非中性信号
    if (signal.type === 'NEUTRAL') continue;
    
    // 找到10分钟后的K线 (2根5分钟K线)
    const exitCandle = candles[i + 2];
    if (!exitCandle) continue;
    
    totalSignals++;
    lastSignalTime = candle.time * 1000;
    signalsToday++;
    
    // 构建完整信号
    const fullSignal: Signal = {
      type: signal.type,
      price: candle.close,
      time: candle.time * 1000,
      reasons: signal.reasons,
      confidence: signal.confidence,
      symbol: CONFIG.symbol,
      timeframe: CONFIG.timeframe,
    };
    
    // 市场上下文
    const marketContext = {
      regime: 'SIDEWAYS' as const, // 回测时简化
      rsi: indicators.rsi,
      cvd: 0,
      bollingerPosition: indicators.bollinger.pb < 0 
        ? 'below_lower' as const 
        : indicators.bollinger.pb > 1 
          ? 'above_upper' as const 
          : 'middle' as const,
      price: candle.close,
    };
    
    // DeepSeek AI 决策
    const { decision, tradeId } = await tradeDecisionService.makeDecision(
      fullSignal,
      CONFIG.duration,
      marketContext
    );
    
    // 计算实际结果
    const direction = signal.type.includes('CALL') ? 'CALL' : 'PUT';
    const exitPrice = exitCandle.close;
    const actualResult = determineResult(direction as 'CALL' | 'PUT', candle.close, exitPrice);
    
    // 更新统计
    if (actualResult === 'WIN') {
      wins++;
      if (decision.approved) approvedWins++;
    } else {
      losses++;
      if (decision.approved) approvedLosses++;
    }
    
    if (decision.approved) {
      approvedSignals++;
    } else {
      rejectedSignals++;
    }
    
    // 记录复盘到 LanceDB
    await tradeDecisionService.reviewTrade(tradeId, exitPrice, actualResult);
    
    // 进度日志
    const dateStr = new Date(candle.time * 1000).toLocaleString('zh-CN');
    const priceDelta = ((exitPrice - candle.close) / candle.close * 100).toFixed(3);
    log.info(
      `#${totalSignals} | ${dateStr} | ${direction} | ` +
      `$${candle.close.toFixed(1)} → $${exitPrice.toFixed(1)} (${priceDelta}%) | ` +
      `${actualResult} | AI: ${decision.approved ? '✅执行' : '❌拒绝'} (${decision.confidence}%)`
    );
    
    // 避免 DeepSeek 限流
    await sleep(CONFIG.delayBetweenCalls);
    
    // 每50个信号输出中间统计
    if (totalSignals % 50 === 0) {
      const currentWinRate = ((wins / totalSignals) * 100).toFixed(1);
      const approvedTotal = approvedWins + approvedLosses;
      const approvedWinRate = approvedTotal > 0 ? ((approvedWins / approvedTotal) * 100).toFixed(1) : 'N/A';
      log.info(`\n📊 中间统计 (${totalSignals}条):`);
      log.info(`   总胜率: ${currentWinRate}% | AI执行胜率: ${approvedWinRate}%`);
      log.info(`   通过率: ${((approvedSignals / totalSignals) * 100).toFixed(1)}%\n`);
    }
  }
  
  // 最终统计
  log.info('\n═══════════════════════════════════════════');
  log.info('  📊 回测完成 - 最终统计');
  log.info('═══════════════════════════════════════════');
  log.info(`总信号数: ${totalSignals}`);
  log.info(`总胜率: ${((wins / totalSignals) * 100).toFixed(2)}% (${wins}胜 / ${losses}负)`);
  log.info('');
  log.info(`AI 通过: ${approvedSignals} (${((approvedSignals / totalSignals) * 100).toFixed(1)}%)`);
  log.info(`AI 拒绝: ${rejectedSignals} (${((rejectedSignals / totalSignals) * 100).toFixed(1)}%)`);
  log.info('');
  
  const approvedTotal = approvedWins + approvedLosses;
  const rejectedTotal = (wins - approvedWins) + (losses - approvedLosses);
  
  if (approvedTotal > 0) {
    log.info(`AI 执行的交易胜率: ${((approvedWins / approvedTotal) * 100).toFixed(2)}% (${approvedWins}胜 / ${approvedLosses}负)`);
  }
  if (rejectedTotal > 0) {
    const rejectedWins = wins - approvedWins;
    log.info(`AI 拒绝的交易胜率: ${((rejectedWins / rejectedTotal) * 100).toFixed(2)}% (${rejectedWins}胜 / ${losses - approvedLosses}负)`);
  }
  
  log.info('═══════════════════════════════════════════');
  log.info('✅ 所有数据已记录到 LanceDB');
  log.info('   前端可通过 "加载回测数据" 按钮查看');
  log.info('═══════════════════════════════════════════');
}

main().catch((e) => {
  console.error('回测失败:', e);
  process.exit(1);
});
