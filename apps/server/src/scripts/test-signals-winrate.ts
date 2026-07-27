/**
 * 计算 1月16日信号的实际胜率
 */
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const KLINE_DB_PATH = path.join(__dirname, '../../data/klines/klines.db');
const REGIME_DB_PATH = path.join(__dirname, '../../../regime-service/data/regime_cache.db');

import { strategyEngine } from '../services/StrategyEngine.js';

const START_TIME = new Date('2026-01-16T00:00:00Z').getTime();
const END_TIME = Date.now() - 10 * 60 * 1000; // 排除最近10分钟（无法验证）

console.log(`\n📊 计算信号胜率 (${new Date(START_TIME).toISOString()} ~ ${new Date(END_TIME).toISOString()})\n`);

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

async function testSignalsWithResult(symbol: string) {
  console.log(`\n=== ${symbol} ===`);
  
  const klines = load10mKlines(symbol);
  console.log(`聚合后 ${klines.length} 根 10m K线`);
  
  const strategies = await fetchEnabledStrategies(symbol);
  console.log(`启用的策略数: ${strategies.length}`);
  
  // 创建时间索引方便查找下一根K线
  const klineMap = new Map<number, any>();
  klines.forEach(k => klineMap.set(k.time, k));
  
  const results: any[] = [];
  const startIdx = klines.findIndex(k => k.time * 1000 >= START_TIME);
  const effectiveStartIdx = Math.max(30, startIdx >= 0 ? startIdx : 30);
  
  // 只检测到 END_TIME（排除最近10分钟）
  for (let i = effectiveStartIdx; i < klines.length; i++) {
    const kline = klines[i];
    const timestamp = kline.time * 1000;
    
    if (timestamp > END_TIME) break; // 超过结束时间
    
    const session = getSession(timestamp);
    const nextKline = klines[i + 1]; // 下一根 10m K线
    
    if (!nextKline) continue; // 无法验证
    
    const buffer = klines.slice(Math.max(0, i - 100), i + 1);
    const engineCandles = buffer.map((c: any) => ({
      time: c.time * 1000,
      open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
    }));
    
    if (engineCandles.length < 25) continue;
    
    const ctx = strategyEngine.buildContext(engineCandles);
    const lastIdx = engineCandles.length - 1;
    
    for (const strategy of strategies) {
      // 只检查时段（关闭行情筛选）
      if (strategy.sessions && !strategy.sessions.includes(session)) continue;
      
      try {
        const signalFn = strategyEngine.parseStrategy(strategy.name, ctx);
        const result = signalFn(lastIdx);
        
        if (result !== 0) {
          const expectedDir = result > 0 ? 'long' : 'short';
          if (strategy.direction === expectedDir) {
            // 计算胜负：10分钟后价格变化
            const entryPrice = kline.close;
            const exitPrice = nextKline.close;
            const priceDiff = exitPrice - entryPrice;
            const isWin = strategy.direction === 'long' ? priceDiff > 0 : priceDiff < 0;
            
            results.push({
              time: new Date(timestamp).toISOString(),
              strategy: strategy.id,
              name: strategy.name,
              direction: strategy.direction,
              entryPrice,
              exitPrice,
              priceDiff,
              isWin,
              session,
              winRate: strategy.historicalWinRate,
            });
          }
        }
      } catch (e) {
        // 忽略
      }
    }
  }
  
  // 统计胜率
  const wins = results.filter(r => r.isWin).length;
  const total = results.length;
  const winRate = total > 0 ? (wins / total * 100).toFixed(1) : '0';
  
  console.log(`\n总信号: ${total} | 胜: ${wins} | 负: ${total - wins} | 胜率: ${winRate}%`);
  
  // 按策略统计
  const byStrategy: Record<string, { wins: number; total: number; name: string; histWR: number }> = {};
  results.forEach(r => {
    if (!byStrategy[r.strategy]) {
      byStrategy[r.strategy] = { wins: 0, total: 0, name: r.name, histWR: r.winRate };
    }
    byStrategy[r.strategy].total++;
    if (r.isWin) byStrategy[r.strategy].wins++;
  });
  
  console.log('\n按策略统计:');
  Object.entries(byStrategy)
    .sort((a, b) => b[1].total - a[1].total)
    .forEach(([id, stats]) => {
      const wr = (stats.wins / stats.total * 100).toFixed(0);
      console.log(`  ${stats.name}: ${stats.wins}/${stats.total} (${wr}%) [历史=${stats.histWR}%]`);
    });
  
  // 按方向统计
  const longResults = results.filter(r => r.direction === 'long');
  const shortResults = results.filter(r => r.direction === 'short');
  const longWins = longResults.filter(r => r.isWin).length;
  const shortWins = shortResults.filter(r => r.isWin).length;
  
  console.log('\n按方向:');
  console.log(`  CALL: ${longWins}/${longResults.length} (${longResults.length > 0 ? (longWins/longResults.length*100).toFixed(0) : 0}%)`);
  console.log(`  PUT:  ${shortWins}/${shortResults.length} (${shortResults.length > 0 ? (shortWins/shortResults.length*100).toFixed(0) : 0}%)`);
  
  // 显示最近10个信号详情
  console.log('\n最近信号详情:');
  results.slice(-10).forEach((r, i) => {
    const arrow = r.direction === 'long' ? '🟢' : '🔴';
    const result = r.isWin ? '✅' : '❌';
    const diff = r.priceDiff > 0 ? `+${r.priceDiff.toFixed(2)}` : r.priceDiff.toFixed(2);
    console.log(`  ${arrow} ${r.time.slice(11, 16)} | ${r.name.slice(0, 20).padEnd(20)} | $${r.entryPrice.toFixed(2)} → ${diff} | ${result}`);
  });
  
  return { total, wins, winRate: parseFloat(winRate) };
}

async function main() {
  const btc = await testSignalsWithResult('BTCUSDT');
  const eth = await testSignalsWithResult('ETHUSDT');
  
  klineDb.close();
  regimeDb.close();
  
  console.log('\n========== 汇总 ==========');
  const totalSignals = btc.total + eth.total;
  const totalWins = btc.wins + eth.wins;
  const overallWR = totalSignals > 0 ? (totalWins / totalSignals * 100).toFixed(1) : '0';
  console.log(`总计: ${totalWins}/${totalSignals} (${overallWR}%)`);
  console.log(`BTC: ${btc.wins}/${btc.total} (${btc.winRate}%)`);
  console.log(`ETH: ${eth.wins}/${eth.total} (${eth.winRate}%)`);
  
  console.log('\n✅ 测试完成');
}

main().catch(console.error);
