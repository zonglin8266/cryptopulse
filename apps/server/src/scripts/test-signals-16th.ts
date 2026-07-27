/**
 * 测试 1月16日 0:00 UTC 到现在的信号触发情况
 * 关闭行情筛选
 */
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const KLINE_DB_PATH = path.join(__dirname, '../../data/klines/klines.db');
const REGIME_DB_PATH = path.join(__dirname, '../../../regime-service/data/regime_cache.db');

import { strategyEngine } from '../services/StrategyEngine.js';

const START_TIME = new Date('2026-01-16T00:00:00Z').getTime();
const END_TIME = Date.now();

// 筛选设置
const ENABLE_REGIME_FILTER = false;  // 关闭行情筛选
const ENABLE_SESSION_FILTER = true;  // 保留时段筛选

console.log(`\n📊 测试信号触发 (${new Date(START_TIME).toISOString()} ~ ${new Date(END_TIME).toISOString()})`);
console.log(`筛选设置: 行情=${ENABLE_REGIME_FILTER}, 时段=${ENABLE_SESSION_FILTER}\n`);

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
    if (!grouped.has(tenMinPeriod)) {
      grouped.set(tenMinPeriod, []);
    }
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
  const endSec = Math.floor(END_TIME / 1000);
  const m1Candles = stmt.all(symbol, startSec, endSec) as any[];
  
  console.log(`加载 ${m1Candles.length} 根 1m K线`);
  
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

async function testSignals(symbol: string) {
  console.log(`\n=== ${symbol} ===`);
  
  const klines = load10mKlines(symbol);
  console.log(`聚合后 ${klines.length} 根 10m K线`);
  
  if (klines.length < 30) {
    console.log('K线数据不足');
    return;
  }
  
  const strategies = await fetchEnabledStrategies(symbol);
  console.log(`启用的策略数: ${strategies.length}`);
  
  if (strategies.length === 0) {
    console.log('没有启用的策略');
    return;
  }
  
  const signals: any[] = [];
  const startIdx = klines.findIndex(k => k.time * 1000 >= START_TIME);
  const effectiveStartIdx = Math.max(30, startIdx >= 0 ? startIdx : 30);
  console.log(`从第 ${effectiveStartIdx} 根 K线开始检测 (共 ${klines.length - effectiveStartIdx} 根)`);
  
  let skipSessionCount = 0;
  let skipRegimeCount = 0;
  let parseErrorCount = 0;
  let noSignalCount = 0;
  let wrongDirCount = 0;
  
  for (let i = effectiveStartIdx; i < klines.length; i++) {
    const kline = klines[i];
    const timestamp = kline.time * 1000;
    const session = getSession(timestamp);
    const regime = getRegime(symbol, timestamp);
    
    const buffer = klines.slice(Math.max(0, i - 100), i + 1);
    const engineCandles = buffer.map((c: any) => ({
      time: c.time * 1000,
      open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
    }));
    
    if (engineCandles.length < 25) continue;
    
    const ctx = strategyEngine.buildContext(engineCandles);
    const lastIdx = engineCandles.length - 1;
    
    for (const strategy of strategies) {
      // 时段检查
      if (ENABLE_SESSION_FILTER) {
        if (strategy.sessions && !strategy.sessions.includes(session)) {
          skipSessionCount++;
          continue;
        }
      }
      
      // 行情检查 (可关闭)
      if (ENABLE_REGIME_FILTER) {
        const strategyRegimes = strategy.regimes;
        if (strategyRegimes && strategyRegimes.length > 0) {
          if (!strategyRegimes.includes(regime)) {
            skipRegimeCount++;
            continue;
          }
        }
      }
      
      try {
        const signalFn = strategyEngine.parseStrategy(strategy.name, ctx);
        const result = signalFn(lastIdx);
        
        if (result !== 0) {
          const expectedDir = result > 0 ? 'long' : 'short';
          if (strategy.direction === expectedDir) {
            signals.push({
              time: new Date(timestamp).toISOString(),
              strategy: strategy.id,
              name: strategy.name,
              direction: strategy.direction,
              price: kline.close,
              session,
              regime,
              winRate: strategy.historicalWinRate,
            });
          } else {
            wrongDirCount++;
          }
        } else {
          noSignalCount++;
        }
      } catch (e) {
        parseErrorCount++;
      }
    }
  }
  
  console.log(`\n跳过统计:`);
  console.log(`  时段不匹配: ${skipSessionCount}`);
  console.log(`  行情不匹配: ${skipRegimeCount}`);
  console.log(`  解析错误: ${parseErrorCount}`);
  console.log(`  无信号: ${noSignalCount}`);
  console.log(`  方向不匹配: ${wrongDirCount}`);
  
  console.log(`\n触发信号数: ${signals.length}`);
  
  if (signals.length > 0) {
    console.log('\n详细信号:');
    signals.forEach((s, i) => {
      console.log(`  ${i + 1}. [${s.time}] ${s.direction === 'long' ? '🟢 CALL' : '🔴 PUT'} | ${s.name} | $${s.price.toFixed(2)} | ${s.session}/${s.regime} | WR=${s.winRate}%`);
    });
    
    // 统计
    const byDirection = { long: 0, short: 0 };
    const bySession: Record<string, number> = {};
    const byRegime: Record<string, number> = {};
    
    signals.forEach(s => {
      byDirection[s.direction as 'long' | 'short']++;
      bySession[s.session] = (bySession[s.session] || 0) + 1;
      byRegime[s.regime] = (byRegime[s.regime] || 0) + 1;
    });
    
    console.log('\n统计:');
    console.log(`  方向: CALL=${byDirection.long}, PUT=${byDirection.short}`);
    console.log(`  时段: ${JSON.stringify(bySession)}`);
    console.log(`  行情: ${JSON.stringify(byRegime)}`);
  }
}

async function main() {
  await testSignals('BTCUSDT');
  await testSignals('ETHUSDT');
  
  klineDb.close();
  regimeDb.close();
  
  console.log('\n✅ 测试完成');
}

main().catch(console.error);
