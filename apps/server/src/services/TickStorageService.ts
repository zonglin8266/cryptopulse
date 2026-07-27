/**
 * TickStorageService - Tick 数据 SQLite 存储服务
 * 
 * 功能:
 * 1. 将逐笔交易 (aggTrade) 数据存入 SQLite
 * 2. 保留最近 3 天数据，自动清理过期数据
 * 3. 批量写入优化性能 (每 100 条或 1 秒)
 * 4. 支持按时间范围查询
 * 
 * 数据库: data/ticks/ticks.db
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { log } from '../utils/logger.js';

// 数据存储目录
const DATA_DIR = path.join(process.cwd(), 'data', 'ticks');
const DB_PATH = path.join(DATA_DIR, 'ticks.db');

// 配置
const RETENTION_DAYS = 3;  // 保留天数
const BATCH_SIZE = 100;    // 批量写入条数
const FLUSH_INTERVAL = 1000; // 刷新间隔 (ms)

// Tick 数据结构
export interface Tick {
  symbol: string;
  timestamp: number;     // 毫秒时间戳
  price: number;
  volume: number;
  isBuyerMaker: boolean; // true = 卖方主动, false = 买方主动
}

export class TickStorageService {
  private static instance: TickStorageService;
  private db: Database.Database | null = null;
  private insertStmt: Database.Statement | null = null;
  
  // 写入缓冲区
  private buffer: Tick[] = [];
  private lastFlushTime = Date.now();
  private flushTimer: NodeJS.Timeout | null = null;
  
  // 统计
  private totalInserted = 0;
  private totalFlushed = 0;

  private constructor() {}

  static getInstance(): TickStorageService {
    if (!TickStorageService.instance) {
      TickStorageService.instance = new TickStorageService();
    }
    return TickStorageService.instance;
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
      
      // 创建表
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS ticks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          symbol TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          price REAL NOT NULL,
          volume REAL NOT NULL,
          is_buyer_maker INTEGER NOT NULL
        )
      `);
      
      // 创建索引
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_ticks_symbol_time 
        ON ticks(symbol, timestamp)
      `);
      
      // 预编译插入语句
      this.insertStmt = this.db.prepare(`
        INSERT INTO ticks (symbol, timestamp, price, volume, is_buyer_maker)
        VALUES (?, ?, ?, ?, ?)
      `);
      
      // 清理过期数据
      await this.cleanupOldData();
      
      // 启动定时刷新
      this.startFlushTimer();
      
      const stats = this.getStats();
      log.info('┌─────────────────────────────────────────');
      log.info('│ 📊 TickStorageService Initialized');
      log.info(`│ Database: ${DB_PATH}`);
      log.info(`│ Retention: ${RETENTION_DAYS} days`);
      log.info(`│ Batch Size: ${BATCH_SIZE}`);
      log.info(`│ Current Records: ${stats.totalRecords.toLocaleString()}`);
      log.info(`│ DB Size: ${stats.dbSizeMB.toFixed(2)} MB`);
      log.info('└─────────────────────────────────────────');
      
    } catch (error) {
      log.error('Failed to initialize TickStorageService', { error });
      throw error;
    }
  }

  /**
   * 添加 Tick 数据 (缓冲写入)
   */
  addTick(tick: Tick): void {
    this.buffer.push(tick);
    this.totalInserted++;
    
    // 达到批量大小时刷新
    if (this.buffer.length >= BATCH_SIZE) {
      this.flush();
    }
  }

  /**
   * 批量添加 Tick 数据
   */
  addTicks(ticks: Tick[]): void {
    this.buffer.push(...ticks);
    this.totalInserted += ticks.length;
    
    if (this.buffer.length >= BATCH_SIZE) {
      this.flush();
    }
  }

  /**
   * 刷新缓冲区到数据库
   */
  flush(): void {
    if (this.buffer.length === 0 || !this.db || !this.insertStmt) return;
    
    const ticksToInsert = this.buffer.splice(0, this.buffer.length);
    
    try {
      // 使用事务批量插入
      const insertMany = this.db.transaction((ticks: Tick[]) => {
        for (const tick of ticks) {
          this.insertStmt!.run(
            tick.symbol,
            tick.timestamp,
            tick.price,
            tick.volume,
            tick.isBuyerMaker ? 1 : 0
          );
        }
      });
      
      insertMany(ticksToInsert);
      this.totalFlushed += ticksToInsert.length;
      this.lastFlushTime = Date.now();
      
    } catch (error) {
      log.error('Failed to flush ticks', { error, count: ticksToInsert.length });
      // 失败时放回缓冲区
      this.buffer.unshift(...ticksToInsert);
    }
  }

  /**
   * 启动定时刷新
   */
  private startFlushTimer(): void {
    this.flushTimer = setInterval(() => {
      if (this.buffer.length > 0 && Date.now() - this.lastFlushTime >= FLUSH_INTERVAL) {
        this.flush();
      }
    }, FLUSH_INTERVAL);
  }

  /**
   * 清理过期数据 (保留最近 N 天)
   */
  async cleanupOldData(): Promise<number> {
    if (!this.db) return 0;
    
    const cutoffTime = Date.now() - (RETENTION_DAYS * 24 * 60 * 60 * 1000);
    
    try {
      const result = this.db.prepare(`
        DELETE FROM ticks WHERE timestamp < ?
      `).run(cutoffTime);
      
      if (result.changes > 0) {
        log.info(`🧹 Cleaned up ${result.changes.toLocaleString()} old tick records`);
        // 执行 VACUUM 压缩数据库
        this.db.exec('VACUUM');
      }
      
      return result.changes;
    } catch (error) {
      log.error('Failed to cleanup old tick data', { error });
      return 0;
    }
  }

  /**
   * 查询指定时间范围的 Tick 数据
   */
  getTicks(symbol: string, startTime: number, endTime: number, limit = 10000): Tick[] {
    if (!this.db) return [];
    
    try {
      const rows = this.db.prepare(`
        SELECT symbol, timestamp, price, volume, is_buyer_maker
        FROM ticks
        WHERE symbol = ? AND timestamp >= ? AND timestamp <= ?
        ORDER BY timestamp ASC
        LIMIT ?
      `).all(symbol, startTime, endTime, limit) as any[];
      
      return rows.map(row => ({
        symbol: row.symbol,
        timestamp: row.timestamp,
        price: row.price,
        volume: row.volume,
        isBuyerMaker: row.is_buyer_maker === 1,
      }));
    } catch (error) {
      log.error('Failed to query ticks', { error });
      return [];
    }
  }

  /**
   * 获取最新 N 条 Tick
   */
  getLatestTicks(symbol: string, count = 100): Tick[] {
    if (!this.db) return [];
    
    try {
      const rows = this.db.prepare(`
        SELECT symbol, timestamp, price, volume, is_buyer_maker
        FROM ticks
        WHERE symbol = ?
        ORDER BY timestamp DESC
        LIMIT ?
      `).all(symbol, count) as any[];
      
      return rows.reverse().map(row => ({
        symbol: row.symbol,
        timestamp: row.timestamp,
        price: row.price,
        volume: row.volume,
        isBuyerMaker: row.is_buyer_maker === 1,
      }));
    } catch (error) {
      log.error('Failed to query latest ticks', { error });
      return [];
    }
  }

  /**
   * 获取统计信息
   */
  getStats(): {
    totalRecords: number;
    dbSizeMB: number;
    bufferSize: number;
    totalInserted: number;
    totalFlushed: number;
    oldestRecord: number | null;
    newestRecord: number | null;
  } {
    let totalRecords = 0;
    let dbSizeMB = 0;
    let oldestRecord: number | null = null;
    let newestRecord: number | null = null;
    
    if (this.db) {
      try {
        const countRow = this.db.prepare('SELECT COUNT(*) as count FROM ticks').get() as any;
        totalRecords = countRow?.count || 0;
        
        const timeRange = this.db.prepare(`
          SELECT MIN(timestamp) as oldest, MAX(timestamp) as newest FROM ticks
        `).get() as any;
        oldestRecord = timeRange?.oldest || null;
        newestRecord = timeRange?.newest || null;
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
      bufferSize: this.buffer.length,
      totalInserted: this.totalInserted,
      totalFlushed: this.totalFlushed,
      oldestRecord,
      newestRecord,
    };
  }

  /**
   * 关闭数据库连接
   */
  close(): void {
    // 刷新剩余数据
    this.flush();
    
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
    
    log.info('TickStorageService closed');
  }
}

// 导出单例
export const tickStorage = TickStorageService.getInstance();
