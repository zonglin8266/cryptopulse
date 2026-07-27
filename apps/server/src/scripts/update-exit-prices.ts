/**
 * 更新历史交易的平仓价格 (使用本地 K线缓存)
 * 
 * 用法: npx tsx src/scripts/update-exit-prices.ts
 */

import * as lancedb from '@lancedb/lancedb';
import fs from 'fs/promises';
import path from 'path';
import dayjs from 'dayjs';

const DB_PATH = './data/trades';
const TABLE_NAME = 'trade_decisions';
const KLINE_DIR = './data/klines';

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

async function main() {
  console.log('🔄 更新历史交易的平仓价格...\n');

  // 连接 LanceDB
  const db = await lancedb.connect(DB_PATH);
  const table = await db.openTable(TABLE_NAME);

  // 获取所有已完成但缺少平仓价的交易
  const allRecords = await table.query().limit(5000).toArray() as VectorRecord[];
  const tradesNeedingUpdate = allRecords
    .filter(r => 
      r.id !== 'init' && 
      (r.result === 'WIN' || r.result === 'LOSS') &&
      (!r.exitPrice || r.exitPrice === 0 || r.exitPrice === r.entryPrice)
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  console.log(`📊 找到 ${tradesNeedingUpdate.length} 笔需要更新平仓价的交易\n`);

  if (tradesNeedingUpdate.length === 0) {
    console.log('✅ 所有交易都已有平仓价');
    return;
  }

  // 加载本地 K线缓存
  const klineCache: Map<string, Array<{time: number, close: number}>> = new Map();
  
  async function loadKlines(symbol: string): Promise<Array<{time: number, close: number}>> {
    if (klineCache.has(symbol)) {
      return klineCache.get(symbol)!;
    }
    
    const filePath = path.join(KLINE_DIR, `${symbol}_1m.json`);
    try {
      const data = await fs.readFile(filePath, 'utf-8');
      const klines = JSON.parse(data) as Array<{time: number, close: number}>;
      klineCache.set(symbol, klines);
      console.log(`📁 加载 ${symbol} K线: ${klines.length} 根`);
      return klines;
    } catch (e) {
      console.log(`⚠️ 无法加载 ${symbol} K线文件`);
      return [];
    }
  }
  
  // 二分查找指定时间的价格
  function findPriceAtTime(klines: Array<{time: number, close: number}>, targetTimeSec: number): number | null {
    if (klines.length === 0) return null;
    
    let left = 0, right = klines.length - 1;
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      if (klines[mid].time === targetTimeSec) {
        return klines[mid].close;
      } else if (klines[mid].time < targetTimeSec) {
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }
    
    // 找最接近的
    if (right >= 0 && right < klines.length) {
      if (Math.abs(klines[right].time - targetTimeSec) <= 120) {
        return klines[right].close;
      }
    }
    if (left >= 0 && left < klines.length) {
      if (Math.abs(klines[left].time - targetTimeSec) <= 120) {
        return klines[left].close;
      }
    }
    return null;
  }

  let updated = 0;
  let failed = 0;

  for (const trade of tradesNeedingUpdate) {
    const time = dayjs(trade.timestamp).format('MM/DD HH:mm');
    const symbol = trade.symbol.replace('USDT', '');
    const durationMs = trade.duration === '10m' ? 10 * 60 * 1000 : 30 * 60 * 1000;
    const expireTime = trade.timestamp + durationMs;
    const expireTimeSec = Math.floor(expireTime / 1000 / 60) * 60; // 对齐到分钟

    try {
      // 从本地缓存获取 K线
      const klines = await loadKlines(trade.symbol);
      const exitPrice = findPriceAtTime(klines, expireTimeSec);

      if (exitPrice) {
        const priceChange = ((exitPrice - trade.entryPrice) / trade.entryPrice * 100).toFixed(3);
        
        // 验证结果是否一致
        const expectedWin = trade.direction === 'CALL' 
          ? exitPrice > trade.entryPrice 
          : exitPrice < trade.entryPrice;
        const actualResult = expectedWin ? 'WIN' : 'LOSS';
        const resultMatch = actualResult === trade.result;
        
        console.log(
          `${resultMatch ? '✅' : '⚠️'} ${time} | ${symbol} ${trade.direction} | ` +
          `$${trade.entryPrice.toFixed(2)} → $${exitPrice.toFixed(2)} (${priceChange}%) | ` +
          `${trade.result}${!resultMatch ? ` (应为${actualResult})` : ''}`
        );

        // 更新记录
        await table.update({
          where: `id = '${trade.id}'`,
          values: { exitPrice }
        });
        
        updated++;
      } else {
        console.log(`❌ ${time} | ${symbol} | 本地缓存无该时间点数据`);
        failed++;
      }
    } catch (e: any) {
      console.log(`❌ ${time} | ${symbol} | 错误: ${e.message}`);
      failed++;
    }
  }

  console.log(`\n📊 更新完成: ${updated} 成功, ${failed} 失败`);
}

main().catch(console.error);
