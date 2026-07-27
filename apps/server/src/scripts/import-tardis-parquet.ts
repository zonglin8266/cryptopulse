/**
 * 从 Tardis Flow Parquet 文件导入 K线和 CVD 数据
 * 
 * 用法:
 *   npx tsx src/scripts/import-tardis-parquet.ts /path/to/parquet
 * 
 * 数据来源: Tardis 1m Flow 聚合数据
 * - ts_us: 时间戳 (微秒)
 * - trade_last_price: 收盘价 (用作 OHLC)
 * - trade_volume: 成交量
 * - taker_buy_volume: 买方主动成交量
 * - taker_sell_volume: 卖方主动成交量
 * 
 * 注意: Flow 数据没有真实 OHLC，使用 trade_last_price 作为所有价格字段
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

// 配置
const DATA_DIR = path.join(process.cwd(), 'data', 'klines');
const DB_PATH = path.join(DATA_DIR, 'klines.db');
const SYMBOL = 'BTC-USDT-SWAP';  // OKX 格式的交易对
const BATCH_SIZE = 10000;

interface ParquetRow {
  ts_us: string;           // bigint as string
  trade_last_price: number;
  trade_volume: number;
  taker_buy_volume: number;
  taker_sell_volume: number;
}

async function main() {
  const parquetPath = process.argv[2];
  
  if (!parquetPath) {
    console.error('用法: npx tsx src/scripts/import-tardis-parquet.ts <parquet文件路径>');
    process.exit(1);
  }
  
  if (!fs.existsSync(parquetPath)) {
    console.error(`文件不存在: ${parquetPath}`);
    process.exit(1);
  }
  
  console.log('┌─────────────────────────────────────────────────────────────');
  console.log('│ 📥 Tardis Parquet 数据导入工具');
  console.log('├─────────────────────────────────────────────────────────────');
  console.log(`│ 源文件: ${parquetPath}`);
  console.log(`│ 目标数据库: ${DB_PATH}`);
  console.log(`│ 交易对: ${SYMBOL}`);
  console.log('└─────────────────────────────────────────────────────────────');
  
  // 确保数据目录存在
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  
  // 检查 duckdb 是否可用
  try {
    execSync('which duckdb', { stdio: 'pipe' });
  } catch {
    console.error('❌ 需要安装 duckdb: brew install duckdb');
    process.exit(1);
  }
  
  // 获取数据总量
  console.log('\n📊 正在分析 Parquet 文件...');
  const countResult = execSync(
    `duckdb -c "SELECT COUNT(*) as cnt, MIN(date) as start_date, MAX(date) as end_date FROM '${parquetPath}'"`,
    { encoding: 'utf-8' }
  );
  console.log(countResult);
  
  // 打开数据库
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = OFF');  // 导入时关闭同步提高性能
  db.pragma('cache_size = -64000'); // 64MB 缓存
  
  // 确保表存在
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
  
  db.exec(`
    CREATE TABLE IF NOT EXISTS cvd_data (
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      time INTEGER NOT NULL,
      value REAL NOT NULL,
      cumulative REAL NOT NULL,
      PRIMARY KEY (symbol, timeframe, time)
    )
  `);
  
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_cvd_symbol_tf_time 
    ON cvd_data(symbol, timeframe, time DESC)
  `);
  
  // 预编译语句
  const insertKline = db.prepare(`
    INSERT OR REPLACE INTO klines_1m (symbol, time, open, high, low, close, volume)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  
  const insertCVD = db.prepare(`
    INSERT OR REPLACE INTO cvd_data (symbol, timeframe, time, value, cumulative)
    VALUES (?, ?, ?, ?, ?)
  `);
  
  // 用 duckdb 导出为 JSON Lines 格式 (更易解析)
  console.log('\n🔄 正在导出数据...');
  const tempFile = `/tmp/tardis_export_${Date.now()}.jsonl`;
  
  // 分批导出和导入
  const totalCountStr = execSync(
    `duckdb -c "SELECT COUNT(*) FROM '${parquetPath}'" -noheader`,
    { encoding: 'utf-8' }
  ).trim();
  const totalCount = parseInt(totalCountStr, 10);
  
  console.log(`📈 总行数: ${totalCount.toLocaleString()}`);
  
  let processed = 0;
  let klineInserted = 0;
  let cvdInserted = 0;
  let cumulativeCVD = 0;
  const startTime = Date.now();
  
  // 分批处理
  const batchCount = Math.ceil(totalCount / BATCH_SIZE);
  
  for (let batch = 0; batch < batchCount; batch++) {
    const offset = batch * BATCH_SIZE;
    
    // 导出当前批次为 JSON
    const query = `
      SELECT 
        ts_us::VARCHAR as ts_us,
        COALESCE(trade_last_price, 0) as trade_last_price,
        COALESCE(trade_volume, 0) as trade_volume,
        COALESCE(taker_buy_volume, 0) as taker_buy_volume,
        COALESCE(taker_sell_volume, 0) as taker_sell_volume
      FROM '${parquetPath}'
      ORDER BY ts_us
      LIMIT ${BATCH_SIZE} OFFSET ${offset}
    `;
    
    const jsonResult = execSync(
      `duckdb -json -c "${query}"`,
      { encoding: 'utf-8', maxBuffer: 100 * 1024 * 1024 }  // 100MB buffer
    );
    
    let rows: ParquetRow[];
    try {
      rows = JSON.parse(jsonResult);
    } catch (e) {
      console.error(`解析批次 ${batch} 失败:`, e);
      continue;
    }
    
    if (rows.length === 0) break;
    
    // 批量插入
    const insertBatch = db.transaction(() => {
      for (const row of rows) {
        const timeSec = Math.floor(parseInt(row.ts_us, 10) / 1_000_000);
        const price = row.trade_last_price || 0;
        const volume = row.trade_volume || 0;
        const buyVol = row.taker_buy_volume || 0;
        const sellVol = row.taker_sell_volume || 0;
        
        if (price <= 0) continue;  // 跳过无效价格
        
        // 插入 K线 (用 trade_last_price 作为 OHLC)
        insertKline.run(SYMBOL, timeSec, price, price, price, price, volume);
        klineInserted++;
        
        // 计算并插入 CVD
        const cvdValue = buyVol - sellVol;
        cumulativeCVD += cvdValue;
        insertCVD.run(SYMBOL, '1m', timeSec, cvdValue, cumulativeCVD);
        cvdInserted++;
        
        processed++;
      }
    });
    
    insertBatch();
    
    // 进度显示
    const progress = ((processed / totalCount) * 100).toFixed(1);
    const elapsed = (Date.now() - startTime) / 1000;
    const rate = processed / elapsed;
    const eta = (totalCount - processed) / rate;
    
    process.stdout.write(
      `\r⏳ 进度: ${progress}% | 已处理: ${processed.toLocaleString()} | ` +
      `速度: ${rate.toFixed(0)}/s | 预计剩余: ${eta.toFixed(0)}s    `
    );
  }
  
  console.log('\n');
  
  // 恢复同步模式
  db.pragma('synchronous = NORMAL');
  
  // 统计结果
  const klineCount = db.prepare('SELECT COUNT(*) as cnt FROM klines_1m WHERE symbol = ?').get(SYMBOL) as { cnt: number };
  const cvdCount = db.prepare('SELECT COUNT(*) as cnt FROM cvd_data WHERE symbol = ? AND timeframe = ?').get(SYMBOL, '1m') as { cnt: number };
  const klineRange = db.prepare('SELECT MIN(time) as oldest, MAX(time) as newest FROM klines_1m WHERE symbol = ?').get(SYMBOL) as { oldest: number; newest: number };
  
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  
  console.log('┌─────────────────────────────────────────────────────────────');
  console.log('│ ✅ 导入完成!');
  console.log('├─────────────────────────────────────────────────────────────');
  console.log(`│ K线记录: ${klineCount.cnt.toLocaleString()}`);
  console.log(`│ CVD记录: ${cvdCount.cnt.toLocaleString()}`);
  console.log(`│ 时间范围: ${new Date(klineRange.oldest * 1000).toISOString().split('T')[0]} ~ ${new Date(klineRange.newest * 1000).toISOString().split('T')[0]}`);
  console.log(`│ 耗时: ${elapsed} 秒`);
  console.log('└─────────────────────────────────────────────────────────────');
  
  // 提示重新计算行情缓存
  console.log('\n⚠️  注意: 导入的数据 OHLC 相同 (来源是 flow 数据，没有真实 OHLC)');
  console.log('💡 建议: 运行以下命令重新计算行情缓存:');
  console.log('   npx tsx src/scripts/recalc-regime-cache.ts');
  
  db.close();
}

main().catch(console.error);
