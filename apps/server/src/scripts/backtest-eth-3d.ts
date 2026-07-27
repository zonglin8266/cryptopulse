/**
 * ETH 3天回测脚本
 * 使用精英策略配置测试 ETHUSDT 的胜率
 */

import ccxt from 'ccxt';
import { RSI, BollingerBands, EMA, ATR } from 'technicalindicators';
import { strategyManager, type StrategyConfig } from '../config/strategies.js';

const CONFIG = {
  symbol: 'ETH/USDT',
  timeframes: ['10m', '30m'] as const,  // 测试两个持仓周期
  lookbackDays: 30,
};

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Signal {
  time: number;
  price: number;
  direction: 'long' | 'short';
  strategy: string;
  holdingPeriod: '10m' | '30m';
  session: string;
  exitPrice: number;
  win: boolean;
}

type Session = 'asia' | 'europe' | 'us' | 'late';

// 获取交易时段
function getSession(timestamp: number): Session {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

// 从 Binance 获取历史数据
async function fetchData(timeframe: string): Promise<Candle[]> {
  console.log(`📥 正在获取 ${CONFIG.symbol} ${timeframe} 历史数据...`);
  
  const exchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'future' },
  });

  // 对于 10m，需要获取 1m 数据然后聚合
  const actualTf = timeframe === '10m' ? '1m' : timeframe;
  
  const tfMinutes = actualTf === '1m' ? 1 : actualTf === '5m' ? 5 : actualTf === '15m' ? 15 : 30;
  const totalBarsNeeded = Math.ceil((CONFIG.lookbackDays * 24 * 60) / tfMinutes) + 100;
  
  const allCandles: Candle[] = [];
  let since = Date.now() - (CONFIG.lookbackDays + 1) * 24 * 60 * 60 * 1000;
  
  while (allCandles.length < totalBarsNeeded) {
    const ohlcv = await exchange.fetchOHLCV(CONFIG.symbol, actualTf, since, 1500);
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
    await new Promise(r => setTimeout(r, 100));
  }

  // 如果是 10m，聚合 1m 数据
  if (timeframe === '10m') {
    const aggregated = aggregate10m(allCandles);
    console.log(`✅ 聚合为 ${aggregated.length} 根 10m K 线`);
    return aggregated;
  }

  console.log(`✅ 总共获取 ${allCandles.length} 根 ${timeframe} K 线`);
  return allCandles;
}

// 聚合 1m -> 10m
function aggregate10m(m1Candles: Candle[]): Candle[] {
  const result: Candle[] = [];
  const grouped = new Map<number, Candle[]>();
  
  for (const candle of m1Candles) {
    const period = Math.floor(candle.time / (10 * 60 * 1000)) * (10 * 60 * 1000);
    if (!grouped.has(period)) {
      grouped.set(period, []);
    }
    grouped.get(period)!.push(candle);
  }
  
  for (const [time, candles] of grouped.entries()) {
    if (candles.length < 5) continue; // 至少需要一半的数据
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

// 检查策略条件
function checkStrategyConditions(
  strategy: StrategyConfig,
  ctx: {
    price: number;
    rsi: number;
    mom3: number;
    mom5: number;
    mom10: number;
    mom20: number;
    bbUpper: number | null;
    bbLower: number | null;
    bbWidth: number;
    ema20: number | null;
    atrSpike: boolean;
    volRatio: number;
    doji: boolean;
    session: Session;
  }
): boolean {
  const { conditions } = strategy;

  // RSI 条件
  if (conditions.rsiMin !== undefined && ctx.rsi < conditions.rsiMin) return false;
  if (conditions.rsiMax !== undefined && ctx.rsi > conditions.rsiMax) return false;

  // 动量条件
  const momPeriod = conditions.momPeriod || 5;
  const momValue = momPeriod === 3 ? ctx.mom3 : momPeriod === 10 ? ctx.mom10 : momPeriod === 20 ? ctx.mom20 : ctx.mom5;
  if (conditions.momMin !== undefined && momValue < conditions.momMin) return false;
  if (conditions.momMax !== undefined && momValue > conditions.momMax) return false;

  // 布林带位置
  if (conditions.bbPosition === 'above_upper') {
    if (ctx.bbUpper === null || ctx.price <= ctx.bbUpper) return false;
  } else if (conditions.bbPosition === 'below_lower') {
    if (ctx.bbLower === null || ctx.price >= ctx.bbLower) return false;
  }

  // 布林带宽度
  if (conditions.bbWidthMax !== undefined && ctx.bbWidth > conditions.bbWidthMax) return false;

  // 成交量比率
  if (conditions.volumeRatioMin !== undefined && ctx.volRatio < conditions.volumeRatioMin) return false;
  if (conditions.volumeRatioMax !== undefined && ctx.volRatio > conditions.volumeRatioMax) return false;

  // ATR 放大
  if (conditions.atrSpike === true && !ctx.atrSpike) return false;

  // Doji 形态
  if (conditions.doji === true && !ctx.doji) return false;

  // EMA 位置
  if (conditions.belowEma === true) {
    if (ctx.ema20 === null || ctx.price >= ctx.ema20) return false;
  }
  if (conditions.aboveEma === true) {
    if (ctx.ema20 === null || ctx.price <= ctx.ema20) return false;
  }

  return true;
}

// 生成信号
function generateSignals(candles: Candle[], holdingPeriod: '10m' | '30m'): Signal[] {
  console.log(`\n📊 应用精英策略 (${holdingPeriod})...`);
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  
  // 指标计算
  const rsiValues = RSI.calculate({ values: closes, period: 14 });
  const rsiOffset = closes.length - rsiValues.length;
  
  const bbValues = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
  const bbOffset = closes.length - bbValues.length;
  
  const emaValues = EMA.calculate({ values: closes, period: 20 });
  const emaOffset = closes.length - emaValues.length;
  
  const atrValues = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const atrOffset = closes.length - atrValues.length;
  
  // 获取启用的策略
  const strategies = strategyManager.getEnabledStrategies()
    .filter(s => s.holdingPeriod === holdingPeriod);
  
  console.log(`启用的 ${holdingPeriod} 策略: ${strategies.length} 个`);
  
  const signals: Signal[] = [];
  const holdingBars = holdingPeriod === '10m' ? 1 : 1; // 持仓1根K线
  
  // 信号冷却 (5根K线)
  let lastSignalIdx = -6;
  
  for (let i = 30; i < candles.length - holdingBars; i++) {
    // 冷却检查
    if (i - lastSignalIdx < 5) continue;
    
    const candle = candles[i];
    const session = getSession(candle.time);
    
    // 计算指标
    const price3 = candles[i - 3]?.close || candle.close;
    const price5 = candles[i - 5]?.close || candle.close;
    const price10 = candles[i - 10]?.close || candle.close;
    const price20 = candles[i - 20]?.close || candle.close;
    const mom3 = ((candle.close - price3) / price3) * 100;
    const mom5 = ((candle.close - price5) / price5) * 100;
    const mom10 = ((candle.close - price10) / price10) * 100;
    const mom20 = ((candle.close - price20) / price20) * 100;
    
    const rsiIdx = i - rsiOffset;
    const rsi = rsiIdx >= 0 ? rsiValues[rsiIdx] : 50;
    
    const bbIdx = i - bbOffset;
    const bb = bbIdx >= 0 ? bbValues[bbIdx] : null;
    const bbUpper = bb?.upper || null;
    const bbLower = bb?.lower || null;
    const bbWidth = bb ? ((bb.upper - bb.lower) / bb.middle) * 100 : 5;
    
    const emaIdx = i - emaOffset;
    const ema20 = emaIdx >= 0 ? emaValues[emaIdx] : null;
    
    const atrIdx = i - atrOffset;
    const atr = atrIdx >= 0 ? atrValues[atrIdx] : 0;
    const atrPrev = atrIdx > 0 ? atrValues[atrIdx - 1] : atr;
    const atrSpike = atr > atrPrev * 1.3;
    
    // 成交量比率
    let volSum = 0;
    for (let j = i - 20; j < i; j++) volSum += candles[j]?.volume || 0;
    const volRatio = volSum > 0 ? candle.volume / (volSum / 20) : 1;
    
    // Doji 形态
    const body = Math.abs(candle.close - candle.open);
    const range = candle.high - candle.low;
    const doji = range > 0 && body / range < 0.1;
    
    const ctx = {
      price: candle.close,
      rsi,
      mom3,
      mom5,
      mom10,
      mom20,
      bbUpper,
      bbLower,
      bbWidth,
      ema20,
      atrSpike,
      volRatio,
      doji,
      session,
    };
    
    // 匹配策略
    for (const strategy of strategies) {
      // 检查时段
      if (!strategy.sessions.includes(session)) continue;
      
      // 检查条件
      if (checkStrategyConditions(strategy, ctx)) {
        const exitCandle = candles[i + holdingBars];
        if (!exitCandle) continue;
        
        const direction = strategy.direction;
        const win = direction === 'long' 
          ? exitCandle.close > candle.close 
          : exitCandle.close < candle.close;
        
        signals.push({
          time: candle.time,
          price: candle.close,
          direction,
          strategy: strategy.name,
          holdingPeriod,
          session,
          exitPrice: exitCandle.close,
          win,
        });
        
        lastSignalIdx = i;
        break; // 每根K线只发一个信号
      }
    }
  }
  
  return signals;
}

// 打印结果
function printResults(signals: Signal[], holdingPeriod: string): void {
  if (signals.length === 0) {
    console.log(`\n❌ ${holdingPeriod}: 没有信号`);
    return;
  }
  
  const wins = signals.filter(s => s.win).length;
  const winRate = ((wins / signals.length) * 100).toFixed(1);
  
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`  ETH ${holdingPeriod} 回测结果 (${CONFIG.lookbackDays} 天)`);
  console.log(`${'═'.repeat(60)}`);
  console.log(`  总信号数: ${signals.length}`);
  console.log(`  胜利: ${wins} | 失败: ${signals.length - wins}`);
  console.log(`  胜率: ${winRate}%`);
  console.log(`${'═'.repeat(60)}`);
  
  // 按策略统计
  const byStrategy = new Map<string, { wins: number; total: number }>();
  for (const s of signals) {
    const stats = byStrategy.get(s.strategy) || { wins: 0, total: 0 };
    stats.total++;
    if (s.win) stats.wins++;
    byStrategy.set(s.strategy, stats);
  }
  
  console.log(`\n📊 按策略统计:`);
  const sortedStrategies = [...byStrategy.entries()]
    .sort((a, b) => (b[1].wins / b[1].total) - (a[1].wins / a[1].total));
  
  for (const [name, stats] of sortedStrategies) {
    const wr = ((stats.wins / stats.total) * 100).toFixed(1);
    const emoji = parseFloat(wr) >= 60 ? '✅' : parseFloat(wr) >= 50 ? '⚠️' : '❌';
    console.log(`  ${emoji} ${name}: ${stats.wins}/${stats.total} (${wr}%)`);
  }
  
  // 按时段统计
  const bySession = new Map<string, { wins: number; total: number }>();
  for (const s of signals) {
    const stats = bySession.get(s.session) || { wins: 0, total: 0 };
    stats.total++;
    if (s.win) stats.wins++;
    bySession.set(s.session, stats);
  }
  
  console.log(`\n📊 按时段统计:`);
  for (const [session, stats] of bySession) {
    const wr = ((stats.wins / stats.total) * 100).toFixed(1);
    console.log(`  ${session}: ${stats.wins}/${stats.total} (${wr}%)`);
  }
  
  // 最近5个信号
  console.log(`\n📋 最近 5 个信号:`);
  const recent = signals.slice(-5);
  for (const s of recent) {
    const time = new Date(s.time).toLocaleString();
    const emoji = s.win ? '✅' : '❌';
    console.log(`  ${emoji} ${time} | ${s.direction.toUpperCase()} @ $${s.price.toFixed(2)} | ${s.strategy}`);
  }
}

// 主函数
async function main() {
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`  ETH 精英策略回测 (${CONFIG.lookbackDays} 天)`);
  console.log(`${'═'.repeat(60)}\n`);
  
  try {
    // 10m 回测
    const candles10m = await fetchData('10m');
    const signals10m = generateSignals(candles10m, '10m');
    printResults(signals10m, '10m');
    
    // 30m 回测
    const candles30m = await fetchData('30m');
    const signals30m = generateSignals(candles30m, '30m');
    printResults(signals30m, '30m');
    
    // 综合统计
    const allSignals = [...signals10m, ...signals30m];
    if (allSignals.length > 0) {
      const totalWins = allSignals.filter(s => s.win).length;
      const totalWinRate = ((totalWins / allSignals.length) * 100).toFixed(1);
      
      console.log(`\n${'═'.repeat(60)}`);
      console.log(`  📊 ETH 综合统计`);
      console.log(`${'═'.repeat(60)}`);
      console.log(`  总信号: ${allSignals.length} (10m: ${signals10m.length}, 30m: ${signals30m.length})`);
      console.log(`  综合胜率: ${totalWinRate}%`);
      console.log(`${'═'.repeat(60)}`);
    }
    
  } catch (error) {
    console.error('回测失败:', error);
  }
}

main();
