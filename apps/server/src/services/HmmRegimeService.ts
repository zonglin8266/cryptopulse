/**
 * HmmRegimeService - HMM 行情识别服务集成
 * 
 * 调用 Python FastAPI 服务获取 HMM 行情状态
 * 提供比传统指标方法更敏感的行情识别
 */

import { log } from '../utils/logger.js';
import { type MarketRegime, MARKET_REGIMES } from '../config/strategy.js';

// Python HMM 服务配置
const HMM_SERVICE_URL = process.env.HMM_SERVICE_URL || 'http://localhost:3010';

// HMM 行情类型定义 (v2.0)
export type HmmRegimeType = 
  | 'Quiet'          // 静默/吸筹
  | 'Range'          // 区间震荡
  | 'Trend Build'    // 趋势构建
  | 'Strong Trend'   // 强趋势
  | 'Choppy'         // 混乱震荡
  | 'Exhaustion'     // 力竭/加速
  | 'Unknown';

// HMM 到传统行情映射 (v4.0: 简化为3种)
const HMM_TO_MARKET_REGIME: Record<HmmRegimeType, MarketRegime> = {
  'Quiet': MARKET_REGIMES.SIDEWAYS,
  'Range': MARKET_REGIMES.SIDEWAYS,
  'Trend Build': MARKET_REGIMES.SIDEWAYS,  // v4.0: 趋势构建归为震荡
  'Strong Trend': MARKET_REGIMES.BULLISH,  // 方向由 direction 字段决定
  'Choppy': MARKET_REGIMES.SIDEWAYS,       // v4.0: 不再使用 VOLATILE
  'Exhaustion': MARKET_REGIMES.SIDEWAYS,   // v4.0: 不再使用 VOLATILE
  'Unknown': MARKET_REGIMES.SIDEWAYS,
};

// 中文名称映射
export const HMM_REGIME_CN: Record<HmmRegimeType, string> = {
  'Quiet': '静默/吸筹',
  'Range': '区间震荡',
  'Trend Build': '趋势构建',
  'Strong Trend': '强趋势',
  'Choppy': '混乱震荡',
  'Exhaustion': '力竭/加速',
  'Unknown': '未知',
};

// 颜色映射
export const HMM_REGIME_COLORS: Record<HmmRegimeType, string> = {
  'Quiet': '#94A3B8',        // 灰色 (观望)
  'Range': '#64748B',        // 深灰 (高抛低吸)
  'Trend Build': '#3B82F6',  // 蓝色 (关注)
  'Strong Trend': '#22C55E', // 绿色 (顺势)
  'Choppy': '#F59E0B',       // 橙色 (避险)
  'Exhaustion': '#EF4444',   // 红色 (反转预警)
  'Unknown': '#64748B',
};

// API 响应类型
export interface HmmRegimeResponse {
  regime: HmmRegimeType;
  regime_cn: string;
  confidence: number;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  timestamp: number;
  color: string;
  features: {
    atr_norm: number;
    adx: number;
    rsi: number;
    bb_width: number;
    ema_ratio: number;
    macd_hist: number;
    log_ret: number;
    volume_zscore: number;
  };
}

export interface HmmHealthResponse {
  status: string;
  model_loaded: boolean;
  last_update: string | null;
  cache_size: number;
}

export interface HmmRegimeHistoryItem {
  timestamp: number;
  regime: HmmRegimeType;
  regime_cn: string;
  direction: string;
  confidence: number;
}

/**
 * HMM 行情服务类
 */
export class HmmRegimeService {
  private static instance: HmmRegimeService;
  private isAvailable = false;
  private lastCheck = 0;
  private checkInterval = 30000; // 30秒检查一次可用性
  private currentRegime: HmmRegimeResponse | null = null;
  private updateInterval: NodeJS.Timeout | null = null;

  private constructor() {
    log.info('┌─────────────────────────────────────────');
    log.info('│ 🧠 HmmRegimeService Initialized');
    log.info(`│ Service URL: ${HMM_SERVICE_URL}`);
    log.info('└─────────────────────────────────────────');
  }

  static getInstance(): HmmRegimeService {
    if (!HmmRegimeService.instance) {
      HmmRegimeService.instance = new HmmRegimeService();
    }
    return HmmRegimeService.instance;
  }

  /**
   * 检查 HMM 服务是否可用
   */
  async checkHealth(): Promise<boolean> {
    try {
      const response = await fetch(`${HMM_SERVICE_URL}/api/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) {
        this.isAvailable = false;
        return false;
      }

      const data = await response.json() as HmmHealthResponse;
      this.isAvailable = data.model_loaded && data.status === 'ok';
      this.lastCheck = Date.now();

      log.debug(`HMM Service health: ${this.isAvailable ? '✅' : '❌'} (model_loaded: ${data.model_loaded})`);
      return this.isAvailable;
    } catch (error) {
      this.isAvailable = false;
      log.debug(`HMM Service unavailable: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * 获取当前 HMM 行情
   */
  async getCurrentRegime(symbol: string = 'BTC-USDT-SWAP'): Promise<HmmRegimeResponse | null> {
    // 检查服务可用性
    if (Date.now() - this.lastCheck > this.checkInterval) {
      await this.checkHealth();
    }

    if (!this.isAvailable) {
      return null;
    }

    try {
      const response = await fetch(
        `${HMM_SERVICE_URL}/api/regime/current?symbol=${encodeURIComponent(symbol)}`,
        {
          method: 'GET',
          signal: AbortSignal.timeout(30000), // 增加到 30 秒，HMM 计算 Hurst 较慢
        }
      );

      if (!response.ok) {
        log.warn(`HMM API error: ${response.status}`);
        return null;
      }

      const data = await response.json() as HmmRegimeResponse;
      this.currentRegime = data;
      return data;
    } catch (error) {
      log.error(`Failed to get HMM regime: ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * 获取行情历史
   */
  async getRegimeHistory(
    symbol: string = 'BTC-USDT-SWAP',
    limit: number = 100
  ): Promise<HmmRegimeHistoryItem[]> {
    if (!this.isAvailable) {
      return [];
    }

    try {
      const response = await fetch(
        `${HMM_SERVICE_URL}/api/regime/history?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
        {
          method: 'GET',
          signal: AbortSignal.timeout(10000),
        }
      );

      if (!response.ok) {
        return [];
      }

      return await response.json() as HmmRegimeHistoryItem[];
    } catch (error) {
      log.error(`Failed to get HMM history: ${(error as Error).message}`);
      return [];
    }
  }

  /**
   * 将 HMM 行情转换为传统 MarketRegime
   */
  convertToMarketRegime(hmmRegime: HmmRegimeResponse): MarketRegime {
    const baseRegime = HMM_TO_MARKET_REGIME[hmmRegime.regime] || MARKET_REGIMES.SIDEWAYS;

    // Strong Trend 和 Trend Build 根据方向决定是 BULLISH 还是 BEARISH
    if (hmmRegime.regime === 'Strong Trend' || hmmRegime.regime === 'Trend Build') {
      if (hmmRegime.direction === 'BULLISH') {
        return MARKET_REGIMES.BULLISH;
      } else if (hmmRegime.direction === 'BEARISH') {
        return MARKET_REGIMES.BEARISH;
      }
    }

    return baseRegime;
  }

  /**
   * 获取缓存的当前行情
   */
  getCachedRegime(): HmmRegimeResponse | null {
    return this.currentRegime;
  }

  /**
   * 服务是否可用
   */
  isServiceAvailable(): boolean {
    return this.isAvailable;
  }

  /**
   * 启动定期更新
   */
  startPeriodicUpdate(symbol: string, intervalMs: number = 60000): void {
    if (this.updateInterval) {
      clearInterval(this.updateInterval);
    }

    // 立即执行一次
    this.getCurrentRegime(symbol);

    // 定期更新
    this.updateInterval = setInterval(() => {
      this.getCurrentRegime(symbol);
    }, intervalMs);

    log.info(`HMM regime update started: every ${intervalMs / 1000}s`);
  }

  /**
   * 停止定期更新
   */
  stopPeriodicUpdate(): void {
    if (this.updateInterval) {
      clearInterval(this.updateInterval);
      this.updateInterval = null;
    }
  }

  /**
   * 获取所有行情类型信息
   */
  getAllRegimeInfo(): Array<{
    name: HmmRegimeType;
    name_cn: string;
    color: string;
  }> {
    return Object.keys(HMM_REGIME_CN).map(name => ({
      name: name as HmmRegimeType,
      name_cn: HMM_REGIME_CN[name as HmmRegimeType],
      color: HMM_REGIME_COLORS[name as HmmRegimeType],
    }));
  }

  /**
   * 获取服务状态
   */
  getStats(): {
    available: boolean;
    lastCheck: number;
    currentRegime: HmmRegimeResponse | null;
    serviceUrl: string;
  } {
    return {
      available: this.isAvailable,
      lastCheck: this.lastCheck,
      currentRegime: this.currentRegime,
      serviceUrl: HMM_SERVICE_URL,
    };
  }
}

// 导出单例
export const hmmRegimeService = HmmRegimeService.getInstance();
