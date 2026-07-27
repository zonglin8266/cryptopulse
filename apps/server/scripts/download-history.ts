/**
 * 下载 6 个月历史 K 线数据脚本
 * 
 * 运行方式: cd apps/server && npx tsx scripts/download-history.ts
 * 
 * 功能:
 * 1. 从 OKX API 下载 6 个月 1m K线
 * 2. 直接写入 SQLite 数据库
 * 3. 支持断点续传 (检查已有数据)
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

// 配置
const SYMBOLS = ['BTCUSDT', 'ETHUSDT'];
const OKX_INST_ID: Record<string, string> = {
  'BTCUSDT': 'BTC-USDT-SWAP',
  'ETHUSDT': 'ETH-USDT-SWAP',
};
const SIX_MONTHS_BARS = 259200;  // 180天 * 24小时 * 60分钟
const BATCH_SIZE = 100;          // OKX API 单次限制
const DELAY_MS = 200;            // 请求间隔，避免限流

// 数据库路径
const DB_PATH = path.join(process.cwd(), 'data', 'klines', 'klines.db');

// 初始化数据库
function initDb(): Database.Database {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  
  db.exec(`
    CREATE TABLE IF NOT EXISTS klines_1m (
      symbol TEXT NOT NULL,
      time INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      PRIMARY KEY (symbol, time)
    )
  `);
  
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_klines_symbol_time 
    ON klines_1m(symbol, time DESC)
  `);
  
  return db;
}

// 获取已有数据范围
function getDataRange(db: Database.Database, symbol: string): { oldest: number | null; newest: number | null; count: number } {
  const row = db.prepare(`
    SELECT MIN(time) as oldest, MAX(time) as newest, COUNT(*) as count
    FROM klines_1m WHERE symbol = ?
  `).get(symbol) as any;
  
  return {
    oldest: row?.oldest || null,
    newest: row?.newest || null,
    count: row?.count || 0,
  };
}

// 从 OKX 获取历史 K 线
async function fetchKlines(instId: string, endTime?: number, limit = 100): Promise<any[]> {
  const url = new URL('https://www.okx.com/api/v5/market/history-candles');
  url.searchParams.set('instId', instId);
  url.searchParams.set('bar', '1m');
  url.searchParams.set('limit', limit.toString());
  if (endTime) {
    url.searchParams.set('after', endTime.toString());
  }
  
  const response = await fetch(url.toString());
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  
  const json = await response.json();
  if (json.code !== '0') {
    throw new Error(`OKX API Error: ${json.msg}`);
  }
  
  return json.data || [];
}

// 下载指定 symbol 的历史数据
async function downloadSymbol(db: Database.Database, symbol: string): Promise<void> {
  const instId = OKX_INST_ID[symbol];
  if (!instId) {
    console.log(`❌ Unknown symbol: ${symbol}`);
    return;
  }
  
  const range = getDataRange(db, symbol);
  const targetBars = SIX_MONTHS_BARS;
  
  console.log(`\n📊 ${symbol} (${instId})`);
  console.log(`   已有: ${range.count.toLocaleString()} 条`);
  console.log(`   目标: ${targetBars.toLocaleString()} 条`);
  
  if (range.count >= targetBars) {
    console.log(`   ✅ 已达到目标，跳过`);
    return;
  }
  
  const missingBars = targetBars - range.count;
  console.log(`   缺少: ${missingBars.toLocaleString()} 条`);
  console.log(`   开始下载...\n`);
  
  // 准备插入语句
  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO klines_1m (symbol, time, open, high, low, close, volume)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  
  // 从最早数据往前加载
  let endTime = range.oldest ? range.oldest * 1000 : Date.now();
  let totalInserted = 0;
  let totalFetched = 0;
  let retries = 0;
  const maxRetries = 5;
  
  while (totalFetched < missingBars && retries < maxRetries) {
    try {
      const candles = await fetchKlines(instId, endTime, BATCH_SIZE);
      
      if (candles.length === 0) {
        console.log(`   已达到历史数据边界`);
        break;
      }
      
      // OKX candle 格式: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
      const insertMany = db.transaction((data: any[]) => {
        for (const c of data) {
          const time = Math.floor(parseInt(c[0]) / 1000);
          insertStmt.run(
            symbol,
            time,
            parseFloat(c[1]),
            parseFloat(c[2]),
            parseFloat(c[3]),
            parseFloat(c[4]),
            parseFloat(c[5])
          );
        }
      });
      
      insertMany(candles);
      
      totalFetched += candles.length;
      totalInserted += candles.length;
      
      // 更新 endTime 为最早的时间
      const oldestInBatch = Math.min(...candles.map((c: any) => parseInt(c[0])));
      endTime = oldestInBatch;
      
      // 进度显示
      const progress = ((totalFetched / missingBars) * 100).toFixed(1);
      process.stdout.write(`\r   进度: ${totalFetched.toLocaleString()}/${missingBars.toLocaleString()} (${progress}%)`);
      
      retries = 0; // 成功后重置重试计数
      
      // 延迟
      await new Promise(resolve => setTimeout(resolve, DELAY_MS));
      
    } catch (error: any) {
      retries++;
      console.log(`\n   ⚠️ 请求失败 (重试 ${retries}/${maxRetries}): ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 1000 * retries)); // 指数退避
    }
  }
  
  console.log(`\n   ✅ 完成: 新增 ${totalInserted.toLocaleString()} 条`);
  
  // 显示最终状态
  const finalRange = getDataRange(db, symbol);
  const days = finalRange.oldest && finalRange.newest 
    ? Math.round((finalRange.newest - finalRange.oldest) / 86400)
    : 0;
  console.log(`   最终: ${finalRange.count.toLocaleString()} 条 (~${days} 天)`);
}

// 主函数
async function main() {
  console.log('═══════════════════════════════════════════');
  console.log('  📥 下载 6 个月历史 K 线数据');
  console.log('═══════════════════════════════════════════');
  console.log(`数据库: ${DB_PATH}`);
  console.log(`目标: ${SIX_MONTHS_BARS.toLocaleString()} 条 (180 天)`);
  
  const db = initDb();
  
  for (const symbol of SYMBOLS) {
    await downloadSymbol(db, symbol);
  }
  
  db.close();
  
  console.log('\n═══════════════════════════════════════════');
  console.log('  ✅ 全部完成');
  console.log('═══════════════════════════════════════════');
}

main().catch(console.error);
