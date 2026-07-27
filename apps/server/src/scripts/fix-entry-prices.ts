/**
 * 修复信号开仓价格 - 使用开仓时间对应的 K 线收盘价
 */

import { createClient } from 'redis';
import fs from 'fs';
import path from 'path';

const KLINE_DIR = '/Users/hezonglin/SynologyDrive/new guess/cryptopulse/apps/server/data/klines';

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface TrackedSignal {
  id: string;
  timestamp: number;
  entryPrice: number;
  symbol: string;
  [key: string]: any;
}

// 加载 K 线缓存
function loadKlines(symbol: string, timeframe: string): Candle[] {
  const filePath = path.join(KLINE_DIR, `${symbol}_${timeframe}.json`);
  if (!fs.existsSync(filePath)) {
    console.log(`K线文件不存在: ${filePath}`);
    return [];
  }
  const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  // 文件是数组格式
  return Array.isArray(data) ? data : (data.klines || []);
}

// 二分查找指定时间的价格
function findPriceAtTime(klines: Candle[], timestampMs: number): number | null {
  const targetTime = Math.floor(timestampMs / 1000 / 60) * 60; // 对齐到分钟 (秒级)
  
  let left = 0;
  let right = klines.length - 1;
  
  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    if (klines[mid].time === targetTime) {
      return klines[mid].close;
    } else if (klines[mid].time < targetTime) {
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }
  
  // 找最近的
  if (right >= 0 && right < klines.length) {
    return klines[right].close;
  }
  
  return null;
}

async function main() {
  const client = createClient({ url: 'redis://localhost:6379' });
  await client.connect();
  console.log('Connected to Redis');

  // 加载 1m K 线
  const klines = loadKlines('BTCUSDT', '1m');
  console.log(`Loaded ${klines.length} 1m klines`);
  
  if (klines.length === 0) {
    console.log('No klines found, exiting');
    await client.quit();
    return;
  }

  // 处理 10m 和 30m 信号
  for (const tf of ['10m', '30m']) {
    const key = `CP:performance:signals:${tf}`;
    const signals = await client.lRange(key, 0, -1);
    
    if (signals.length === 0) {
      console.log(`No signals in ${tf}`);
      continue;
    }
    
    console.log(`\nProcessing ${signals.length} signals in ${tf}:`);
    
    const updated: string[] = [];
    let fixedCount = 0;
    
    for (const sigStr of signals) {
      const sig: TrackedSignal = JSON.parse(sigStr);
      const correctPrice = findPriceAtTime(klines, sig.timestamp);
      
      if (correctPrice && Math.abs(correctPrice - sig.entryPrice) > 1) {
        console.log(`  ${sig.id}: ${sig.entryPrice.toFixed(1)} -> ${correctPrice.toFixed(1)} (${new Date(sig.timestamp).toLocaleTimeString()})`);
        sig.entryPrice = correctPrice;
        fixedCount++;
      }
      updated.push(JSON.stringify(sig));
    }
    
    // 写回 Redis
    await client.del(key);
    if (updated.length > 0) {
      await client.rPush(key, updated);
    }
    
    console.log(`Fixed ${fixedCount}/${signals.length} signals in ${tf}`);
  }

  await client.quit();
  console.log('\nDone!');
}

main().catch(console.error);
