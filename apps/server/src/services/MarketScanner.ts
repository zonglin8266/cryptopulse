/**
 * MarketScanner - 全市场实时扫描服务
 * 
 * 功能:
 * - 订阅 OKX WS 监听所有合约币种
 * - 实时检测价格/成交量异动
 * - 维护候选币池 (短期缓存)
 * - 发布异动事件供下游消费
 */

import { WebsocketClient, RestClient } from 'okx-api';
import { log } from '../utils/logger.js';
import { EventEmitter } from 'events';
import Denque from 'denque';

// ============================================================
// 类型定义
// ============================================================
export interface SymbolTicker {
  symbol: string;        // 如 'BTC-USDT-SWAP'
  price: number;
  priceChange1m: number; // 1分钟价格变化百分比
  priceChange5m: number; // 5分钟价格变化百分比
  volume24h: number;
  volumeSpike: number;   // 成交量相对均值倍数
  fundingRate: number;   // 资金费率
  openInterest: number;  // 持仓量
  timestamp: number;
}

export interface AnomalyEvent {
  type: 'price_spike' | 'volume_spike' | 'funding_extreme' | 'oi_change';
  symbol: string;
  value: number;
  threshold: number;
  timestamp: number;
  data: any;
}

interface PricePoint {
  price: number;
  volume: number;
  timestamp: number;
}

// ============================================================
// 配置
// ============================================================
const CONFIG = {
  // 异动阈值 (降低以增加触发机会，用户策略会做二次筛选)
  priceSpike1m: 0.3,      // 1分钟价格变化 ≥0.3% (原 0.8%)
  priceSpike5m: 0.8,      // 5分钟价格变化 ≥0.8% (原 1.5%)
  volumeSpike: 2.0,       // 成交量 ≥ 均值2倍 (原 3倍)
  fundingExtreme: 0.03,   // 资金费率 ≥0.03% (原 0.05%)
  oiChange: 3.0,          // 持仓量变化 ≥3% (原 5%)
  
  // 历史窗口
  historyWindow1m: 60,    // 1分钟历史点数
  historyWindow5m: 5,     // 5分钟历史点数
  volumeWindow: 20,       // 成交量均值窗口
  
  // 候选池
  maxCandidates: 50,      // 最大候选币数
  candidateTTL: 5 * 60 * 1000, // 候选有效期 5分钟
  
  // 扫描间隔
  scanInterval: 1000,     // 1秒扫描一次
};

// 默认热门合约列表 (备用，实际会动态获取)
const DEFAULT_PERPETUALS = [
  'BTC-USDT-SWAP', 'ETH-USDT-SWAP', 'SOL-USDT-SWAP', 'XRP-USDT-SWAP',
  'DOGE-USDT-SWAP', 'PEPE-USDT-SWAP', 'WIF-USDT-SWAP', 'AVAX-USDT-SWAP',
  'LINK-USDT-SWAP', 'ADA-USDT-SWAP', 'MATIC-USDT-SWAP', 'DOT-USDT-SWAP',
  'UNI-USDT-SWAP', 'ATOM-USDT-SWAP', 'LTC-USDT-SWAP', 'BCH-USDT-SWAP',
  'NEAR-USDT-SWAP', 'APT-USDT-SWAP', 'ARB-USDT-SWAP', 'OP-USDT-SWAP',
];

// ============================================================
// MarketScanner
// ============================================================
class MarketScanner extends EventEmitter {
  private ws: WebsocketClient | null = null;
  private rest: RestClient | null = null;
  private running = false;
  private scanTimer: NodeJS.Timeout | null = null;
  
  // 动态获取的合约列表
  private perpetuals: string[] = [];
  
  // 每个币种的价格历史 (用于计算变化)
  private priceHistory: Map<string, Denque<PricePoint>> = new Map();
  
  // 当前 Ticker 数据
  private tickers: Map<string, SymbolTicker> = new Map();
  
  // 候选池
  private candidates: Map<string, { ticker: SymbolTicker; expireAt: number }> = new Map();
  
  // 成交量排序 (用于重要性筛选)
  private volumeRank: Map<string, number> = new Map();
  
  // 统计
  private stats = {
    ticksReceived: 0,
    anomaliesDetected: 0,
    lastScanTime: 0,
  };

  constructor() {
    super();
    log.info('[MarketScanner] Initialized');
  }

  // ============================================================
  // 启动/停止
  // ============================================================
  async start(): Promise<void> {
    if (this.running) {
      log.warn('[MarketScanner] Already running');
      return;
    }

    this.running = true;
    log.info('[MarketScanner] Starting...');

    // 1. 动态获取所有 USDT 永续合约
    await this.fetchAllPerpetuals();
    
    log.info(`[MarketScanner] Scanning ${this.perpetuals.length} symbols`);

    // 2. 初始化价格历史
    for (const symbol of this.perpetuals) {
      this.priceHistory.set(symbol, new Denque<PricePoint>());
    }

    // 3. 连接 OKX WebSocket
    this.ws = new WebsocketClient();
    
    this.ws.on('update', (data: any) => {
      this.handleWsMessage(data);
    });

    this.ws.on('error', (error: any) => {
      log.error('[MarketScanner] WS error:', String(error));
    });

    this.ws.on('close', () => {
      log.warn('[MarketScanner] WS closed, reconnecting...');
      if (this.running) {
        setTimeout(() => this.reconnect(), 5000);
      }
    });

    // 4. 订阅所有币种的 ticker
    for (const symbol of this.perpetuals) {
      this.ws.subscribe({
        channel: 'tickers',
        instId: symbol,
      });
    }

    // 5. 启动扫描定时器
    this.scanTimer = setInterval(() => this.scan(), CONFIG.scanInterval);

    // 6. 每小时刷新一次币种列表
    setInterval(() => this.refreshPerpetuals(), 60 * 60 * 1000);

    log.info('[MarketScanner] Started successfully');
  }

  /**
   * 动态获取所有 USDT 永续合约
   */
  private async fetchAllPerpetuals(): Promise<void> {
    try {
      this.rest = new RestClient();
      
      // 获取所有永续合约
      const instruments = await this.rest.getInstruments({
        instType: 'SWAP',
      });

      if (!instruments || !Array.isArray(instruments)) {
        log.warn('[MarketScanner] Failed to fetch instruments, using defaults');
        this.perpetuals = [...DEFAULT_PERPETUALS];
        return;
      }

      // 筛选 USDT 计价的合约
      const usdtSwaps = instruments.filter((inst: any) => 
        inst.instId?.endsWith('-USDT-SWAP') && 
        inst.state === 'live'
      );

      log.info(`[MarketScanner] Found ${usdtSwaps.length} USDT perpetuals`);

      // 获取所有币种的24小时成交量用于排序
      const tickers24h = await this.rest.getTickers({ instType: 'SWAP' });
      
      if (tickers24h && Array.isArray(tickers24h)) {
        // 构建成交量排名
        const volumeData: { instId: string; volume: number }[] = [];
        for (const t of tickers24h) {
          if (t.instId?.endsWith('-USDT-SWAP')) {
            volumeData.push({
              instId: t.instId,
              volume: parseFloat(t.volCcy24h) || 0, // USDT 计价成交量
            });
          }
        }

        // 按成交量排序
        volumeData.sort((a, b) => b.volume - a.volume);

        // 取前 100 个成交量最大的
        this.perpetuals = volumeData.slice(0, 100).map(v => v.instId);

        // 保存成交量排名
        volumeData.forEach((v, i) => {
          this.volumeRank.set(v.instId, i + 1);
        });

        log.info(`[MarketScanner] Top 5 by volume: ${this.perpetuals.slice(0, 5).join(', ')}`);
      } else {
        // 备用：使用所有币种
        this.perpetuals = usdtSwaps.map((inst: any) => inst.instId).slice(0, 100);
      }

    } catch (error: unknown) {
      log.error('[MarketScanner] Fetch perpetuals failed:', String(error));
      this.perpetuals = [...DEFAULT_PERPETUALS];
    }
  }

  /**
   * 定时刷新币种列表 (发现新上线的币种)
   */
  private async refreshPerpetuals(): Promise<void> {
    if (!this.running) return;

    try {
      const oldCount = this.perpetuals.length;
      await this.fetchAllPerpetuals();

      // 订阅新币种
      if (this.ws && this.perpetuals.length > oldCount) {
        const newSymbols = this.perpetuals.slice(oldCount);
        for (const symbol of newSymbols) {
          this.priceHistory.set(symbol, new Denque<PricePoint>());
          this.ws.subscribe({
            channel: 'tickers',
            instId: symbol,
          });
        }
        log.info(`[MarketScanner] Added ${newSymbols.length} new symbols`);
      }
    } catch (error: unknown) {
      log.error('[MarketScanner] Refresh perpetuals failed:', String(error));
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    log.info('[MarketScanner] Stopped');
  }

  private reconnect(): void {
    if (!this.running) return;
    
    this.ws = new WebsocketClient();
    
    for (const symbol of this.perpetuals) {
      this.ws.subscribe({
        channel: 'tickers',
        instId: symbol,
      });
    }
  }

  // ============================================================
  // WebSocket 消息处理
  // ============================================================
  private handleWsMessage(data: any): void {
    if (!data.arg || data.arg.channel !== 'tickers') return;
    if (!data.data || !Array.isArray(data.data)) return;

    for (const tickerData of data.data) {
      this.processTicker(tickerData);
    }
  }

  private processTicker(data: any): void {
    const symbol = data.instId as string;
    if (!symbol || !this.perpetuals.includes(symbol)) return;

    this.stats.ticksReceived++;

    const now = Date.now();
    const price = parseFloat(data.last);
    const volume24h = parseFloat(data.vol24h) || 0;
    const fundingRate = parseFloat(data.fundingRate) || 0;
    const openInterest = parseFloat(data.oi) || 0;

    // 更新价格历史
    const history = this.priceHistory.get(symbol)!;
    history.push({ price, volume: volume24h, timestamp: now });
    
    // 保持窗口大小
    while (history.length > CONFIG.historyWindow1m * 60) {
      history.shift();
    }

    // 计算价格变化
    const priceChange1m = this.calculatePriceChange(history, 60);
    const priceChange5m = this.calculatePriceChange(history, 300);

    // 计算成交量飙升
    const volumeSpike = this.calculateVolumeSpike(history);

    // 构建 Ticker
    const ticker: SymbolTicker = {
      symbol,
      price,
      priceChange1m,
      priceChange5m,
      volume24h,
      volumeSpike,
      fundingRate,
      openInterest,
      timestamp: now,
    };

    this.tickers.set(symbol, ticker);
  }

  private calculatePriceChange(history: Denque<PricePoint>, seconds: number): number {
    if (history.length < 2) return 0;
    
    const now = Date.now();
    const cutoff = now - seconds * 1000;
    
    // 找到最早的点
    let oldPrice = history.peekFront()?.price || 0;
    for (let i = 0; i < history.length; i++) {
      const point = history.peekAt(i);
      if (point && point.timestamp >= cutoff) {
        oldPrice = point.price;
        break;
      }
    }
    
    const currentPrice = history.peekBack()?.price || 0;
    if (oldPrice === 0) return 0;
    
    return ((currentPrice - oldPrice) / oldPrice) * 100;
  }

  private calculateVolumeSpike(history: Denque<PricePoint>): number {
    if (history.length < CONFIG.volumeWindow) return 1;
    
    // 计算最近窗口的平均成交量
    let sum = 0;
    const arr = history.toArray();
    const recent = arr.slice(-CONFIG.volumeWindow);
    
    for (const point of recent) {
      sum += point.volume;
    }
    
    const avg = sum / recent.length;
    const current = arr[arr.length - 1]?.volume || 0;
    
    return avg > 0 ? current / avg : 1;
  }

  // ============================================================
  // 扫描异动
  // ============================================================
  private scan(): void {
    const now = Date.now();
    this.stats.lastScanTime = now;

    // 清理过期候选
    for (const [symbol, candidate] of this.candidates.entries()) {
      if (candidate.expireAt < now) {
        this.candidates.delete(symbol);
      }
    }

    // 检测异动
    for (const [symbol, ticker] of this.tickers.entries()) {
      // 价格异动 (1分钟)
      if (Math.abs(ticker.priceChange1m) >= CONFIG.priceSpike1m) {
        this.emitAnomaly({
          type: 'price_spike',
          symbol,
          value: ticker.priceChange1m,
          threshold: CONFIG.priceSpike1m,
          timestamp: now,
          data: ticker,
        });
        this.addCandidate(ticker);
      }

      // 价格异动 (5分钟)
      if (Math.abs(ticker.priceChange5m) >= CONFIG.priceSpike5m) {
        this.emitAnomaly({
          type: 'price_spike',
          symbol,
          value: ticker.priceChange5m,
          threshold: CONFIG.priceSpike5m,
          timestamp: now,
          data: ticker,
        });
        this.addCandidate(ticker);
      }

      // 成交量飙升
      if (ticker.volumeSpike >= CONFIG.volumeSpike) {
        this.emitAnomaly({
          type: 'volume_spike',
          symbol,
          value: ticker.volumeSpike,
          threshold: CONFIG.volumeSpike,
          timestamp: now,
          data: ticker,
        });
        this.addCandidate(ticker);
      }

      // 资金费率极端
      if (Math.abs(ticker.fundingRate) >= CONFIG.fundingExtreme) {
        this.emitAnomaly({
          type: 'funding_extreme',
          symbol,
          value: ticker.fundingRate,
          threshold: CONFIG.fundingExtreme,
          timestamp: now,
          data: ticker,
        });
        this.addCandidate(ticker);
      }
    }
  }

  private emitAnomaly(event: AnomalyEvent): void {
    this.stats.anomaliesDetected++;
    this.emit('anomaly', event);
    
    log.debug(
      `[MarketScanner] Anomaly: ${event.type} on ${event.symbol} | ` +
      `value=${event.value.toFixed(2)} threshold=${event.threshold}`
    );
  }

  private addCandidate(ticker: SymbolTicker): void {
    // 限制候选池大小
    if (this.candidates.size >= CONFIG.maxCandidates) {
      // 移除最旧的
      const oldest = Array.from(this.candidates.entries())
        .sort((a, b) => a[1].expireAt - b[1].expireAt)[0];
      if (oldest) {
        this.candidates.delete(oldest[0]);
      }
    }

    this.candidates.set(ticker.symbol, {
      ticker,
      expireAt: Date.now() + CONFIG.candidateTTL,
    });

    this.emit('candidate', ticker);
  }

  // ============================================================
  // 公共接口
  // ============================================================
  getCandidates(): SymbolTicker[] {
    const now = Date.now();
    return Array.from(this.candidates.values())
      .filter(c => c.expireAt > now)
      .map(c => c.ticker)
      .sort((a, b) => {
        // 按异动强度排序
        const scoreA = Math.abs(a.priceChange1m) + a.volumeSpike;
        const scoreB = Math.abs(b.priceChange1m) + b.volumeSpike;
        return scoreB - scoreA;
      });
  }

  getTicker(symbol: string): SymbolTicker | null {
    return this.tickers.get(symbol) || null;
  }

  getAllTickers(): SymbolTicker[] {
    return Array.from(this.tickers.values());
  }

  getStats(): {
    running: boolean;
    symbols: number;
    ticksReceived: number;
    anomaliesDetected: number;
    candidates: number;
    lastScanTime: number;
  } {
    return {
      running: this.running,
      symbols: this.perpetuals.length,
      ticksReceived: this.stats.ticksReceived,
      anomaliesDetected: this.stats.anomaliesDetected,
      candidates: this.candidates.size,
      lastScanTime: this.stats.lastScanTime,
    };
  }

  /**
   * 获取成交量排名
   */
  getVolumeRank(symbol: string): number {
    return this.volumeRank.get(symbol) || 999;
  }

  /**
   * 获取所有监控的币种
   */
  getAllSymbols(): string[] {
    return [...this.perpetuals];
  }

  isRunning(): boolean {
    return this.running;
  }
}

export const marketScanner = new MarketScanner();
