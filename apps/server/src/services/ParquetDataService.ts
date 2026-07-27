/**
 * ParquetDataService - 基于 DuckDB + Parquet 的高性能数据服务
 * 
 * 替代 KlineSqliteService，直接读取 Tardis Flow Parquet 文件
 * 
 * 优势:
 * - 列式存储，聚合查询快 10-100x
 * - 原生窗口函数，可在数据库层计算指标
 * - 无需导入，文件即数据库
 * - 丰富的市场微观结构数据
 * 
 * 数据字段 (Tardis 1m Flow):
 * - ts_us: 时间戳 (微秒)
 * - trade_last_price: 收盘价
 * - trade_volume: 成交量
 * - taker_buy_volume / taker_sell_volume: 买卖量 (CVD)
 * - l2_bid_volume / l2_ask_volume: 盘口深度
 * - obi_l1: 订单簿失衡
 * - spread: 价差
 * - funding_rate / open_interest: 合约数据
 * - liq_count: 清算数量
 */

import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { log } from '../utils/logger.js';
import type { Candle, CVDBar } from '../types/index.js';

// 数据目录
const DATA_DIR = path.join(process.cwd(), 'data', 'parquet');

export interface FlowBar {
  time: number;              // 时间戳 (秒)
  // 价格
  close: number;             // 收盘价 (trade_last_price)
  vwap: number;              // 成交量加权均价
  mid_price: number;         // 中间价
  // 成交量
  volume: number;            // 总成交量
  buy_volume: number;        // 买方主动成交量
  sell_volume: number;       // 卖方主动成交量
  trade_count: number;       // 成交笔数
  // 订单流
  cvd: number;               // 单周期 CVD (buy - sell)
  cvd_cumulative: number;    // 累积 CVD
  taker_buy_ratio: number;   // 买方占比
  // 订单簿
  obi: number;               // 订单簿失衡 (Order Book Imbalance)
  l2_bid_volume: number;     // 盘口买量
  l2_ask_volume: number;     // 盘口卖量
  spread: number;            // 买卖价差
  // 合约数据
  funding_rate: number;      // 资金费率
  open_interest: number;     // 持仓量
  // 清算
  liq_count: number;         // 清算笔数
}

export interface ParquetDataConfig {
  parquetPath: string;       // Parquet 文件路径
  symbol?: string;           // 交易对标识 (用于缓存 key)
}

export class ParquetDataService {
  private static instance: ParquetDataService;
  private parquetPath: string = '';
  private symbol: string = 'BTC-USDT-SWAP';
  private initialized: boolean = false;
  
  // 缓存
  private dataRangeCache: { oldest: number; newest: number; count: number } | null = null;

  private constructor() {}

  static getInstance(): ParquetDataService {
    if (!ParquetDataService.instance) {
      ParquetDataService.instance = new ParquetDataService();
    }
    return ParquetDataService.instance;
  }

  /**
   * 初始化服务
   */
  async init(config?: ParquetDataConfig): Promise<void> {
    // 检查 duckdb 是否可用
    try {
      execSync('which duckdb', { stdio: 'pipe' });
    } catch {
      throw new Error('DuckDB not found. Please install: brew install duckdb');
    }

    // 使用配置或默认路径
    if (config?.parquetPath) {
      this.parquetPath = config.parquetPath;
    } else {
      // 查找默认位置的 parquet 文件
      const defaultPaths = [
        path.join(DATA_DIR, 'btcusdt_flow_1m.parquet'),
        path.join(DATA_DIR, 'tardis_flow_1m_btcusdt_ba.parquet'),
        '/Users/hezonglin/Downloads/tardis_flow_1m_btcusdt_ba.parquet',
      ];
      
      for (const p of defaultPaths) {
        if (fs.existsSync(p)) {
          this.parquetPath = p;
          break;
        }
      }
    }

    if (!this.parquetPath || !fs.existsSync(this.parquetPath)) {
      throw new Error(`Parquet file not found. Please provide a valid path.`);
    }

    if (config?.symbol) {
      this.symbol = config.symbol;
    }

    // 获取数据范围
    const range = await this.getDataRange();
    
    this.initialized = true;
    
    log.info('┌─────────────────────────────────────────');
    log.info('│ 📊 ParquetDataService Initialized');
    log.info(`│ File: ${this.parquetPath}`);
    log.info(`│ Symbol: ${this.symbol}`);
    log.info(`│ Records: ${range.count.toLocaleString()}`);
    log.info(`│ Range: ${new Date(range.oldest * 1000).toISOString().split('T')[0]} ~ ${new Date(range.newest * 1000).toISOString().split('T')[0]}`);
    log.info('└─────────────────────────────────────────');
  }

  /**
   * 执行 DuckDB 查询
   */
  private query<T>(sql: string): T[] {
    if (!this.parquetPath) {
      throw new Error('ParquetDataService not initialized');
    }

    try {
      const result = execSync(
        `duckdb -json -c "${sql.replace(/"/g, '\\"')}"`,
        { encoding: 'utf-8', maxBuffer: 200 * 1024 * 1024 }
      );
      return JSON.parse(result);
    } catch (error: any) {
      log.error('DuckDB query failed', { sql: sql.slice(0, 200), error: error.message });
      return [];
    }
  }

  /**
   * 获取数据范围
   */
  async getDataRange(): Promise<{ oldest: number; newest: number; count: number }> {
    if (this.dataRangeCache) return this.dataRangeCache;

    const rows = this.query<{ oldest: string; newest: string; cnt: string }>(`
      SELECT 
        MIN(ts_us) / 1000000 as oldest,
        MAX(ts_us) / 1000000 as newest,
        COUNT(*) as cnt
      FROM '${this.parquetPath}'
    `);

    if (rows.length === 0) {
      return { oldest: 0, newest: 0, count: 0 };
    }

    this.dataRangeCache = {
      oldest: parseInt(rows[0].oldest, 10),
      newest: parseInt(rows[0].newest, 10),
      count: parseInt(rows[0].cnt, 10),
    };

    return this.dataRangeCache;
  }

  /**
   * 获取 K线数据 (兼容 KlineSqliteService 接口)
   * 注意: Flow 数据没有真实 OHLC，返回的 open/high/low 都等于 close
   */
  getKlines(symbol: string, limit?: number): Candle[] {
    const sql = limit
      ? `SELECT ts_us / 1000000 as time, trade_last_price as close, trade_volume as volume 
         FROM '${this.parquetPath}' ORDER BY ts_us LIMIT ${limit}`
      : `SELECT ts_us / 1000000 as time, trade_last_price as close, trade_volume as volume 
         FROM '${this.parquetPath}' ORDER BY ts_us`;

    const rows = this.query<{ time: string; close: number; volume: number }>(sql);
    
    return rows.map(r => ({
      time: parseInt(r.time, 10),
      open: r.close,
      high: r.close,
      low: r.close,
      close: r.close,
      volume: r.volume || 0,
    }));
  }

  /**
   * 获取时间范围内的 K线 (兼容 KlineSqliteService)
   */
  getKlinesByTimeRange(symbol: string, startTime: number, endTime: number): Candle[] {
    const startUs = startTime * 1000000;
    const endUs = endTime * 1000000;

    const rows = this.query<{ time: string; close: number; volume: number }>(`
      SELECT 
        ts_us / 1000000 as time,
        COALESCE(trade_last_price, 0) as close,
        COALESCE(trade_volume, 0) as volume
      FROM '${this.parquetPath}'
      WHERE ts_us >= ${startUs} AND ts_us <= ${endUs}
      ORDER BY ts_us
    `);

    return rows
      .filter(r => r.close > 0)
      .map(r => ({
        time: parseInt(r.time, 10),
        open: r.close,
        high: r.close,
        low: r.close,
        close: r.close,
        volume: r.volume || 0,
      }));
  }

  /**
   * 获取最近 N 条 K线
   */
  getLatestKlines(symbol: string, count: number): Candle[] {
    const rows = this.query<{ time: string; close: number; volume: number }>(`
      SELECT 
        ts_us / 1000000 as time,
        COALESCE(trade_last_price, 0) as close,
        COALESCE(trade_volume, 0) as volume
      FROM '${this.parquetPath}'
      WHERE trade_last_price > 0
      ORDER BY ts_us DESC
      LIMIT ${count}
    `);

    // 反转为时间升序
    return rows.reverse().map(r => ({
      time: parseInt(r.time, 10),
      open: r.close,
      high: r.close,
      low: r.close,
      close: r.close,
      volume: r.volume || 0,
    }));
  }

  /**
   * 获取完整的 Flow 数据 (包含所有微观结构字段)
   */
  getFlowBars(startTime: number, endTime: number): FlowBar[] {
    const startUs = startTime * 1000000;
    const endUs = endTime * 1000000;

    const rows = this.query<any>(`
      WITH ranked AS (
        SELECT 
          ts_us / 1000000 as time,
          COALESCE(trade_last_price, 0) as close,
          COALESCE(trade_vwap, trade_last_price) as vwap,
          COALESCE(mid_price, trade_last_price) as mid_price,
          COALESCE(trade_volume, 0) as volume,
          COALESCE(taker_buy_volume, 0) as buy_volume,
          COALESCE(taker_sell_volume, 0) as sell_volume,
          COALESCE(trade_count, 0) as trade_count,
          COALESCE(taker_buy_volume, 0) - COALESCE(taker_sell_volume, 0) as cvd,
          COALESCE(taker_buy_ratio, 0.5) as taker_buy_ratio,
          COALESCE(obi_l1, 0) as obi,
          COALESCE(l2_bid_volume, 0) as l2_bid_volume,
          COALESCE(l2_ask_volume, 0) as l2_ask_volume,
          COALESCE(spread, 0) as spread,
          COALESCE(funding_rate, 0) as funding_rate,
          COALESCE(open_interest, 0) as open_interest,
          COALESCE(liq_count, 0) as liq_count,
          SUM(COALESCE(taker_buy_volume, 0) - COALESCE(taker_sell_volume, 0)) 
            OVER (ORDER BY ts_us) as cvd_cumulative
        FROM '${this.parquetPath}'
        WHERE ts_us >= ${startUs} AND ts_us <= ${endUs}
      )
      SELECT * FROM ranked WHERE close > 0 ORDER BY time
    `);

    return rows.map((r: any) => ({
      time: parseInt(r.time, 10),
      close: r.close,
      vwap: r.vwap,
      mid_price: r.mid_price,
      volume: r.volume,
      buy_volume: r.buy_volume,
      sell_volume: r.sell_volume,
      trade_count: r.trade_count,
      cvd: r.cvd,
      cvd_cumulative: r.cvd_cumulative,
      taker_buy_ratio: r.taker_buy_ratio,
      obi: r.obi,
      l2_bid_volume: r.l2_bid_volume,
      l2_ask_volume: r.l2_ask_volume,
      spread: r.spread,
      funding_rate: r.funding_rate,
      open_interest: r.open_interest,
      liq_count: r.liq_count,
    }));
  }

  /**
   * 获取 CVD 数据 (兼容 KlineSqliteService)
   */
  getCVD(symbol: string, timeframe: string, limit?: number): CVDBar[] {
    const sql = limit
      ? `SELECT 
           ts_us / 1000000 as time,
           COALESCE(taker_buy_volume, 0) - COALESCE(taker_sell_volume, 0) as value,
           SUM(COALESCE(taker_buy_volume, 0) - COALESCE(taker_sell_volume, 0)) OVER (ORDER BY ts_us) as cumulative
         FROM '${this.parquetPath}'
         ORDER BY ts_us DESC LIMIT ${limit}`
      : `SELECT 
           ts_us / 1000000 as time,
           COALESCE(taker_buy_volume, 0) - COALESCE(taker_sell_volume, 0) as value,
           SUM(COALESCE(taker_buy_volume, 0) - COALESCE(taker_sell_volume, 0)) OVER (ORDER BY ts_us) as cumulative
         FROM '${this.parquetPath}'
         ORDER BY ts_us`;

    const rows = this.query<{ time: string; value: number; cumulative: number }>(sql);
    
    if (limit) rows.reverse();
    
    return rows.map(r => ({
      time: parseInt(r.time, 10),
      value: r.value,
      cumulative: r.cumulative,
    }));
  }

  /**
   * 计算指定时间窗口的聚合指标 (利用 DuckDB 向量化计算)
   */
  getAggregatedIndicators(startTime: number, endTime: number, windowMinutes: number = 60): any[] {
    const startUs = startTime * 1000000;
    const endUs = endTime * 1000000;

    return this.query(`
      SELECT 
        (ts_us / 1000000 / ${windowMinutes * 60}) * ${windowMinutes * 60} as bucket_time,
        
        -- 价格
        FIRST(trade_last_price) as open,
        MAX(trade_last_price) as high,
        MIN(trade_last_price) as low,
        LAST(trade_last_price) as close,
        AVG(trade_vwap) as vwap,
        
        -- 成交量
        SUM(trade_volume) as volume,
        SUM(taker_buy_volume) as buy_volume,
        SUM(taker_sell_volume) as sell_volume,
        SUM(trade_count) as trade_count,
        
        -- CVD
        SUM(taker_buy_volume) - SUM(taker_sell_volume) as cvd,
        AVG(taker_buy_ratio) as avg_buy_ratio,
        
        -- 订单簿
        AVG(obi_l1) as avg_obi,
        AVG(l2_bid_volume) as avg_bid_depth,
        AVG(l2_ask_volume) as avg_ask_depth,
        AVG(spread) as avg_spread,
        
        -- 合约
        LAST(funding_rate) as funding_rate,
        LAST(open_interest) as open_interest,
        MAX(open_interest) - MIN(open_interest) as oi_change,
        
        -- 清算
        SUM(liq_count) as liq_count
        
      FROM '${this.parquetPath}'
      WHERE ts_us >= ${startUs} AND ts_us <= ${endUs}
        AND trade_last_price > 0
      GROUP BY bucket_time
      ORDER BY bucket_time
    `);
  }

  /**
   * 直接在 DuckDB 计算技术指标 (向量化，超快)
   */
  getIndicatorsSQL(startTime: number, endTime: number): any[] {
    const startUs = startTime * 1000000;
    const endUs = endTime * 1000000;

    return this.query(`
      WITH base AS (
        SELECT 
          ts_us / 1000000 as time,
          trade_last_price as price,
          trade_volume as volume,
          taker_buy_volume - taker_sell_volume as cvd,
          obi_l1 as obi,
          funding_rate,
          open_interest,
          spread,
          liq_count
        FROM '${this.parquetPath}'
        WHERE ts_us >= ${startUs} AND ts_us <= ${endUs}
          AND trade_last_price > 0
      ),
      with_ma AS (
        SELECT *,
          AVG(price) OVER (ORDER BY time ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) as ma20,
          AVG(price) OVER (ORDER BY time ROWS BETWEEN 49 PRECEDING AND CURRENT ROW) as ma50,
          STDDEV(price) OVER (ORDER BY time ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) as std20,
          AVG(volume) OVER (ORDER BY time ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) as vol_ma20,
          SUM(cvd) OVER (ORDER BY time ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) as cvd_20,
          AVG(obi) OVER (ORDER BY time ROWS BETWEEN 4 PRECEDING AND CURRENT ROW) as obi_5,
          LAG(price, 1) OVER (ORDER BY time) as prev_price,
          LAG(price, 20) OVER (ORDER BY time) as price_20ago,
          LAG(open_interest, 1) OVER (ORDER BY time) as prev_oi
        FROM base
      )
      SELECT 
        time,
        price,
        volume,
        cvd,
        
        -- 布林带
        ma20 as bb_middle,
        ma20 + 2 * std20 as bb_upper,
        ma20 - 2 * std20 as bb_lower,
        CASE WHEN std20 > 0 THEN (price - ma20) / (2 * std20) ELSE 0 END as bb_position,
        
        -- 动量
        CASE WHEN price_20ago > 0 THEN (price - price_20ago) / price_20ago * 100 ELSE 0 END as momentum_20,
        
        -- 成交量比
        CASE WHEN vol_ma20 > 0 THEN volume / vol_ma20 ELSE 1 END as vol_ratio,
        
        -- CVD
        cvd_20,
        
        -- OBI
        obi,
        obi_5,
        
        -- 资金费率
        funding_rate,
        
        -- 持仓量变化
        open_interest,
        CASE WHEN prev_oi > 0 THEN (open_interest - prev_oi) / prev_oi * 100 ELSE 0 END as oi_change_pct,
        
        -- 价差
        spread,
        
        -- 清算
        liq_count
        
      FROM with_ma
      ORDER BY time
    `);
  }

  /**
   * 获取统计信息 (兼容 KlineSqliteService)
   */
  async getStats(): Promise<{
    totalRecords: number;
    dbSizeMB: number;
    symbols: { symbol: string; count: number; oldest: string; newest: string }[];
    totalInserted: number;
    totalUpdated: number;
  }> {
    const range = await this.getDataRange();
    
    let dbSizeMB = 0;
    try {
      if (this.parquetPath && fs.existsSync(this.parquetPath)) {
        const stat = fs.statSync(this.parquetPath);
        dbSizeMB = stat.size / (1024 * 1024);
      }
    } catch {}

    return {
      totalRecords: range.count,
      dbSizeMB,
      symbols: [{
        symbol: this.symbol,
        count: range.count,
        oldest: new Date(range.oldest * 1000).toISOString().split('T')[0],
        newest: new Date(range.newest * 1000).toISOString().split('T')[0],
      }],
      totalInserted: 0,
      totalUpdated: 0,
    };
  }

  /**
   * 关闭服务 (兼容接口)
   */
  close(): void {
    this.initialized = false;
    log.info('ParquetDataService closed');
  }
}

// 导出单例
export const parquetDataService = ParquetDataService.getInstance();
