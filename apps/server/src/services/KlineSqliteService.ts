/**
 * KlineSqliteService - K线数据 SQLite 存储服务
 * 
 * 功能:
 * 1. 将 1m K线数据存入 SQLite
 * 2. 保留最近 6 个月数据 (259,200 条)
 * 3. 批量写入优化性能
 * 4. 支持按时间范围查询
 * 5. 启动时自动从 OKX 补全历史数据
 * 
 * 数据库: data/klines/klines.db
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { log } from '../utils/logger.js';
import type { Candle, CVDBar } from '../types/index.js';

// 数据存储目录
const DATA_DIR = path.join(process.cwd(), 'data', 'klines');
const DB_PATH = path.join(DATA_DIR, 'klines.db');

// 配置
const SIX_MONTHS_MINUTES = 259200;  // 180天 * 24小时 * 60分钟
const BATCH_SIZE = 500;             // 批量写入条数
const FLUSH_INTERVAL = 5000;        // 刷新间隔 (ms)

export class KlineSqliteService {
  private static instance: KlineSqliteService;
  private db: Database.Database | null = null;
  private insertStmt: Database.Statement | null = null;
  private upsertStmt: Database.Statement | null = null;
  private cvdInsertStmt: Database.Statement | null = null;
  private cvdUpsertStmt: Database.Statement | null = null;
  
  // 写入缓冲区 (按 symbol 分组)
  private buffer: Map<string, Candle[]> = new Map();
  private cvdBuffer: Map<string, CVDBar[]> = new Map(); // CVD 缓冲区
  private lastFlushTime = Date.now();
  private flushTimer: NodeJS.Timeout | null = null;
  
  // 统计
  private totalInserted = 0;
  private totalUpdated = 0;
  private cvdInserted = 0;

  private constructor() {}

  static getInstance(): KlineSqliteService {
    if (!KlineSqliteService.instance) {
      KlineSqliteService.instance = new KlineSqliteService();
    }
    return KlineSqliteService.instance;
  }

  /**
   * 初始化数据库
   */
  async init(): Promise<void> {
    try {
      // 创建目录
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }

      // 打开数据库
      this.db = new Database(DB_PATH);
      
      // 启用 WAL 模式 (更好的并发性能)
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = NORMAL');
      
      // 创建表 - 1m K线
      this.db.exec(`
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
      
      // 创建索引
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_klines_symbol_time
        ON klines_1m(symbol, time DESC)
      `);

      // v3 流数据列迁移 (已存在则忽略)
      try { this.db.exec(`ALTER TABLE klines_1m ADD COLUMN taker_buy REAL`); } catch { /* 列已存在 */ }
      try { this.db.exec(`ALTER TABLE klines_1m ADD COLUMN trade_count INTEGER`); } catch { /* 列已存在 */ }
      
      // 创建 CVD 表 - 按时间周期存储
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS cvd_data (
          symbol TEXT NOT NULL,
          timeframe TEXT NOT NULL,
          time INTEGER NOT NULL,
          value REAL NOT NULL,
          cumulative REAL NOT NULL,
          PRIMARY KEY (symbol, timeframe, time)
        )
      `);
      
      // CVD 索引
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_cvd_symbol_tf_time 
        ON cvd_data(symbol, timeframe, time DESC)
      `);
      
      // 预编译语句 - K线
      this.insertStmt = this.db.prepare(`
        INSERT OR IGNORE INTO klines_1m (symbol, time, open, high, low, close, volume, taker_buy, trade_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      this.upsertStmt = this.db.prepare(`
        INSERT OR REPLACE INTO klines_1m (symbol, time, open, high, low, close, volume, taker_buy, trade_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      
      // 预编译语句 - CVD
      this.cvdInsertStmt = this.db.prepare(`
        INSERT OR IGNORE INTO cvd_data (symbol, timeframe, time, value, cumulative)
        VALUES (?, ?, ?, ?, ?)
      `);
      
      this.cvdUpsertStmt = this.db.prepare(`
        INSERT OR REPLACE INTO cvd_data (symbol, timeframe, time, value, cumulative)
        VALUES (?, ?, ?, ?, ?)
      `);
      
      // 启动定时刷新
      this.startFlushTimer();
      
      const stats = await this.getStats();
      log.info('┌─────────────────────────────────────────');
      log.info('│ 📊 KlineSqliteService Initialized');
      log.info(`│ Database: ${DB_PATH}`);
      log.info(`│ Target: ${SIX_MONTHS_MINUTES.toLocaleString()} bars (6 months)`);
      log.info(`│ Current Records: ${stats.totalRecords.toLocaleString()}`);
      log.info(`│ DB Size: ${stats.dbSizeMB.toFixed(2)} MB`);
      log.info('└─────────────────────────────────────────');
      
    } catch (error) {
      log.error('Failed to initialize KlineSqliteService', { error });
      throw error;
    }
  }

  /**
   * 添加单条 K线 (缓冲写入)
   */
  /** 行 -> Candle (流数据列可空; 空则不带字段) */
  private rowToCandle(row: any): Candle {
    const candle: Candle = {
      time: row.time,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
    };
    if (row.taker_buy != null) candle.takerBuy = row.taker_buy;
    if (row.trade_count != null) candle.tradeCount = row.trade_count;
    return candle;
  }

  addKline(symbol: string, kline: Candle): void {
    if (!this.buffer.has(symbol)) {
      this.buffer.set(symbol, []);
    }
    this.buffer.get(symbol)!.push(kline);
    
    // 达到批量大小时刷新
    const totalBuffered = Array.from(this.buffer.values()).reduce((sum, arr) => sum + arr.length, 0);
    if (totalBuffered >= BATCH_SIZE) {
      this.flush();
    }
  }

  /**
   * 批量添加 K线数据 (直接写入，用于历史数据导入)
   */
  addKlines(symbol: string, klines: Candle[]): number {
    if (!this.db || !this.insertStmt || klines.length === 0) return 0;
    
    let inserted = 0;
    
    try {
      const insertMany = this.db.transaction((data: Candle[]) => {
        for (const k of data) {
          const result = this.insertStmt!.run(
            symbol,
            k.time,
            k.open,
            k.high,
            k.low,
            k.close,
            k.volume,
            k.takerBuy ?? null,
            k.tradeCount ?? null
          );
          if (result.changes > 0) inserted++;
        }
      });
      
      insertMany(klines);
      this.totalInserted += inserted;
      
    } catch (error) {
      log.error('Failed to insert klines', { error, symbol, count: klines.length });
    }
    
    return inserted;
  }

  /**
   * 更新 K线 (用于实时数据更新当前 K线)
   */
  updateKline(symbol: string, kline: Candle): void {
    if (!this.db || !this.upsertStmt) return;
    
    try {
      this.upsertStmt.run(
        symbol,
        kline.time,
        kline.open,
        kline.high,
        kline.low,
        kline.close,
        kline.volume,
        kline.takerBuy ?? null,
        kline.tradeCount ?? null
      );
      this.totalUpdated++;
    } catch (error) {
      log.error('Failed to update kline', { error, symbol, time: kline.time });
    }
  }

  /**
   * 刷新缓冲区到数据库
   */
  flush(): void {
    if (!this.db || !this.insertStmt) return;
    
    const symbols = Array.from(this.buffer.keys());
    if (symbols.length === 0) return;
    
    try {
      const insertAll = this.db.transaction(() => {
        for (const symbol of symbols) {
          const klines = this.buffer.get(symbol) || [];
          for (const k of klines) {
            this.insertStmt!.run(symbol, k.time, k.open, k.high, k.low, k.close, k.volume,
              k.takerBuy ?? null, k.tradeCount ?? null);
          }
          this.totalInserted += klines.length;
        }
      });
      
      insertAll();
      this.buffer.clear();
      this.lastFlushTime = Date.now();
      
    } catch (error) {
      log.error('Failed to flush klines', { error });
    }
  }

  /**
   * 启动定时刷新 (同时刷新 K线和 CVD 缓冲区)
   */
  private startFlushTimer(): void {
    this.flushTimer = setInterval(() => {
      const klineBuffered = Array.from(this.buffer.values()).reduce((sum, arr) => sum + arr.length, 0);
      const cvdBuffered = Array.from(this.cvdBuffer.values()).reduce((sum, arr) => sum + arr.length, 0);
      
      // K线和 CVD 独立刷新，有数据就刷
      if (klineBuffered > 0) {
        this.flush();
      }
      if (cvdBuffered > 0) {
        this.flushCVD();
      }
      
      this.lastFlushTime = Date.now();
    }, FLUSH_INTERVAL);
  }

  /**
   * 获取指定 symbol 的 K线数据
   */
  getKlines(symbol: string, limit?: number): Candle[] {
    if (!this.db) return [];
    
    try {
      const query = limit
        ? `SELECT time, open, high, low, close, volume, taker_buy, trade_count FROM klines_1m WHERE symbol = ? ORDER BY time ASC LIMIT ?`
        : `SELECT time, open, high, low, close, volume, taker_buy, trade_count FROM klines_1m WHERE symbol = ? ORDER BY time ASC`;

      const stmt = this.db.prepare(query);
      const rows = (limit ? stmt.all(symbol, limit) : stmt.all(symbol)) as any[];

      return rows.map(row => this.rowToCandle(row));
    } catch (error) {
      log.error('Failed to get klines', { error, symbol });
      return [];
    }
  }

  /**
   * 获取最近 N 条 K线
   */
  getLatestKlines(symbol: string, count: number): Candle[] {
    if (!this.db) return [];
    
    try {
      const rows = this.db.prepare(`
        SELECT time, open, high, low, close, volume 
        FROM klines_1m 
        WHERE symbol = ? 
        ORDER BY time DESC 
        LIMIT ?
      `).all(symbol, count) as any[];
      
      // 反转为时间升序
      return rows.reverse().map(row => ({
        time: row.time,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
      }));
    } catch (error) {
      log.error('Failed to get latest klines', { error, symbol });
      return [];
    }
  }

  /**
   * 获取 endTime 之前的 N 条 1m K线（不包含 endTime 所在那根）
   * 结果按时间升序返回
   */
  getKlinesBefore(symbol: string, endTimeSec: number, count: number): Candle[] {
    if (!this.db) return [];
    try {
      const rows = this.db.prepare(`
        SELECT time, open, high, low, close, volume
        FROM klines_1m
        WHERE symbol = ? AND time < ?
        ORDER BY time DESC
        LIMIT ?
      `).all(symbol, endTimeSec, count) as any[];
      return rows.reverse().map(row => ({
        time: row.time,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
      }));
    } catch (error) {
      log.error('Failed to get klines before time', { error, symbol, endTimeSec, count });
      return [];
    }
  }

  /**
   * 获取时间范围内的 K线
   */
  getKlinesByTimeRange(symbol: string, startTime: number, endTime: number): Candle[] {
    if (!this.db) return [];
    
    try {
      const rows = this.db.prepare(`
        SELECT time, open, high, low, close, volume, taker_buy, trade_count
        FROM klines_1m
        WHERE symbol = ? AND time >= ? AND time <= ?
        ORDER BY time ASC
      `).all(symbol, startTime, endTime) as any[];

      return rows.map(row => this.rowToCandle(row));
    } catch (error) {
      log.error('Failed to get klines by time range', { error, symbol });
      return [];
    }
  }

  /**
   * 获取指定 symbol 的数据范围
   */
  getDataRange(symbol: string): { oldest: number | null; newest: number | null; count: number } {
    if (!this.db) return { oldest: null, newest: null, count: 0 };
    
    try {
      const row = this.db.prepare(`
        SELECT MIN(time) as oldest, MAX(time) as newest, COUNT(*) as count
        FROM klines_1m 
        WHERE symbol = ?
      `).get(symbol) as any;
      
      return {
        oldest: row?.oldest || null,
        newest: row?.newest || null,
        count: row?.count || 0,
      };
    } catch (error) {
      log.error('Failed to get data range', { error, symbol });
      return { oldest: null, newest: null, count: 0 };
    }
  }

  /**
   * 清理超过 6 个月的旧数据
   */
  async cleanupOldData(): Promise<number> {
    if (!this.db) return 0;
    
    // 6个月前的时间戳 (秒)
    const cutoffTime = Math.floor(Date.now() / 1000) - (180 * 24 * 60 * 60);
    
    try {
      const result = this.db.prepare(`
        DELETE FROM klines_1m WHERE time < ?
      `).run(cutoffTime);
      
      if (result.changes > 0) {
        log.info(`🧹 Cleaned up ${result.changes.toLocaleString()} old kline records`);
        // 执行 VACUUM 压缩数据库
        this.db.exec('VACUUM');
      }
      
      return result.changes;
    } catch (error) {
      log.error('Failed to cleanup old kline data', { error });
      return 0;
    }
  }

  /**
   * 获取统计信息
   */
  async getStats(): Promise<{
    totalRecords: number;
    dbSizeMB: number;
    symbols: { symbol: string; count: number; oldest: string; newest: string }[];
    totalInserted: number;
    totalUpdated: number;
  }> {
    let totalRecords = 0;
    let dbSizeMB = 0;
    const symbols: { symbol: string; count: number; oldest: string; newest: string }[] = [];
    
    if (this.db) {
      try {
        // 总记录数
        const countRow = this.db.prepare('SELECT COUNT(*) as count FROM klines_1m').get() as any;
        totalRecords = countRow?.count || 0;
        
        // 按 symbol 统计
        const symbolRows = this.db.prepare(`
          SELECT symbol, COUNT(*) as count, MIN(time) as oldest, MAX(time) as newest
          FROM klines_1m
          GROUP BY symbol
        `).all() as any[];
        
        for (const row of symbolRows) {
          symbols.push({
            symbol: row.symbol,
            count: row.count,
            oldest: new Date(row.oldest * 1000).toISOString().split('T')[0],
            newest: new Date(row.newest * 1000).toISOString().split('T')[0],
          });
        }
      } catch (e) {
        // ignore
      }
    }
    
    try {
      if (fs.existsSync(DB_PATH)) {
        const stat = fs.statSync(DB_PATH);
        dbSizeMB = stat.size / (1024 * 1024);
      }
    } catch (e) {
      // ignore
    }
    
    return {
      totalRecords,
      dbSizeMB,
      symbols,
      totalInserted: this.totalInserted,
      totalUpdated: this.totalUpdated,
    };
  }

  /**
   * 检查是否需要补充历史数据
   */
  needsHistoricalData(symbol: string): { needed: boolean; missingBars: number; startTime: number | null } {
    const range = this.getDataRange(symbol);
    
    if (range.count >= SIX_MONTHS_MINUTES) {
      return { needed: false, missingBars: 0, startTime: null };
    }
    
    const missingBars = SIX_MONTHS_MINUTES - range.count;
    
    // 计算需要从哪里开始加载
    let startTime: number | null = null;
    if (range.oldest) {
      // 从最早数据往前推
      startTime = range.oldest - (missingBars * 60);
    } else {
      // 没有数据，从 6 个月前开始
      startTime = Math.floor(Date.now() / 1000) - (180 * 24 * 60 * 60);
    }
    
    return { needed: true, missingBars, startTime };
  }

  /**
   * 检测 K 线数据缺口
   * @param symbol 交易对
   * @param maxGaps 最多返回缺口数
   * @param minGapMinutes 最小缺口时间（分钟）
   * @param days 检测最近几天的数据
   */
  findGaps(symbol: string, maxGaps = 10, minGapMinutes = 5, days = 7): { start: number; end: number; minutes: number }[] {
    if (!this.db) return [];
    
    try {
      const cutoffTime = Math.floor(Date.now() / 1000) - (days * 24 * 60 * 60);
      
      // 查找缺口（相邻两条记录间隔超过 minGapMinutes 分钟）
      const rows = this.db.prepare(`
        WITH time_series AS (
          SELECT time, 
                 LEAD(time) OVER (ORDER BY time) as next_ts
          FROM klines_1m 
          WHERE symbol = ? AND time > ?
        )
        SELECT time as gap_start, next_ts as gap_end, (next_ts - time) / 60 as gap_minutes
        FROM time_series 
        WHERE next_ts - time > ?
        ORDER BY gap_minutes DESC
        LIMIT ?
      `).all(symbol, cutoffTime, minGapMinutes * 60, maxGaps) as any[];
      
      return rows.map(row => ({
        start: row.gap_start,
        end: row.gap_end,
        minutes: row.gap_minutes,
      }));
    } catch (error) {
      log.error('Failed to find gaps', { error, symbol });
      return [];
    }
  }

  /**
   * 填补单个缺口
   * @param symbol 交易对
   * @param start 缺口开始时间（秒）
   * @param end 缺口结束时间（秒）
   * @param klines 要填充的 K 线数据
   */
  fillGap(symbol: string, start: number, end: number, klines: Candle[]): number {
    if (!this.db || !this.insertStmt || klines.length === 0) return 0;
    
    // 只插入缺口时间范围内的数据
    const filtered = klines.filter(k => k.time > start && k.time < end);
    if (filtered.length === 0) return 0;
    
    let inserted = 0;
    try {
      const insertMany = this.db.transaction((data: Candle[]) => {
        for (const k of data) {
          const result = this.insertStmt!.run(
            symbol,
            k.time,
            k.open,
            k.high,
            k.low,
            k.close,
            k.volume,
            k.takerBuy ?? null,
            k.tradeCount ?? null
          );
          if (result.changes > 0) inserted++;
        }
      });
      
      insertMany(filtered);
      this.totalInserted += inserted;
      log.info(`[补缺] ${symbol}: 填补 ${inserted} 条 K 线 (${new Date(start * 1000).toISOString()} ~ ${new Date(end * 1000).toISOString()})`);
    } catch (error) {
      log.error('Failed to fill gap', { error, symbol, start, end });
    }
    
    return inserted;
  }

  // ============================================================
  // CVD 存储方法
  // ============================================================

  /**
   * 添加单条 CVD 数据 (缓冲写入)
   */
  addCVD(symbol: string, timeframe: string, cvd: CVDBar): void {
    const key = `${symbol}_${timeframe}`;
    if (!this.cvdBuffer.has(key)) {
      this.cvdBuffer.set(key, []);
    }
    this.cvdBuffer.get(key)!.push(cvd);
    
    // 达到批量大小时刷新
    const totalBuffered = Array.from(this.cvdBuffer.values()).reduce((sum, arr) => sum + arr.length, 0);
    if (totalBuffered >= BATCH_SIZE) {
      this.flushCVD();
    }
  }

  /**
   * 批量添加 CVD 数据 (直接写入)
   */
  addCVDs(symbol: string, timeframe: string, cvds: CVDBar[]): number {
    if (!this.db || !this.cvdInsertStmt || cvds.length === 0) return 0;
    
    let inserted = 0;
    try {
      const insertMany = this.db.transaction((data: CVDBar[]) => {
        for (const c of data) {
          const result = this.cvdInsertStmt!.run(
            symbol,
            timeframe,
            c.time,
            c.value,
            c.cumulative || 0
          );
          if (result.changes > 0) inserted++;
        }
      });
      
      insertMany(cvds);
      this.cvdInserted += inserted;
    } catch (error) {
      log.error('Failed to insert CVDs', { error, symbol, timeframe, count: cvds.length });
    }
    
    return inserted;
  }

  /**
   * 更新 CVD 数据 (upsert)
   */
  updateCVD(symbol: string, timeframe: string, cvd: CVDBar): void {
    if (!this.db || !this.cvdUpsertStmt) return;
    
    try {
      this.cvdUpsertStmt.run(
        symbol,
        timeframe,
        cvd.time,
        cvd.value,
        cvd.cumulative || 0
      );
    } catch (error) {
      log.error('Failed to update CVD', { error, symbol, timeframe, time: cvd.time });
    }
  }

  /**
   * 刷新 CVD 缓冲区到数据库
   */
  flushCVD(): void {
    if (!this.db || !this.cvdInsertStmt) return;
    
    const keys = Array.from(this.cvdBuffer.keys());
    if (keys.length === 0) return;
    
    try {
      const insertAll = this.db.transaction(() => {
        for (const key of keys) {
          const [symbol, timeframe] = key.split('_');
          const cvds = this.cvdBuffer.get(key) || [];
          for (const c of cvds) {
            this.cvdInsertStmt!.run(symbol, timeframe, c.time, c.value, c.cumulative || 0);
          }
          this.cvdInserted += cvds.length;
        }
      });
      
      insertAll();
      this.cvdBuffer.clear();
    } catch (error) {
      log.error('Failed to flush CVDs', { error });
    }
  }

  /**
   * 获取 CVD 历史数据
   */
  getCVD(symbol: string, timeframe: string, limit?: number): CVDBar[] {
    if (!this.db) return [];
    
    try {
      const query = limit
        ? `SELECT time, value, cumulative FROM cvd_data WHERE symbol = ? AND timeframe = ? ORDER BY time DESC LIMIT ?`
        : `SELECT time, value, cumulative FROM cvd_data WHERE symbol = ? AND timeframe = ? ORDER BY time ASC`;
      
      const stmt = this.db.prepare(query);
      const rows = (limit ? stmt.all(symbol, timeframe, limit) : stmt.all(symbol, timeframe)) as any[];
      
      // 如果用了 limit，结果是 DESC，需要反转
      if (limit) rows.reverse();
      
      return rows.map(row => ({
        time: row.time,
        value: row.value,
        cumulative: row.cumulative,
      }));
    } catch (error) {
      log.error('Failed to get CVD', { error, symbol, timeframe });
      return [];
    }
  }

  /**
   * 获取最新 N 条 CVD
   */
  getLatestCVD(symbol: string, timeframe: string, count: number): CVDBar[] {
    return this.getCVD(symbol, timeframe, count);
  }

  /**
   * 获取指定时间范围的 CVD
   */
  getCVDByTimeRange(symbol: string, timeframe: string, startTime: number, endTime: number): CVDBar[] {
    if (!this.db) return [];
    
    try {
      const rows = this.db.prepare(`
        SELECT time, value, cumulative 
        FROM cvd_data 
        WHERE symbol = ? AND timeframe = ? AND time >= ? AND time <= ?
        ORDER BY time ASC
      `).all(symbol, timeframe, startTime, endTime) as any[];
      
      return rows.map(row => ({
        time: row.time,
        value: row.value,
        cumulative: row.cumulative,
      }));
    } catch (error) {
      log.error('Failed to get CVD by time range', { error, symbol, timeframe });
      return [];
    }
  }

  /**
   * 获取 CVD 数据范围
   */
  getCVDDataRange(symbol: string, timeframe: string): { oldest: number | null; newest: number | null; count: number } {
    if (!this.db) return { oldest: null, newest: null, count: 0 };
    
    try {
      const row = this.db.prepare(`
        SELECT MIN(time) as oldest, MAX(time) as newest, COUNT(*) as count
        FROM cvd_data 
        WHERE symbol = ? AND timeframe = ?
      `).get(symbol, timeframe) as any;
      
      return {
        oldest: row?.oldest || null,
        newest: row?.newest || null,
        count: row?.count || 0,
      };
    } catch (error) {
      log.error('Failed to get CVD data range', { error, symbol, timeframe });
      return { oldest: null, newest: null, count: 0 };
    }
  }

  /**
   * 清理超过 6 个月的旧 CVD 数据
   */
  async cleanupOldCVD(): Promise<number> {
    if (!this.db) return 0;
    
    const cutoffTime = Math.floor(Date.now() / 1000) - (180 * 24 * 60 * 60);
    
    try {
      const result = this.db.prepare(`
        DELETE FROM cvd_data WHERE time < ?
      `).run(cutoffTime);
      
      if (result.changes > 0) {
        log.info(`🧹 Cleaned up ${result.changes.toLocaleString()} old CVD records`);
      }
      
      return result.changes;
    } catch (error) {
      log.error('Failed to cleanup old CVD data', { error });
      return 0;
    }
  }

  /**
   * 关闭数据库连接
   */
  close(): void {
    // 刷新剩余数据
    this.flush();
    this.flushCVD();
    
    // 停止定时器
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    
    // 关闭数据库
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    
    log.info('KlineSqliteService closed');
  }
}

// 导出单例
export const klineSqliteService = KlineSqliteService.getInstance();
