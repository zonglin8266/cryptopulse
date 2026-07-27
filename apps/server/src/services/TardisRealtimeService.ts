/**
 * TardisRealtimeService - 实时数据流接收服务
 * 
 * 使用 tardis-dev 库接收交易所实时 WebSocket 数据:
 * - 标准化 trades, bookChanges, derivativeTickers
 * - 聚合为 1m Flow Bar
 * - 追加到 Parquet 文件
 * 
 * 参考: https://github.com/tardis-dev/tardis-node
 */

import { EventEmitter } from 'events';
import {
  streamNormalized,
  normalizeTrades,
  normalizeBookChanges,
  normalizeDerivativeTickers,
  normalizeLiquidations,
  type Trade,
  type BookChange,
  type DerivativeTicker,
  type Liquidation,
  type Disconnect,
} from 'tardis-dev';
import { log } from '../utils/logger.js';
import type { FlowBar } from './TardisDataService.js';

// tardis-dev 支持的合约交易所
type SupportedExchange = 
  | 'binance-futures' 
  | 'okex-swap' 
  | 'bybit' 
  | 'deribit' 
  | 'bitmex';

// ============================================================
// 类型定义
// ============================================================

export interface RealtimeConfig {
  exchange: string;           // 交易所 (binance-futures, okex-swap)
  symbols: string[];          // 交易对 (BTCUSDT, ETHUSDT)
  onFlowBar?: (bar: FlowBar) => void;  // 流数据回调
}

interface FlowBarAccumulator {
  time: number;               // 周期开始时间 (秒)
  close: number;
  vwap_num: number;           // VWAP 分子
  vwap_den: number;           // VWAP 分母
  volume: number;
  buy_volume: number;
  sell_volume: number;
  trade_count: number;
  l2_bid_volume: number;
  l2_ask_volume: number;
  spread_sum: number;
  spread_count: number;
  funding_rate: number;
  open_interest: number;
  liq_count: number;
}

// ============================================================
// TardisRealtimeService
// ============================================================

export class TardisRealtimeService extends EventEmitter {
  private static instance: TardisRealtimeService;
  private running = false;
  private abortController: AbortController | null = null;
  
  // 聚合状态 (每个 symbol)
  private accumulators: Map<string, FlowBarAccumulator> = new Map();
  private cumulativeCVD: Map<string, number> = new Map();
  
  // 配置
  private config: RealtimeConfig | null = null;
  
  private constructor() {
    super();
  }

  static getInstance(): TardisRealtimeService {
    if (!TardisRealtimeService.instance) {
      TardisRealtimeService.instance = new TardisRealtimeService();
    }
    return TardisRealtimeService.instance;
  }

  /**
   * 启动实时流
   */
  async start(config: RealtimeConfig): Promise<void> {
    if (this.running) {
      log.warn('[TardisRealtime] Already running');
      return;
    }

    this.config = config;
    this.running = true;
    this.abortController = new AbortController();

    log.info('┌─────────────────────────────────────────────────────────');
    log.info('│ 🔴 TardisRealtimeService Starting');
    log.info(`│ Exchange: ${config.exchange}`);
    log.info(`│ Symbols: ${config.symbols.join(', ')}`);
    log.info('└─────────────────────────────────────────────────────────');

    // 初始化累积器
    for (const symbol of config.symbols) {
      this.accumulators.set(symbol, this.createEmptyAccumulator(0));
      this.cumulativeCVD.set(symbol, 0);
    }

    // 启动流处理 (不等待，异步运行)
    this.processStream(config).catch(error => {
      log.error('[TardisRealtime] Stream error:', error);
      this.running = false;
    });
  }

  /**
   * 停止实时流
   */
  stop(): void {
    if (!this.running) return;

    this.running = false;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }

    log.info('[TardisRealtime] Stopped');
  }

  /**
   * 处理实时流
   */
  private async processStream(config: RealtimeConfig): Promise<void> {
    const exchange = config.exchange as SupportedExchange;
    const symbols = config.symbols;

    try {
      // 创建标准化流 - 同时订阅 trades, book, derivatives
      const messages = streamNormalized(
        {
          exchange,
          symbols,
          withDisconnectMessages: true,
        },
        normalizeTrades,
        normalizeBookChanges,
        normalizeDerivativeTickers
      );

      for await (const message of messages) {
        if (!this.running) break;

        if (message === undefined) {
          // 断线消息
          log.warn('[TardisRealtime] Disconnected, reconnecting...');
          continue;
        }

        this.handleMessage(message);
      }
    } catch (error: any) {
      if (error.name === 'AbortError') {
        log.info('[TardisRealtime] Stream aborted');
      } else {
        throw error;
      }
    }
  }

  /**
   * 处理单条消息
   */
  private handleMessage(message: Trade | BookChange | DerivativeTicker | Liquidation | Disconnect): void {
    // 忽略断线消息
    if (message.type === 'disconnect') {
      log.warn('[TardisRealtime] Disconnect event received');
      return;
    }
    
    const symbol = message.symbol;
    const timestamp = new Date(message.timestamp).getTime();
    const periodSec = Math.floor(timestamp / 60000) * 60; // 1分钟周期

    // 获取或创建累积器
    let acc = this.accumulators.get(symbol);
    if (!acc || acc.time !== periodSec) {
      // 新周期开始，先发出旧周期数据
      if (acc && acc.time > 0 && acc.trade_count > 0) {
        this.emitFlowBar(symbol, acc);
      }
      acc = this.createEmptyAccumulator(periodSec);
      this.accumulators.set(symbol, acc);
    }

    // 根据消息类型处理
    switch (message.type) {
      case 'trade':
        this.handleTrade(acc, message as any);
        break;
      case 'book_change':
        this.handleBookChange(acc, message as any);
        break;
      case 'derivative_ticker':
        this.handleDerivativeTicker(acc, message as any);
        break;
    }
  }

  /**
   * 处理成交
   */
  private handleTrade(acc: FlowBarAccumulator, trade: any): void {
    const price = trade.price;
    const amount = trade.amount;
    const side = trade.side; // 'buy' or 'sell'

    acc.close = price;
    acc.volume += amount;
    acc.trade_count++;

    // VWAP 累积
    acc.vwap_num += price * amount;
    acc.vwap_den += amount;

    // 买卖量
    if (side === 'buy') {
      acc.buy_volume += amount;
    } else {
      acc.sell_volume += amount;
    }
  }

  /**
   * 处理订单簿变化
   */
  private handleBookChange(acc: FlowBarAccumulator, change: any): void {
    // 累积 bid/ask 深度变化
    for (const bid of change.bids || []) {
      acc.l2_bid_volume += Math.abs(bid.amount);
    }
    for (const ask of change.asks || []) {
      acc.l2_ask_volume += Math.abs(ask.amount);
    }
  }

  /**
   * 处理衍生品行情
   */
  private handleDerivativeTicker(acc: FlowBarAccumulator, ticker: any): void {
    // 资金费率
    if (ticker.fundingRate !== undefined) {
      acc.funding_rate = ticker.fundingRate;
    }
    
    // 持仓量
    if (ticker.openInterest !== undefined) {
      acc.open_interest = ticker.openInterest;
    }

    // 价差
    if (ticker.bestBidPrice && ticker.bestAskPrice) {
      const spread = ticker.bestAskPrice - ticker.bestBidPrice;
      acc.spread_sum += spread;
      acc.spread_count++;
    }
  }

  /**
   * 发射完成的 FlowBar
   */
  private emitFlowBar(symbol: string, acc: FlowBarAccumulator): void {
    const cvd = acc.buy_volume - acc.sell_volume;
    const cumCVD = (this.cumulativeCVD.get(symbol) || 0) + cvd;
    this.cumulativeCVD.set(symbol, cumCVD);

    const flowBar: FlowBar = {
      time: acc.time,
      close: acc.close,
      vwap: acc.vwap_den > 0 ? acc.vwap_num / acc.vwap_den : acc.close,
      mid_price: acc.close, // 简化处理
      volume: acc.volume,
      buy_volume: acc.buy_volume,
      sell_volume: acc.sell_volume,
      trade_count: acc.trade_count,
      cvd,
      cvd_cumulative: cumCVD,
      taker_buy_ratio: acc.volume > 0 ? acc.buy_volume / acc.volume : 0.5,
      obi: this.calculateOBI(acc),
      l2_bid_volume: acc.l2_bid_volume,
      l2_ask_volume: acc.l2_ask_volume,
      spread: acc.spread_count > 0 ? acc.spread_sum / acc.spread_count : 0,
      funding_rate: acc.funding_rate,
      open_interest: acc.open_interest,
      liq_count: acc.liq_count,
    };

    // 回调
    if (this.config?.onFlowBar) {
      this.config.onFlowBar(flowBar);
    }

    // 发射事件
    this.emit('flowBar', symbol, flowBar);

    // 日志 (每分钟一条)
    log.debug(
      `[TardisRealtime] ${symbol} | ` +
      `close=${flowBar.close.toFixed(2)} | ` +
      `cvd=${cvd >= 0 ? '+' : ''}${cvd.toFixed(2)} | ` +
      `trades=${acc.trade_count}`
    );
  }

  /**
   * 计算 OBI (Order Book Imbalance)
   */
  private calculateOBI(acc: FlowBarAccumulator): number {
    const total = acc.l2_bid_volume + acc.l2_ask_volume;
    if (total === 0) return 0;
    return (acc.l2_bid_volume - acc.l2_ask_volume) / total;
  }

  /**
   * 创建空累积器
   */
  private createEmptyAccumulator(time: number): FlowBarAccumulator {
    return {
      time,
      close: 0,
      vwap_num: 0,
      vwap_den: 0,
      volume: 0,
      buy_volume: 0,
      sell_volume: 0,
      trade_count: 0,
      l2_bid_volume: 0,
      l2_ask_volume: 0,
      spread_sum: 0,
      spread_count: 0,
      funding_rate: 0,
      open_interest: 0,
      liq_count: 0,
    };
  }

  /**
   * 获取状态
   */
  getStatus(): { running: boolean; symbols: string[] } {
    return {
      running: this.running,
      symbols: this.config?.symbols || [],
    };
  }
}

// 导出单例
export const tardisRealtimeService = TardisRealtimeService.getInstance();
