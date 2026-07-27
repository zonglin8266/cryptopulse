/**
 * FuturesExecutor - 合约交易执行服务
 * 
 * 功能:
 * - 封装 OKX 合约 API
 * - 开仓 / 平仓
 * - OCO 订单 (止盈止损)
 * - 追踪止损
 */

import ccxt, { Exchange, Order } from 'ccxt';
import { log } from '../utils/logger.js';
import { EventEmitter } from 'events';

// ============================================================
// 类型定义
// ============================================================
export interface OpenPositionParams {
  symbol: string;        // 如 'BTC-USDT-SWAP' -> 'BTC/USDT:USDT'
  side: 'LONG' | 'SHORT';
  quantity: number;
  leverage: number;
  stopLoss?: number;
  takeProfit?: number;
}

export interface ClosePositionParams {
  symbol: string;
  side: 'LONG' | 'SHORT';
  quantity: number;
  reason?: string;
}

export interface TrailingStopParams {
  symbol: string;
  side: 'LONG' | 'SHORT';
  triggerPrice: number;  // 触发价 (追踪起始)
  callbackRate: number;  // 回调比例 (0.01 = 1%)
}

export interface PositionInfo {
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  markPrice: number;
  quantity: number;
  unrealizedPnl: number;
  leverage: number;
  marginMode: 'cross' | 'isolated';
}

export interface OrderResult {
  success: boolean;
  orderId?: string;
  error?: string;
  data?: any;
}

// ============================================================
// FuturesExecutor
// ============================================================
class FuturesExecutor extends EventEmitter {
  private exchange: Exchange | null = null;
  private connected = false;
  private testMode = true; // 默认测试模式

  constructor() {
    super();
    log.info('[FuturesExecutor] Initialized (test mode)');
  }

  // ============================================================
  // 连接交易所
  // ============================================================
  async connect(apiKey: string, apiSecret: string, passphrase?: string): Promise<boolean> {
    try {
      log.info('[FuturesExecutor] Connecting to OKX...');
      
      this.exchange = new ccxt.okx({
        apiKey,
        secret: apiSecret,
        password: passphrase,
        enableRateLimit: true,
        options: {
          defaultType: 'swap',
          sandboxMode: this.testMode,
        },
      });

      // 测试连接
      const balance = await this.exchange.fetchBalance({ type: 'swap' });
      log.info(`[FuturesExecutor] Connected, USDT balance: ${balance?.USDT?.free || 0}`);
      
      this.connected = true;
      return true;
    } catch (error: any) {
      log.error('[FuturesExecutor] Connection failed:', error.message);
      this.connected = false;
      return false;
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  setTestMode(enabled: boolean): void {
    this.testMode = enabled;
    log.info(`[FuturesExecutor] Test mode: ${enabled}`);
  }

  // ============================================================
  // 开仓
  // ============================================================
  async openPosition(params: OpenPositionParams): Promise<OrderResult> {
    if (!this.connected || !this.exchange) {
      // 测试模式: 模拟成功
      if (this.testMode) {
        return this.mockOpenPosition(params);
      }
      return { success: false, error: 'Not connected' };
    }

    try {
      const { symbol, side, quantity, leverage, stopLoss, takeProfit } = params;
      const ccxtSymbol = this.toCcxtSymbol(symbol);

      // 设置杠杆
      await this.exchange.setLeverage(leverage, ccxtSymbol);

      // 开仓
      const orderSide = side === 'LONG' ? 'buy' : 'sell';
      const order = await this.exchange.createMarketOrder(
        ccxtSymbol,
        orderSide,
        quantity,
        undefined,
        { reduceOnly: false }
      );

      log.info(`[FuturesExecutor] Opened ${side} position: ${symbol} | Qty: ${quantity} | OrderId: ${order.id}`);

      // 设置止盈止损
      if (stopLoss || takeProfit) {
        await this.setOcoOrder(symbol, side, quantity, stopLoss, takeProfit);
      }

      this.emit('position_opened', {
        symbol,
        side,
        quantity,
        orderId: order.id,
        price: order.average || order.price,
      });

      return {
        success: true,
        orderId: order.id,
        data: order,
      };
    } catch (error: any) {
      log.error(`[FuturesExecutor] Open position failed: ${error.message}`);
      return { success: false, error: error.message };
    }
  }

  // ============================================================
  // 平仓
  // ============================================================
  async closePosition(params: ClosePositionParams): Promise<OrderResult> {
    if (!this.connected || !this.exchange) {
      if (this.testMode) {
        return this.mockClosePosition(params);
      }
      return { success: false, error: 'Not connected' };
    }

    try {
      const { symbol, side, quantity, reason } = params;
      const ccxtSymbol = this.toCcxtSymbol(symbol);

      // 平仓 (反向开单)
      const orderSide = side === 'LONG' ? 'sell' : 'buy';
      const order = await this.exchange.createMarketOrder(
        ccxtSymbol,
        orderSide,
        quantity,
        undefined,
        { reduceOnly: true }
      );

      log.info(`[FuturesExecutor] Closed ${side} position: ${symbol} | Qty: ${quantity} | Reason: ${reason}`);

      this.emit('position_closed', {
        symbol,
        side,
        quantity,
        orderId: order.id,
        reason,
        price: order.average || order.price,
      });

      return {
        success: true,
        orderId: order.id,
        data: order,
      };
    } catch (error: any) {
      log.error(`[FuturesExecutor] Close position failed: ${error.message}`);
      return { success: false, error: error.message };
    }
  }

  // ============================================================
  // OCO 订单 (止盈止损)
  // ============================================================
  async setOcoOrder(
    symbol: string,
    side: 'LONG' | 'SHORT',
    quantity: number,
    stopLoss?: number,
    takeProfit?: number
  ): Promise<OrderResult[]> {
    if (!this.connected || !this.exchange) {
      return [{ success: false, error: 'Not connected' }];
    }

    const results: OrderResult[] = [];
    const ccxtSymbol = this.toCcxtSymbol(symbol);
    const closeSide = side === 'LONG' ? 'sell' : 'buy';

    try {
      // 止损单
      if (stopLoss) {
        const slOrder = await this.exchange.createOrder(
          ccxtSymbol,
          'stop_market',
          closeSide,
          quantity,
          undefined,
          {
            stopPrice: stopLoss,
            reduceOnly: true,
          }
        );
        results.push({ success: true, orderId: slOrder.id, data: slOrder });
        log.info(`[FuturesExecutor] Set SL: ${symbol} @ ${stopLoss}`);
      }

      // 止盈单
      if (takeProfit) {
        const tpOrder = await this.exchange.createOrder(
          ccxtSymbol,
          'take_profit_market',
          closeSide,
          quantity,
          undefined,
          {
            stopPrice: takeProfit,
            reduceOnly: true,
          }
        );
        results.push({ success: true, orderId: tpOrder.id, data: tpOrder });
        log.info(`[FuturesExecutor] Set TP: ${symbol} @ ${takeProfit}`);
      }

      return results;
    } catch (error: any) {
      log.error(`[FuturesExecutor] OCO order failed: ${error.message}`);
      return [{ success: false, error: error.message }];
    }
  }

  // ============================================================
  // 追踪止损
  // ============================================================
  async setTrailingStop(params: TrailingStopParams): Promise<OrderResult> {
    if (!this.connected || !this.exchange) {
      return { success: false, error: 'Not connected' };
    }

    try {
      const { symbol, side, triggerPrice, callbackRate } = params;
      const ccxtSymbol = this.toCcxtSymbol(symbol);
      const closeSide = side === 'LONG' ? 'sell' : 'buy';

      // OKX 追踪止损
      const order = await this.exchange.createOrder(
        ccxtSymbol,
        'trailing_stop_market',
        closeSide,
        undefined, // 全部持仓
        undefined,
        {
          activationPrice: triggerPrice,
          callbackRate: callbackRate * 100, // 转为百分比
          reduceOnly: true,
        }
      );

      log.info(`[FuturesExecutor] Set trailing stop: ${symbol} | Trigger: ${triggerPrice} | Callback: ${callbackRate * 100}%`);

      return { success: true, orderId: order.id, data: order };
    } catch (error: any) {
      log.error(`[FuturesExecutor] Trailing stop failed: ${error.message}`);
      return { success: false, error: error.message };
    }
  }

  // ============================================================
  // 查询持仓
  // ============================================================
  async getPositions(symbol?: string): Promise<PositionInfo[]> {
    if (!this.connected || !this.exchange) {
      return [];
    }

    try {
      const ccxtSymbol = symbol ? this.toCcxtSymbol(symbol) : undefined;
      const positions = await this.exchange.fetchPositions(ccxtSymbol ? [ccxtSymbol] : undefined);

      return positions
        .filter((p: any) => parseFloat(p.contracts) > 0)
        .map((p: any) => ({
          symbol: this.fromCcxtSymbol(p.symbol),
          side: p.side === 'long' ? 'LONG' : 'SHORT',
          entryPrice: parseFloat(p.entryPrice),
          markPrice: parseFloat(p.markPrice),
          quantity: parseFloat(p.contracts),
          unrealizedPnl: parseFloat(p.unrealizedPnl),
          leverage: parseInt(p.leverage),
          marginMode: p.marginMode as 'cross' | 'isolated',
        }));
    } catch (error: any) {
      log.error(`[FuturesExecutor] Get positions failed: ${error.message}`);
      return [];
    }
  }

  // ============================================================
  // 查询余额
  // ============================================================
  async getBalance(): Promise<{ total: number; free: number; used: number }> {
    if (!this.connected || !this.exchange) {
      return { total: 0, free: 0, used: 0 };
    }

    try {
      const balance = await this.exchange.fetchBalance({ type: 'swap' });
      const usdt = balance?.USDT || {};
      return {
        total: usdt.total || 0,
        free: usdt.free || 0,
        used: usdt.used || 0,
      };
    } catch (error: any) {
      log.error(`[FuturesExecutor] Get balance failed: ${error.message}`);
      return { total: 0, free: 0, used: 0 };
    }
  }

  // ============================================================
  // 取消订单
  // ============================================================
  async cancelOrder(orderId: string, symbol: string): Promise<OrderResult> {
    if (!this.connected || !this.exchange) {
      return { success: false, error: 'Not connected' };
    }

    try {
      const ccxtSymbol = this.toCcxtSymbol(symbol);
      await this.exchange.cancelOrder(orderId, ccxtSymbol);
      log.info(`[FuturesExecutor] Cancelled order: ${orderId}`);
      return { success: true, orderId };
    } catch (error: any) {
      log.error(`[FuturesExecutor] Cancel order failed: ${error.message}`);
      return { success: false, error: error.message };
    }
  }

  // ============================================================
  // 取消所有挂单
  // ============================================================
  async cancelAllOrders(symbol: string): Promise<OrderResult> {
    if (!this.connected || !this.exchange) {
      return { success: false, error: 'Not connected' };
    }

    try {
      const ccxtSymbol = this.toCcxtSymbol(symbol);
      await this.exchange.cancelAllOrders(ccxtSymbol);
      log.info(`[FuturesExecutor] Cancelled all orders for ${symbol}`);
      return { success: true };
    } catch (error: any) {
      log.error(`[FuturesExecutor] Cancel all orders failed: ${error.message}`);
      return { success: false, error: error.message };
    }
  }

  // ============================================================
  // 辅助方法
  // ============================================================
  private toCcxtSymbol(symbol: string): string {
    // 'BTC-USDT-SWAP' -> 'BTC/USDT:USDT'
    if (symbol.includes('-SWAP')) {
      const base = symbol.replace('-USDT-SWAP', '');
      return `${base}/USDT:USDT`;
    }
    return symbol;
  }

  private fromCcxtSymbol(symbol: string): string {
    // 'BTC/USDT:USDT' -> 'BTC-USDT-SWAP'
    if (symbol.includes('/USDT:USDT')) {
      const base = symbol.split('/')[0];
      return `${base}-USDT-SWAP`;
    }
    return symbol;
  }

  // ============================================================
  // 模拟方法 (测试模式)
  // ============================================================
  private mockOpenPosition(params: OpenPositionParams): OrderResult {
    const orderId = `mock_${Date.now()}`;
    log.info(`[FuturesExecutor] [MOCK] Opened ${params.side}: ${params.symbol} | Qty: ${params.quantity}`);
    
    this.emit('position_opened', {
      symbol: params.symbol,
      side: params.side,
      quantity: params.quantity,
      orderId,
      price: 0, // Mock
    });

    return { success: true, orderId };
  }

  private mockClosePosition(params: ClosePositionParams): OrderResult {
    const orderId = `mock_${Date.now()}`;
    log.info(`[FuturesExecutor] [MOCK] Closed ${params.side}: ${params.symbol} | Reason: ${params.reason}`);
    
    this.emit('position_closed', {
      symbol: params.symbol,
      side: params.side,
      quantity: params.quantity,
      orderId,
      reason: params.reason,
      price: 0, // Mock
    });

    return { success: true, orderId };
  }
}

export const futuresExecutor = new FuturesExecutor();
