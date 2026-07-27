/**
 * ParquetAppender - 将实时 FlowBar 追加到 Parquet 文件
 * 
 * 使用 DuckDB 将数据追加写入 Parquet
 */

import { Database } from 'duckdb-async';
import { log } from '../utils/logger.js';
import type { FlowBar } from './TardisDataService.js';

export class ParquetAppender {
  private db: Database | null = null;
  private parquetPath: string;
  private buffer: FlowBar[] = [];
  private flushInterval: NodeJS.Timeout | null = null;
  private readonly BUFFER_SIZE = 100;  // 缓冲 100 条后写入
  private readonly FLUSH_INTERVAL_MS = 60_000;  // 或每分钟写入一次

  constructor(parquetPath: string) {
    this.parquetPath = parquetPath;
  }

  /**
   * 初始化
   */
  async init(): Promise<void> {
    this.db = await Database.create(':memory:');
    
    // 创建内存表来缓冲数据
    await this.db.run(`
      CREATE TABLE flow_buffer (
        time INTEGER,
        close DOUBLE,
        vwap DOUBLE,
        mid_price DOUBLE,
        volume DOUBLE,
        buy_volume DOUBLE,
        sell_volume DOUBLE,
        trade_count INTEGER,
        cvd DOUBLE,
        cvd_cumulative DOUBLE,
        taker_buy_ratio DOUBLE,
        obi DOUBLE,
        l2_bid_volume DOUBLE,
        l2_ask_volume DOUBLE,
        spread DOUBLE,
        funding_rate DOUBLE,
        open_interest DOUBLE,
        liq_count INTEGER
      )
    `);

    // 启动定期刷新
    this.flushInterval = setInterval(() => {
      this.flush().catch(err => {
        log.error('[ParquetAppender] Flush error:', err);
      });
    }, this.FLUSH_INTERVAL_MS);

    log.info(`[ParquetAppender] Initialized, output: ${this.parquetPath}`);
  }

  /**
   * 追加数据
   */
  async append(bar: FlowBar): Promise<void> {
    this.buffer.push(bar);

    if (this.buffer.length >= this.BUFFER_SIZE) {
      await this.flush();
    }
  }

  /**
   * 批量追加
   */
  async appendBatch(bars: FlowBar[]): Promise<void> {
    this.buffer.push(...bars);

    if (this.buffer.length >= this.BUFFER_SIZE) {
      await this.flush();
    }
  }

  /**
   * 刷新缓冲区到 Parquet
   */
  async flush(): Promise<void> {
    if (this.buffer.length === 0 || !this.db) return;

    const barsToWrite = this.buffer.splice(0);
    
    try {
      // 插入到内存表
      const stmt = await this.db.prepare(`
        INSERT INTO flow_buffer VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const bar of barsToWrite) {
        await stmt.run(
          bar.time,
          bar.close,
          bar.vwap,
          bar.mid_price,
          bar.volume,
          bar.buy_volume,
          bar.sell_volume,
          bar.trade_count,
          bar.cvd,
          bar.cvd_cumulative,
          bar.taker_buy_ratio,
          bar.obi,
          bar.l2_bid_volume,
          bar.l2_ask_volume,
          bar.spread,
          bar.funding_rate,
          bar.open_interest,
          bar.liq_count
        );
      }
      await stmt.finalize();

      // 追加到 Parquet 文件
      // 首先检查文件是否存在
      const fs = await import('fs');
      const fileExists = fs.existsSync(this.parquetPath);

      if (fileExists) {
        // 读取现有数据并合并
        await this.db.run(`
          CREATE OR REPLACE TABLE existing_data AS 
          SELECT * FROM read_parquet('${this.parquetPath}')
        `);
        
        await this.db.run(`
          CREATE OR REPLACE TABLE merged AS
          SELECT * FROM existing_data
          UNION ALL
          SELECT * FROM flow_buffer
        `);

        await this.db.run(`
          COPY merged TO '${this.parquetPath}' (FORMAT PARQUET, COMPRESSION ZSTD)
        `);

        await this.db.run(`DROP TABLE existing_data`);
        await this.db.run(`DROP TABLE merged`);
      } else {
        // 直接写入新文件
        await this.db.run(`
          COPY flow_buffer TO '${this.parquetPath}' (FORMAT PARQUET, COMPRESSION ZSTD)
        `);
      }

      // 清空缓冲表
      await this.db.run(`DELETE FROM flow_buffer`);

      log.info(`[ParquetAppender] Flushed ${barsToWrite.length} bars to Parquet`);
    } catch (error) {
      // 失败时恢复数据
      this.buffer.unshift(...barsToWrite);
      throw error;
    }
  }

  /**
   * 关闭
   */
  async close(): Promise<void> {
    if (this.flushInterval) {
      clearInterval(this.flushInterval);
      this.flushInterval = null;
    }

    // 最后一次刷新
    await this.flush();

    if (this.db) {
      await this.db.close();
      this.db = null;
    }

    log.info('[ParquetAppender] Closed');
  }

  /**
   * 获取缓冲区大小
   */
  getBufferSize(): number {
    return this.buffer.length;
  }
}
