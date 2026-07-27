/**
 * TardisDataService - 基于 Tardis.dev 的统一数据服务
 * 
 * 整合:
 * 1. 历史数据: Parquet 文件 + DuckDB 查询
 * 2. 实时数据: tardis-dev 库 WebSocket 流
 * 
 * 数据字段 (Tardis 1m Flow):
 * ┌─────────────────────────────────────────────────────────────────┐
 * │ 价格类     │ trade_last_price, trade_vwap, mid_price, mark_price │
 * │ 成交类     │ trade_volume, trade_count, taker_buy/sell_volume   │
 * │ 订单簿类   │ l2_bid/ask_volume, obi_l1, spread                   │
 * │ 合约类     │ funding_rate, open_interest, liq_count             │
 * └─────────────────────────────────────────────────────────────────┘
 * 
 * 参考最佳实践:
 * - Tardis.dev: tick-level 数据，支持历史回放和实时流
 * - Order Flow Trading: OFI, CVD, OBI, VWAP偏离, 资金费率, 持仓量变化
 */

import fs from 'fs';
import path from 'path';
import { log } from '../utils/logger.js';
import type { Candle, CVDBar } from '../types/index.js';

// Node.js DuckDB
import Database from 'duckdb';

// ============================================================
// 类型定义
// ============================================================

export interface FlowBar {
  time: number;              // 时间戳 (秒)
  // 价格
  close: number;             // 收盘价
  vwap: number;              // 成交量加权均价
  mid_price: number;         // 中间价
  // 成交量
  volume: number;            // 总成交量
  buy_volume: number;        // 买方主动成交量
  sell_volume: number;       // 卖方主动成交量
  trade_count: number;       // 成交笔数
  // 订单流
  cvd: number;               // 单周期 CVD
  cvd_cumulative: number;    // 累积 CVD
  taker_buy_ratio: number;   // 买方占比
  // 订单簿
  obi: number;               // 订单簿失衡
  l2_bid_volume: number;     // 盘口买量
  l2_ask_volume: number;     // 盘口卖量
  spread: number;            // 买卖价差
  // 合约数据
  funding_rate: number;      // 资金费率
  open_interest: number;     // 持仓量
  // 清算
  liq_count: number;         // 清算笔数
}

export interface FlowFactors {
  time: number;
  price: number;
  
  // === 订单流因子 ===
  cvd: number;                // 单周期 CVD
  cvd_5: number;              // 5周期累积 CVD
  cvd_20: number;             // 20周期累积 CVD
  cvd_divergence: boolean;    // CVD 与价格背离
  
  // === 订单簿因子 ===
  obi: number;                // 订单簿失衡 (-1 to 1)
  obi_5: number;              // 5周期平滑 OBI
  depth_ratio: number;        // 深度比 (bid/ask)
  spread_pct: number;         // 价差百分比
  
  // === 动量因子 ===
  momentum_5: number;         // 5周期动量
  momentum_20: number;        // 20周期动量
  vol_ratio: number;          // 成交量比 (vs MA20)
  
  // === 合约因子 ===
  funding_rate: number;       // 资金费率
  funding_premium: boolean;   // 资金费率异常高
  oi_change: number;          // 持仓量变化率
  oi_divergence: boolean;     // OI 与价格背离
  
  // === 清算因子 ===
  liq_count: number;          // 清算数量
  liq_spike: boolean;         // 清算脉冲
  
  // === VWAP 因子 ===
  vwap_deviation: number;     // VWAP 偏离度
  price_vs_vwap: number;      // 价格相对 VWAP 位置 (-1 to 1)
  
  // === 布林带 (基于 close) ===
  bb_position: number;        // 布林带位置 (-1 to 1)
  bb_squeeze: boolean;        // 布林带收窄
}

export interface TardisConfig {
  parquetPath?: string;       // 历史数据 Parquet 路径
  symbol?: string;            // 交易对
  enableRealtime?: boolean;   // 是否启用实时流
  exchange?: string;          // 交易所 (binance_futures, okex_swap 等)
}

// ============================================================
// TardisDataService
// ============================================================

export class TardisDataService {
  private static instance: TardisDataService;
  private parquetPath: string = '';
  private symbol: string = 'BTC-USDT-SWAP';
  private exchange: string = 'binance_futures';
  private initialized: boolean = false;
  private db: InstanceType<typeof Database.Database> | null = null;
  
  // 缓存
  private dataRangeCache: { oldest: number; newest: number; count: number } | null = null;
  private realtimeBuffer: FlowBar[] = [];
  
  private constructor() {}

  static getInstance(): TardisDataService {
    if (!TardisDataService.instance) {
      TardisDataService.instance = new TardisDataService();
    }
    return TardisDataService.instance;
  }

  // ============================================================
  // 初始化
  // ============================================================

  async init(config?: TardisConfig): Promise<void> {
    // 查找 Parquet 文件
    if (config?.parquetPath) {
      this.parquetPath = config.parquetPath;
    } else {
      const searchPaths = [
        '/app/tardis/btcusdt.parquet',  // Docker 容器内路径
        path.join(process.cwd(), 'data', 'parquet', 'btcusdt_flow_1m.parquet'),
        path.join(process.cwd(), 'data', 'parquet', 'tardis_flow_1m_btcusdt_ba.parquet'),
        '/Users/hezonglin/Downloads/tardis_flow_1m_btcusdt_ba.parquet',
      ];
      for (const p of searchPaths) {
        if (fs.existsSync(p)) {
          this.parquetPath = p;
          break;
        }
      }
    }

    if (!this.parquetPath || !fs.existsSync(this.parquetPath)) {
      log.warn('Parquet file not found, realtime-only mode');
      return;
    }

    // 初始化 DuckDB (Node.js 包)
    this.db = new Database.Database(':memory:');

    if (config?.symbol) this.symbol = config.symbol;
    if (config?.exchange) this.exchange = config.exchange;

    const range = await this.getDataRange();
    this.initialized = true;

    log.info('┌─────────────────────────────────────────────────────────');
    log.info('│ 📊 TardisDataService Initialized (Node.js DuckDB)');
    log.info(`│ Parquet: ${this.parquetPath || 'N/A'}`);
    log.info(`│ Symbol: ${this.symbol}`);
    log.info(`│ Records: ${range.count.toLocaleString()}`);
    if (range.oldest && range.newest) {
      log.info(`│ Range: ${new Date(range.oldest * 1000).toISOString().split('T')[0]} ~ ${new Date(range.newest * 1000).toISOString().split('T')[0]}`);
    }
    log.info('└─────────────────────────────────────────────────────────');
  }

  // ============================================================
  // DuckDB 查询 (Node.js 包)
  // ============================================================

  private query<T>(sql: string): T[] {
    if (!this.db || !this.parquetPath) return [];

    try {
      const results: T[] = [];
      this.db.all(sql, (err: Error | null, rows: T[]) => {
        if (err) throw err;
        results.push(...rows);
      });
      // DuckDB 同步 API 需要等待
      return results;
    } catch (error: any) {
      log.error('DuckDB query failed', { error: error.message });
      return [];
    }
  }

  private queryAsync<T>(sql: string): Promise<T[]> {
    return new Promise((resolve, reject) => {
      if (!this.db || !this.parquetPath) {
        resolve([]);
        return;
      }
      this.db.all(sql, (err: Error | null, rows: T[]) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });
  }

  // ============================================================
  // 基础数据访问 (兼容 KlineSqliteService)
  // ============================================================

  async getDataRange(): Promise<{ oldest: number; newest: number; count: number }> {
    if (this.dataRangeCache) return this.dataRangeCache;
    if (!this.parquetPath) return { oldest: 0, newest: 0, count: 0 };

    const rows = await this.queryAsync<{ oldest: number; newest: number; cnt: number }>(`
      SELECT MIN(ts_us)/1000000 as oldest, MAX(ts_us)/1000000 as newest, COUNT(*) as cnt
      FROM '${this.parquetPath}'
    `);

    if (rows.length === 0) return { oldest: 0, newest: 0, count: 0 };

    this.dataRangeCache = {
      oldest: Number(rows[0].oldest),
      newest: Number(rows[0].newest),
      count: Number(rows[0].cnt),
    };
    return this.dataRangeCache;
  }

  /**
   * 获取 K线 (兼容接口)
   */
  async getKlinesByTimeRange(symbol: string, startTime: number, endTime: number): Promise<Candle[]> {
    const startUs = startTime * 1000000;
    const endUs = endTime * 1000000;

    const rows = await this.queryAsync<{ time: number; close: number; volume: number }>(`
      SELECT ts_us/1000000 as time, COALESCE(trade_last_price,0) as close, COALESCE(trade_volume,0) as volume
      FROM '${this.parquetPath}'
      WHERE ts_us >= ${startUs} AND ts_us <= ${endUs} AND trade_last_price > 0
      ORDER BY ts_us
    `);

    return rows.map(r => ({
      time: Number(r.time),
      open: r.close, high: r.close, low: r.close, close: r.close,
      volume: r.volume,
    }));
  }

  async getLatestKlines(symbol: string, count: number): Promise<Candle[]> {
    const rows = await this.queryAsync<{ time: number; close: number; volume: number }>(`
      SELECT ts_us/1000000 as time, trade_last_price as close, trade_volume as volume
      FROM '${this.parquetPath}' WHERE trade_last_price > 0
      ORDER BY ts_us DESC LIMIT ${count}
    `);
    return rows.reverse().map(r => ({
      time: Number(r.time),
      open: r.close, high: r.close, low: r.close, close: r.close,
      volume: r.volume,
    }));
  }

  // ============================================================
  // Flow 数据访问 (核心能力)
  // ============================================================

  /**
   * 获取完整 Flow Bars
   */
  async getFlowBars(startTime: number, endTime: number): Promise<FlowBar[]> {
    const startUs = startTime * 1000000;
    const endUs = endTime * 1000000;

    const rows = await this.queryAsync<any>(`
      SELECT 
        ts_us/1000000 as time,
        COALESCE(trade_last_price, 0) as close,
        COALESCE(trade_vwap, trade_last_price) as vwap,
        COALESCE(mid_price, trade_last_price) as mid_price,
        COALESCE(trade_volume, 0) as volume,
        COALESCE(taker_buy_volume, 0) as buy_volume,
        COALESCE(taker_sell_volume, 0) as sell_volume,
        COALESCE(trade_count, 0) as trade_count,
        COALESCE(taker_buy_volume,0) - COALESCE(taker_sell_volume,0) as cvd,
        COALESCE(taker_buy_ratio, 0.5) as taker_buy_ratio,
        COALESCE(obi_l1, 0) as obi,
        COALESCE(l2_bid_volume, 0) as l2_bid_volume,
        COALESCE(l2_ask_volume, 0) as l2_ask_volume,
        COALESCE(spread, 0) as spread,
        COALESCE(funding_rate, 0) as funding_rate,
        COALESCE(open_interest, 0) as open_interest,
        COALESCE(liq_count, 0) as liq_count,
        SUM(COALESCE(taker_buy_volume,0) - COALESCE(taker_sell_volume,0)) 
          OVER (ORDER BY ts_us) as cvd_cumulative
      FROM '${this.parquetPath}'
      WHERE ts_us >= ${startUs} AND ts_us <= ${endUs} AND trade_last_price > 0
      ORDER BY ts_us
    `);

    return rows.map((r: any) => ({
      time: Number(r.time),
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
   * 获取最新的 N 条 Flow Bars
   */
  async getLatestFlowBars(count: number): Promise<FlowBar[]> {
    const rows = await this.queryAsync<any>(`
      WITH latest AS (
        SELECT 
          ts_us/1000000 as time,
          COALESCE(trade_last_price, 0) as close,
          COALESCE(trade_vwap, trade_last_price) as vwap,
          COALESCE(mid_price, trade_last_price) as mid_price,
          COALESCE(trade_volume, 0) as volume,
          COALESCE(taker_buy_volume, 0) as buy_volume,
          COALESCE(taker_sell_volume, 0) as sell_volume,
          COALESCE(trade_count, 0) as trade_count,
          COALESCE(taker_buy_volume,0) - COALESCE(taker_sell_volume,0) as cvd,
          COALESCE(taker_buy_ratio, 0.5) as taker_buy_ratio,
          COALESCE(obi_l1, 0) as obi,
          COALESCE(l2_bid_volume, 0) as l2_bid_volume,
          COALESCE(l2_ask_volume, 0) as l2_ask_volume,
          COALESCE(spread, 0) as spread,
          COALESCE(funding_rate, 0) as funding_rate,
          COALESCE(open_interest, 0) as open_interest,
          COALESCE(liq_count, 0) as liq_count
        FROM '${this.parquetPath}'
        WHERE trade_last_price > 0
        ORDER BY ts_us DESC
        LIMIT ${count}
      )
      SELECT *,
        SUM(cvd) OVER (ORDER BY time) as cvd_cumulative
      FROM latest
      ORDER BY time ASC
    `);

    return rows.map((r: any) => ({
      time: Number(r.time),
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

  // ============================================================
  // 因子计算 (核心能力 - 全在 DuckDB 中向量化计算)
  // ============================================================

  /**
   * 获取计算好的 Flow 因子
   * 利用 DuckDB 窗口函数，一次查询返回所有因子
   */
  async getFlowFactors(startTime: number, endTime: number): Promise<FlowFactors[]> {
    const startUs = startTime * 1000000;
    const endUs = endTime * 1000000;

    const rows = await this.queryAsync<any>(`
      WITH base AS (
        SELECT 
          ts_us/1000000 as time,
          trade_last_price as price,
          trade_volume as volume,
          trade_vwap as vwap,
          taker_buy_volume - taker_sell_volume as cvd,
          obi_l1 as obi,
          l2_bid_volume,
          l2_ask_volume,
          spread,
          funding_rate,
          open_interest,
          liq_count
        FROM '${this.parquetPath}'
        WHERE ts_us >= ${startUs} AND ts_us <= ${endUs} AND trade_last_price > 0
      ),
      with_indicators AS (
        SELECT *,
          -- 价格窗口
          LAG(price, 5) OVER w as price_5ago,
          LAG(price, 20) OVER w as price_20ago,
          
          -- CVD 累积
          SUM(cvd) OVER (ORDER BY time ROWS BETWEEN 4 PRECEDING AND CURRENT ROW) as cvd_5,
          SUM(cvd) OVER (ORDER BY time ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) as cvd_20,
          
          -- OBI 平滑
          AVG(obi) OVER (ORDER BY time ROWS BETWEEN 4 PRECEDING AND CURRENT ROW) as obi_5,
          
          -- 成交量 MA
          AVG(volume) OVER (ORDER BY time ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) as vol_ma20,
          
          -- 布林带
          AVG(price) OVER (ORDER BY time ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) as ma20,
          STDDEV(price) OVER (ORDER BY time ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) as std20,
          
          -- OI 变化
          LAG(open_interest, 1) OVER w as prev_oi,
          LAG(open_interest, 5) OVER w as oi_5ago,
          
          -- 资金费率阈值
          AVG(ABS(funding_rate)) OVER (ORDER BY time ROWS BETWEEN 99 PRECEDING AND CURRENT ROW) as avg_funding
          
        FROM base
        WINDOW w AS (ORDER BY time)
      )
      SELECT 
        time,
        price,
        
        -- 订单流因子
        cvd,
        cvd_5,
        cvd_20,
        CASE WHEN (price > price_20ago AND cvd_20 < 0) OR (price < price_20ago AND cvd_20 > 0) 
             THEN true ELSE false END as cvd_divergence,
        
        -- 订单簿因子
        obi,
        obi_5,
        CASE WHEN l2_ask_volume > 0 THEN l2_bid_volume / l2_ask_volume ELSE 1 END as depth_ratio,
        CASE WHEN price > 0 THEN spread / price * 100 ELSE 0 END as spread_pct,
        
        -- 动量因子
        CASE WHEN price_5ago > 0 THEN (price - price_5ago) / price_5ago * 100 ELSE 0 END as momentum_5,
        CASE WHEN price_20ago > 0 THEN (price - price_20ago) / price_20ago * 100 ELSE 0 END as momentum_20,
        CASE WHEN vol_ma20 > 0 THEN volume / vol_ma20 ELSE 1 END as vol_ratio,
        
        -- 合约因子
        funding_rate,
        CASE WHEN ABS(funding_rate) > avg_funding * 2 AND avg_funding > 0 THEN true ELSE false END as funding_premium,
        CASE WHEN prev_oi > 0 THEN (open_interest - prev_oi) / prev_oi * 100 ELSE 0 END as oi_change,
        CASE WHEN oi_5ago > 0 AND price_5ago > 0 THEN
          CASE WHEN (price > price_5ago AND open_interest < oi_5ago) OR (price < price_5ago AND open_interest > oi_5ago)
               THEN true ELSE false END
          ELSE false END as oi_divergence,
        
        -- 清算因子
        liq_count,
        CASE WHEN liq_count > 10 THEN true ELSE false END as liq_spike,
        
        -- VWAP 因子
        CASE WHEN vwap > 0 THEN (price - vwap) / vwap * 100 ELSE 0 END as vwap_deviation,
        CASE WHEN vwap > 0 AND std20 > 0 THEN (price - vwap) / std20 ELSE 0 END as price_vs_vwap,
        
        -- 布林带因子
        CASE WHEN std20 > 0 THEN (price - ma20) / (2 * std20) ELSE 0 END as bb_position,
        CASE WHEN ma20 > 0 THEN std20 / ma20 < 0.005 ELSE false END as bb_squeeze
        
      FROM with_indicators
      WHERE price_20ago IS NOT NULL
      ORDER BY time
    `);

    return rows.map((r: any) => ({
      time: parseInt(r.time, 10),
      price: r.price,
      cvd: r.cvd,
      cvd_5: r.cvd_5,
      cvd_20: r.cvd_20,
      cvd_divergence: r.cvd_divergence,
      obi: r.obi,
      obi_5: r.obi_5,
      depth_ratio: r.depth_ratio,
      spread_pct: r.spread_pct,
      momentum_5: r.momentum_5,
      momentum_20: r.momentum_20,
      vol_ratio: r.vol_ratio,
      funding_rate: r.funding_rate,
      funding_premium: r.funding_premium,
      oi_change: r.oi_change,
      oi_divergence: r.oi_divergence,
      liq_count: r.liq_count,
      liq_spike: r.liq_spike,
      vwap_deviation: r.vwap_deviation,
      price_vs_vwap: r.price_vs_vwap,
      bb_position: r.bb_position,
      bb_squeeze: r.bb_squeeze,
    }));
  }

  // ============================================================
  // 聚合查询 (用于更高时间帧)
  // ============================================================

  /**
   * 聚合为更高时间帧的 OHLCV + Flow 指标
   */
  getAggregatedBars(startTime: number, endTime: number, intervalMinutes: number = 60): any[] {
    const startUs = startTime * 1000000;
    const endUs = endTime * 1000000;
    const intervalSec = intervalMinutes * 60;

    return this.query(`
      SELECT 
        (ts_us / 1000000 / ${intervalSec}) * ${intervalSec} as bucket_time,
        
        -- OHLCV
        FIRST(trade_last_price) as open,
        MAX(trade_last_price) as high,
        MIN(trade_last_price) as low,
        LAST(trade_last_price) as close,
        SUM(trade_volume) as volume,
        
        -- Flow 聚合
        SUM(taker_buy_volume) - SUM(taker_sell_volume) as cvd,
        AVG(taker_buy_ratio) as avg_buy_ratio,
        AVG(obi_l1) as avg_obi,
        AVG(spread) as avg_spread,
        
        -- 合约聚合
        LAST(funding_rate) as funding_rate,
        LAST(open_interest) as open_interest,
        MAX(open_interest) - MIN(open_interest) as oi_range,
        SUM(liq_count) as liq_count
        
      FROM '${this.parquetPath}'
      WHERE ts_us >= ${startUs} AND ts_us <= ${endUs} AND trade_last_price > 0
      GROUP BY bucket_time
      ORDER BY bucket_time
    `);
  }

  // ============================================================
  // 统计和工具
  // ============================================================

  async getStats(): Promise<{
    totalRecords: number;
    dbSizeMB: number;
    symbols: { symbol: string; count: number; oldest: string; newest: string }[];
  }> {
    const range = await this.getDataRange();
    
    let dbSizeMB = 0;
    if (this.parquetPath && fs.existsSync(this.parquetPath)) {
      dbSizeMB = fs.statSync(this.parquetPath).size / (1024 * 1024);
    }

    return {
      totalRecords: range.count,
      dbSizeMB,
      symbols: [{
        symbol: this.symbol,
        count: range.count,
        oldest: range.oldest ? new Date(range.oldest * 1000).toISOString().split('T')[0] : '',
        newest: range.newest ? new Date(range.newest * 1000).toISOString().split('T')[0] : '',
      }],
    };
  }

  close(): void {
    this.initialized = false;
    log.info('TardisDataService closed');
  }
}

// 导出单例
export const tardisDataService = TardisDataService.getInstance();
