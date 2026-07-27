/**
 * 单策略调试脚本
 * 检查为什么 BULLISH 策略没有触发
 */

import Database from 'better-sqlite3';
import { strategyEngine, type Candle as EngineCandle } from '../services/StrategyEngine.js';

const KLINE_DB_PATH = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/server/data/klines/klines.db';
const REGIME_DB_PATH = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/regime-service/data/regime_cache.db';

// 测试策略
const TEST_STRATEGY = '下插针(2) + 价格在EMA下';

async function main() {
  console.log('='.repeat(60));
  console.log(`调试策略: "${TEST_STRATEGY}"`);
  console.log('='.repeat(60));
  
  const klineDb = new Database(KLINE_DB_PATH, { readonly: true });
  const regimeDb = new Database(REGIME_DB_PATH, { readonly: true });
  
  // 获取最近 500 根 1m K线
  const endTime = Math.floor(Date.now() / 1000);
  const startTime = endTime - 3 * 24 * 3600;
  
  const klines = klineDb.prepare(`
    SELECT time, open, high, low, close, volume 
    FROM klines_1m 
    WHERE symbol = 'BTCUSDT' AND time >= ? AND time <= ?
    ORDER BY time ASC
  `).all(startTime, endTime) as any[];
  
  console.log(`\n获取 1m K线: ${klines.length} 根`);
  
  // 聚合成 10m K线
  const m10Map = new Map<number, any[]>();
  for (const k of klines) {
    const period = Math.floor(k.time / 600) * 600;
    if (!m10Map.has(period)) m10Map.set(period, []);
    m10Map.get(period)!.push(k);
  }
  
  const m10Candles: EngineCandle[] = [];
  for (const [time, candles] of m10Map.entries()) {
    if (candles.length < 10) continue;
    m10Candles.push({
      time: time * 1000,
      open: candles[0].open,
      high: Math.max(...candles.map(c => c.high)),
      low: Math.min(...candles.map(c => c.low)),
      close: candles[candles.length - 1].close,
      volume: candles.reduce((sum, c) => sum + c.volume, 0),
    });
  }
  m10Candles.sort((a, b) => a.time - b.time);
  
  console.log(`聚合 10m K线: ${m10Candles.length} 根`);
  
  // 获取 regime 数据
  const regimes = regimeDb.prepare(`
    SELECT timestamp, regime FROM regime_cache 
    WHERE symbol = 'BTC-USDT-SWAP' AND timestamp >= ? AND timestamp <= ?
    ORDER BY timestamp ASC
  `).all(startTime * 1000, endTime * 1000) as any[];
  
  console.log(`获取 regime 记录: ${regimes.length} 条`);
  
  // 统计 BULLISH 时段
  const bullishPeriods = regimes.filter(r => r.regime === 'BULLISH');
  console.log(`BULLISH 时段: ${bullishPeriods.length} 条 (${(bullishPeriods.length * 100 / regimes.length).toFixed(1)}%)`);
  
  // 在 BULLISH 时段测试策略
  console.log('\n--- 在 BULLISH 时段测试策略 ---');
  
  let triggered = 0;
  let notTriggered = 0;
  let samples: string[] = [];
  
  for (let i = 50; i < m10Candles.length; i++) {
    const candle = m10Candles[i];
    const candleTime = candle.time;
    
    // 查找对应的 regime
    const regime = regimes.find(r => r.timestamp <= candleTime && r.timestamp > candleTime - 600000);
    if (!regime || regime.regime !== 'BULLISH') continue;
    
    // 构建 context
    const history = m10Candles.slice(i - 50, i + 1);
    const ctx = strategyEngine.buildContext(history);
    
    try {
      const signalFn = strategyEngine.parseStrategy(TEST_STRATEGY, ctx);
      const result = signalFn(history.length - 1);
      
      if (result !== 0) {
        triggered++;
        if (samples.length < 5) {
          samples.push(`${new Date(candleTime).toISOString()} -> 信号=${result}`);
        }
      } else {
        notTriggered++;
        
        // 检查为什么没触发 - 打印前几个不触发的情况
        if (notTriggered <= 3) {
          // 手动检查条件
          const lastCandle = history[history.length - 1];
          const body = Math.abs(lastCandle.close - lastCandle.open);
          const lowerWick = Math.min(lastCandle.close, lastCandle.open) - lastCandle.low;
          const pinRatio = body > 0 ? lowerWick / body : 0;
          
          // EMA20
          const closes = history.map(c => c.close);
          const ema20 = closes.slice(-20).reduce((a, b) => a + b, 0) / 20;
          const belowEma = lastCandle.close < ema20;
          
          console.log(`\n  样本 ${notTriggered}: ${new Date(candleTime).toISOString()}`);
          console.log(`    价格: ${lastCandle.close.toFixed(2)}, EMA20: ${ema20.toFixed(2)}, 价格<EMA: ${belowEma}`);
          console.log(`    实体: ${body.toFixed(2)}, 下影线: ${lowerWick.toFixed(2)}, 插针比: ${pinRatio.toFixed(2)} (需要>=2)`);
        }
      }
    } catch (e) {
      // 解析失败
    }
  }
  
  console.log(`\n结果: 触发 ${triggered} 次, 未触发 ${notTriggered} 次`);
  if (samples.length > 0) {
    console.log('\n触发样本:');
    for (const s of samples) {
      console.log(`  ${s}`);
    }
  }
  
  klineDb.close();
  regimeDb.close();
}

main().catch(console.error);
