/**
 * BTC + ETH 策略回测脚本
 * 模拟真实市场每分钟触发，从 1m K线聚合 10m K线
 * 测试 2026-01-16 00:00 到现在
 */

import Database from 'better-sqlite3';
import { strategyEngine, type Candle as EngineCandle } from '../services/StrategyEngine.js';
import { strategyPersistence } from '../services/StrategyPersistence.js';

// 数据库路径
const KLINE_DB_PATH = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/server/data/klines/klines.db';
const REGIME_DB_PATH = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/regime-service/data/regime_cache.db';

// 时间范围 (北京时间 1月16日 0点到现在)
// 注意: K线数据库使用秒级时间戳
const END_TIME = Math.floor(Date.now() / 1000);
const START_TIME = Math.floor(new Date('2026-01-16T00:00:00+08:00').getTime() / 1000);

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Signal {
  time: Date;
  symbol: string;
  strategyId: string;
  strategyName: string;
  direction: string;
  price: number;
  session: string;
  regime: string;
}

// 获取时段
function getSession(timestamp: number): 'asia' | 'europe' | 'us' | 'late' {
  const hour = new Date(timestamp).getUTCHours();
  if (hour >= 0 && hour < 8) return 'asia';
  if (hour >= 8 && hour < 14) return 'europe';
  if (hour >= 14 && hour < 21) return 'us';
  return 'late';
}

// 获取 regime
function getRegimeAtTime(db: Database.Database, symbol: string, timestamp: number): string {
  try {
    const stmt = db.prepare(`
      SELECT regime FROM regime_cache 
      WHERE symbol = ? AND timestamp <= ? 
      ORDER BY timestamp DESC 
      LIMIT 1
    `);
    const row = stmt.get(symbol, timestamp) as any;
    return row?.regime || 'SIDEWAYS';
  } catch {
    return 'SIDEWAYS';
  }
}

// 从 1m K线聚合成 10m K线
function aggregate1mTo10m(m1Candles: Candle[]): Candle[] {
  const grouped = new Map<number, Candle[]>();
  
  for (const candle of m1Candles) {
    // 对齐到 10 分钟边界
    const tenMinPeriod = Math.floor(candle.time / (10 * 60 * 1000)) * (10 * 60 * 1000);
    if (!grouped.has(tenMinPeriod)) {
      grouped.set(tenMinPeriod, []);
    }
    grouped.get(tenMinPeriod)!.push(candle);
  }
  
  const result: Candle[] = [];
  for (const [time, candles] of grouped.entries()) {
    if (candles.length === 0) continue;
    // 只用已完结的 10m K线 (10根 1m)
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

// 模拟触发检测
function runBacktest(
  symbol: string,
  m1Candles: Candle[],
  strategies: any[],
  regimeDb: Database.Database
): Signal[] {
  const signals: Signal[] = [];
  const okxSymbol = symbol === 'BTCUSDT' ? 'BTC-USDT-SWAP' : 'ETH-USDT-SWAP';
  
  // 从 1m 聚合 10m
  const m10Candles = aggregate1mTo10m(m1Candles);
  
  if (m10Candles.length < 30) {
    console.log(`  ${symbol}: 10m K线不足 (${m10Candles.length} < 30)`);
    return signals;
  }
  
  console.log(`  ${symbol}: 1m K线 ${m1Candles.length} 根 -> 10m K线 ${m10Candles.length} 根`);
  console.log(`  策略数量: ${strategies.length}`);
  
  // 统计策略 regime 分布
  const regimeStats = new Map<string, number>();
  for (const s of strategies) {
    const regimes = (s.regimes as string[]) || [];
    for (const r of regimes) {
      regimeStats.set(r, (regimeStats.get(r) || 0) + 1);
    }
  }
  console.log(`  策略 regime 分布: ${Array.from(regimeStats.entries()).map(([k, v]) => `${k}:${v}`).join(', ')}`);
  
  // 测试解析所有策略并统计可解析率
  if (strategies.length > 0 && m10Candles.length > 30) {
    const testCandles = m10Candles.slice(-50);
    const testEngineCandles: EngineCandle[] = testCandles.map(c => ({
      time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
    }));
    const testCtx = strategyEngine.buildContext(testEngineCandles);
    
    let parseSuccess = 0;
    let parseFail = 0;
    const failedStrategies: string[] = [];
    
    for (const strategy of strategies) {
      try {
        strategyEngine.parseStrategy(strategy.name, testCtx);
        parseSuccess++;
      } catch (e: any) {
        parseFail++;
        failedStrategies.push(`"${strategy.name}": ${e.message}`);
      }
    }
    console.log(`  策略解析: 成功 ${parseSuccess}, 失败 ${parseFail}`);
    if (failedStrategies.length > 0) {
      console.log(`  解析失败的策略:`);
      for (const f of failedStrategies.slice(0, 5)) {
        console.log(`    - ${f}`);
      }
    }
  }
  
  // 去重逻辑:
  // 1. 同一策略: 同一根 10m K线内只触发一次
  // 2. 不同策略: 5 分钟冷却时间
  const triggeredSet = new Set<string>();  // 同一策略+同一K线去重
  let lastSignalTime = 0;  // 上次信号时间 (用于 5 分钟冷却)
  const SIGNAL_COOLDOWN = 5 * 60 * 1000;  // 5 分钟冷却
  
  let skippedBySession = 0;
  let skippedByRegime = 0;
  let skippedByParseFail = 0;
  let skippedByNoSignal = 0;
  let skippedByDedup = 0;
  let skippedByCooldown = 0;
  
  // 遍历每根 1m K线，模拟实时触发
  for (let i = 0; i < m1Candles.length; i++) {
    const m1Candle = m1Candles[i];
    const timestamp = m1Candle.time;
    const realtimePrice = m1Candle.close;
    
    // 当前时间对应的 10m K线索引
    const currentTenMin = Math.floor(timestamp / (10 * 60 * 1000)) * (10 * 60 * 1000);
    const m10Index = m10Candles.findIndex(c => c.time === currentTenMin);
    
    // 需要至少 30 根历史 10m K线
    if (m10Index < 30) continue;
    
    const session = getSession(timestamp);
    // regime 数据库使用秒级时间戳
    const regime = getRegimeAtTime(regimeDb, okxSymbol, Math.floor(timestamp / 1000));
    
    // 构建 StrategyEngine context
    const historyCandles = m10Candles.slice(Math.max(0, m10Index - 100), m10Index + 1);
    const engineCandles: EngineCandle[] = historyCandles.map(c => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }));
    
    // 更新最后一根 K线的实时价格
    if (engineCandles.length > 0) {
      const lastCandle = engineCandles[engineCandles.length - 1];
      lastCandle.close = realtimePrice;
      lastCandle.high = Math.max(lastCandle.high, realtimePrice);
      lastCandle.low = Math.min(lastCandle.low, realtimePrice);
    }
    
    const engineCtx = strategyEngine.buildContext(engineCandles);
    const lastIdx = engineCandles.length - 1;
    
    // 检测每个策略
    for (const strategy of strategies) {
      // 检查时段
      if (!strategy.sessions.includes(session)) {
        skippedBySession++;
        continue;
      }
      
      // 检查 regime
      const strategyRegimes = strategy.regimes as string[];
      if (strategyRegimes && strategyRegimes.length > 0) {
        if (!strategyRegimes.includes(regime)) {
          skippedByRegime++;
          continue;
        }
      }
      
      // 去重 1: 同一根 10m K线 + 同一策略不重复触发
      const dedupKey = `${currentTenMin}-${strategy.id}`;
      if (triggeredSet.has(dedupKey)) {
        skippedByDedup++;
        continue;
      }
      
      // 去重 2: 5 分钟全局冷却 (不同策略之间)
      if (lastSignalTime > 0 && timestamp - lastSignalTime < SIGNAL_COOLDOWN) {
        skippedByCooldown++;
        continue;
      }
      
      // 解析并执行策略
      try {
        const signalFn = strategyEngine.parseStrategy(strategy.name, engineCtx);
        const signalResult = signalFn(lastIdx);
        
        if (signalResult !== 0) {
          const expectedDirection = signalResult > 0 ? 'long' : 'short';
          if (strategy.direction === expectedDirection) {
            triggeredSet.add(dedupKey);
            lastSignalTime = timestamp;  // 更新上次信号时间
            signals.push({
              time: new Date(timestamp),
              symbol,
              strategyId: strategy.id,
              strategyName: strategy.name,
              direction: strategy.direction,
              price: realtimePrice,
              session,
              regime,
            });
          }
        } else {
          skippedByNoSignal++;
        }
      } catch (e) {
        skippedByParseFail++;
      }
    }
  }
  
  console.log(`  跳过统计: session=${skippedBySession}, regime=${skippedByRegime}, dedup=${skippedByDedup}, cooldown=${skippedByCooldown}, noSignal=${skippedByNoSignal}, parseFail=${skippedByParseFail}`);
  
  // 统计每个 regime 下的实际检测次数
  const regimeCheckCount = new Map<string, number>();
  const regimeSignalCount = new Map<string, number>();
  for (const sig of signals) {
    regimeSignalCount.set(sig.regime, (regimeSignalCount.get(sig.regime) || 0) + 1);
  }
  console.log(`  信号 regime 分布: ${Array.from(regimeSignalCount.entries()).map(([k, v]) => `${k}:${v}`).join(', ') || '无'}`);
  
  return signals;
}

async function main() {
  console.log('='.repeat(70));
  console.log('BTC + ETH 策略回测: 2026-01-16 00:00 - 现在');
  console.log('='.repeat(70));
  console.log(`时间范围: ${new Date(START_TIME * 1000).toISOString()} - ${new Date(END_TIME * 1000).toISOString()}`);
  
  // 加载策略
  const btcStrategies = strategyPersistence.loadStrategies('BTCUSDT').filter(s => s.enabled);
  const ethStrategies = strategyPersistence.loadStrategies('ETHUSDT').filter(s => s.enabled);
  
  console.log(`\n加载策略: BTC ${btcStrategies.length} 个, ETH ${ethStrategies.length} 个`);
  
  // 打开数据库
  const klineDb = new Database(KLINE_DB_PATH, { readonly: true });
  let regimeDb: Database.Database;
  try {
    regimeDb = new Database(REGIME_DB_PATH, { readonly: true });
  } catch {
    console.log('警告: regime 数据库不可用，使用默认 SIDEWAYS');
    regimeDb = null as any;
  }
  
  // 获取 1m K线数据
  const stmt = klineDb.prepare(`
    SELECT symbol, time, open, high, low, close, volume 
    FROM klines_1m 
    WHERE symbol = ? AND time >= ? AND time <= ?
    ORDER BY time ASC
  `);
  
  const allSignals: Signal[] = [];
  
  // BTC 回测
  console.log('\n--- BTC 回测 ---');
  const btcKlines = stmt.all('BTCUSDT', START_TIME, END_TIME) as any[];
  const btcCandles: Candle[] = btcKlines.map(k => ({
    time: k.time * 1000,  // 转换为毫秒
    open: k.open,
    high: k.high,
    low: k.low,
    close: k.close,
    volume: k.volume,
  }));
  
  if (btcStrategies.length > 0 && btcCandles.length > 0) {
    const btcSignals = runBacktest('BTCUSDT', btcCandles, btcStrategies, regimeDb);
    allSignals.push(...btcSignals);
    console.log(`  触发信号: ${btcSignals.length} 个`);
  } else {
    console.log('  无可用策略或数据');
  }
  
  // ETH 回测
  console.log('\n--- ETH 回测 ---');
  const ethKlines = stmt.all('ETHUSDT', START_TIME, END_TIME) as any[];
  const ethCandles: Candle[] = ethKlines.map(k => ({
    time: k.time * 1000,  // 转换为毫秒
    open: k.open,
    high: k.high,
    low: k.low,
    close: k.close,
    volume: k.volume,
  }));
  
  if (ethStrategies.length > 0 && ethCandles.length > 0) {
    const ethSignals = runBacktest('ETHUSDT', ethCandles, ethStrategies, regimeDb);
    allSignals.push(...ethSignals);
    console.log(`  触发信号: ${ethSignals.length} 个`);
  } else {
    console.log('  无可用策略或数据');
  }
  
  // 输出结果
  console.log('\n' + '='.repeat(70));
  console.log(`触发信号总数: ${allSignals.length}`);
  console.log('='.repeat(70));
  
  if (allSignals.length > 0) {
    // 按时间排序
    allSignals.sort((a, b) => a.time.getTime() - b.time.getTime());
    
    // 按币种统计
    const btcCount = allSignals.filter(s => s.symbol === 'BTCUSDT').length;
    const ethCount = allSignals.filter(s => s.symbol === 'ETHUSDT').length;
    console.log(`\n按币种统计: BTC ${btcCount} 次, ETH ${ethCount} 次`);
    
    // 按方向统计
    const longCount = allSignals.filter(s => s.direction === 'long').length;
    const shortCount = allSignals.filter(s => s.direction === 'short').length;
    console.log(`按方向统计: 做多 ${longCount} 次, 做空 ${shortCount} 次`);
    
    // 按 regime 统计
    const byRegime = new Map<string, number>();
    for (const sig of allSignals) {
      byRegime.set(sig.regime, (byRegime.get(sig.regime) || 0) + 1);
    }
    console.log('\n按行情统计:');
    for (const [regime, count] of byRegime.entries()) {
      console.log(`  ${regime}: ${count} 次`);
    }
    
    // 按策略统计
    const byStrategy = new Map<string, number>();
    for (const sig of allSignals) {
      const key = `[${sig.symbol}] ${sig.strategyName}`;
      byStrategy.set(key, (byStrategy.get(key) || 0) + 1);
    }
    console.log('\n按策略统计:');
    const sortedStrategies = Array.from(byStrategy.entries()).sort((a, b) => b[1] - a[1]);
    for (const [name, count] of sortedStrategies) {
      console.log(`  ${name}: ${count} 次`);
    }
    
    // 显示详细信号
    console.log('\n详细信号列表:');
    console.log('-'.repeat(120));
    for (const sig of allSignals) {
      const timeStr = sig.time.toISOString().replace('T', ' ').substring(0, 19);
      const dirEmoji = sig.direction === 'long' ? '🟢' : '🔴';
      const symbolEmoji = sig.symbol === 'BTCUSDT' ? '₿' : 'Ξ';
      console.log(
        `${timeStr} | ${symbolEmoji} ${sig.symbol.padEnd(8)} | ${dirEmoji} ${sig.direction.toUpperCase().padEnd(5)} | ` +
        `$${sig.price.toFixed(2).padStart(10)} | ${sig.session.padEnd(6)} | ${sig.regime.padEnd(8)} | ` +
        `${sig.strategyName}`
      );
    }
  }
  
  klineDb.close();
  if (regimeDb) regimeDb.close();
  
  console.log('\n回测完成');
}

main().catch(console.error);
