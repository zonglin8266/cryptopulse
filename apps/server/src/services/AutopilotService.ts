/**
 * AutopilotService - AI Autopilot 核心服务
 * 
 * 功能:
 * - 启动/停止 Autopilot
 * - 管理运行状态
 * - 连接交易所 API
 * - 提供统计摘要
 */

import { v4 as uuidv4 } from 'uuid';
import { log } from '../utils/logger.js';
import { 
  autopilotSqliteService, 
  type RiskMode,
  type AutopilotRun,
  type AutopilotEvent,
  type AutopilotPosition,
  type AutopilotConfig,
} from './AutopilotSqliteService.js';
import { autopilotOrchestrator } from './AutopilotOrchestrator.js';

// ============================================================
// 风险模式配置
// ============================================================
const RISK_MODE_CONFIG: Record<RiskMode, {
  riskPerTrade: number;   // 单笔风险比例
  maxPositions: number;   // 最大持仓数
  maxLeverage: number;    // 最大杠杆
  dailyLossLimit: number; // 日亏损限制
  maxDrawdown: number;    // 最大回撤
}> = {
  conservative: {
    riskPerTrade: 0.01,
    maxPositions: 3,
    maxLeverage: 10,
    dailyLossLimit: 0.03,
    maxDrawdown: 0.05,
  },
  balanced: {
    riskPerTrade: 0.02,
    maxPositions: 5,
    maxLeverage: 20,
    dailyLossLimit: 0.05,
    maxDrawdown: 0.10,
  },
  aggressive: {
    riskPerTrade: 0.03,
    maxPositions: 8,
    maxLeverage: 30,
    dailyLossLimit: 0.08,
    maxDrawdown: 0.15,
  },
};

// ============================================================
// 类型定义
// ============================================================
export interface AutopilotStatus {
  running: boolean;
  startTime?: number;
  riskMode: RiskMode;
  totalPnl: number;
  totalTrades: number;
  winRate: number;
  currentPositions: number;
  maxPositions: number;
  dailyPnl: number;
  exposure: number;
  breakers: {
    dailyLoss: boolean;
    maxDrawdown: boolean;
    consecutiveLoss: boolean;
  };
}

export interface ConnectResponse {
  success: boolean;
  exchange: string;
  permissions: string[];
  balance?: number;
  error?: string;
}

// ============================================================
// AutopilotService
// ============================================================
class AutopilotService {
  private currentRunId: string | null = null;
  private apiKey: string | null = null;
  private apiSecret: string | null = null;
  private accountBalance: number = 10000; // 默认模拟账户余额
  private dailyPnl: number = 0;
  private peakBalance: number = 10000;
  private consecutiveLosses: number = 0;
  
  // 模拟模式
  private simulationMode: boolean = true;
  
  // 熔断状态
  private breakers = {
    dailyLoss: false,
    maxDrawdown: false,
    consecutiveLoss: false,
  };

  constructor() {
    // 检查是否有未完成的运行
    const currentRun = autopilotSqliteService.getCurrentRun();
    if (currentRun) {
      log.info(`[Autopilot] Found existing run: ${currentRun.id}`);
      this.currentRunId = currentRun.id;
      this.simulationMode = true; // 恢复时默认模拟模式
      
      // 重启 Orchestrator（延迟启动，等待其他服务初始化）
      setTimeout(async () => {
        try {
          await autopilotOrchestrator.start();
          log.info('[Autopilot] Orchestrator restarted for existing run');
        } catch (e: any) {
          log.warn(`[Autopilot] Orchestrator restart failed: ${e?.message || e}`);
        }
      }, 5000);
    }
    
    // 加载配置
    const config = autopilotSqliteService.getConfig();
    if (config && config.apiKey && config.apiSecret) {
      this.apiKey = config.apiKey;
      this.apiSecret = config.apiSecret;
      log.info('[Autopilot] Loaded saved API credentials');
    }
  }

  // ============================================================
  // API Key 连接
  // ============================================================
  async connect(apiKey: string, apiSecret: string): Promise<ConnectResponse> {
    try {
      log.info('[Autopilot] Connecting to exchange...');
      
      // TODO: 实际调用币安 API 验证
      // const client = new Binance({ apiKey, apiSecret });
      // const accountInfo = await client.futuresAccountInfo();
      
      // 模拟验证成功
      this.apiKey = apiKey;
      this.apiSecret = apiSecret;
      this.accountBalance = 10000; // 模拟余额
      this.peakBalance = this.accountBalance;
      
      // 保存配置
      autopilotSqliteService.saveConfig({
        apiKey,
        apiSecret,
        exchange: 'binance',
      });
      
      log.info('[Autopilot] Connected successfully');
      
      return {
        success: true,
        exchange: 'Binance',
        permissions: ['FUTURES_TRADING', 'SPOT_TRADING'],
        balance: this.accountBalance,
      };
    } catch (error: any) {
      log.error('[Autopilot] Connection failed:', error);
      return {
        success: false,
        exchange: 'Binance',
        permissions: [],
        error: error.message,
      };
    }
  }

  isConnected(): boolean {
    return !!(this.apiKey && this.apiSecret);
  }

  isSimulationMode(): boolean {
    return this.simulationMode;
  }

  /**
   * 启用模拟模式 (无需真实 API)
   */
  enableSimulationMode(initialBalance: number = 10000): void {
    this.simulationMode = true;
    this.accountBalance = initialBalance;
    this.peakBalance = initialBalance;
    log.info(`[Autopilot] Simulation mode enabled with $${initialBalance} balance`);
  }

  // ============================================================
  // 启动/停止
  // ============================================================
  async start(riskMode: RiskMode, simulation: boolean = false): Promise<{ success: boolean; runId?: string; error?: string }> {
    // 允许模拟模式或已连接 API
    if (!simulation && !this.isConnected()) {
      return { success: false, error: 'API not connected. Use simulation mode or connect API first.' };
    }
    
    if (this.currentRunId) {
      return { success: false, error: 'Already running' };
    }
    
    // 设置模拟模式
    if (simulation) {
      this.enableSimulationMode();
    }
    
    // 检查熔断
    if (this.breakers.dailyLoss || this.breakers.maxDrawdown) {
      return { success: false, error: 'Risk breaker active' };
    }
    
    try {
      const runId = `run_${Date.now()}_${uuidv4().slice(0, 8)}`;
      const riskConfig = RISK_MODE_CONFIG[riskMode];
      
      const run: AutopilotRun = {
        id: runId,
        startTime: Date.now(),
        riskMode,
        totalPnl: 0,
        totalTrades: 0,
        wins: 0,
        losses: 0,
        status: 'running',
      };
      
      autopilotSqliteService.createRun(run);
      autopilotSqliteService.saveConfig({
        riskMode,
        maxPositions: riskConfig.maxPositions,
        maxLeverage: riskConfig.maxLeverage,
        riskPerTrade: riskConfig.riskPerTrade,
        dailyLossLimit: riskConfig.dailyLossLimit,
        maxDrawdown: riskConfig.maxDrawdown,
      });
      
      this.currentRunId = runId;
      this.dailyPnl = 0;
      this.consecutiveLosses = 0;
      
      // 添加启动事件
      const modeLabel = this.simulationMode ? '模拟' : '实盘';
      this.addEvent('candidate', 'SYSTEM', `Autopilot started [${modeLabel}] with ${riskMode} mode | Balance: $${this.accountBalance.toLocaleString()}`);
      
      log.info(`[Autopilot] Started run ${runId} [${modeLabel}] with ${riskMode} mode`);
      
      // 启动 Orchestrator (监听 Scanner 事件并自动交易)
      try {
        await autopilotOrchestrator.start();
        log.info('[Autopilot] Orchestrator started');
      } catch (e: any) {
        log.warn(`[Autopilot] Orchestrator start failed: ${e?.message || e}`);
      }
      
      return { success: true, runId };
    } catch (error: any) {
      log.error('[Autopilot] Start failed:', error);
      return { success: false, error: error.message };
    }
  }

  async stop(): Promise<{ success: boolean; error?: string }> {
    if (!this.currentRunId) {
      return { success: false, error: 'Not running' };
    }
    
    try {
      // 停止 Orchestrator
      await autopilotOrchestrator.stop();
      log.info('[Autopilot] Orchestrator stopped');
      
      autopilotSqliteService.updateRun(this.currentRunId, {
        endTime: Date.now(),
        status: 'stopped',
      });
      
      this.addEvent('exit', 'SYSTEM', 'Autopilot stopped by user');
      
      log.info(`[Autopilot] Stopped run ${this.currentRunId}`);
      this.currentRunId = null;
      
      return { success: true };
    } catch (error: any) {
      log.error('[Autopilot] Stop failed:', error);
      return { success: false, error: error.message };
    }
  }

  // ============================================================
  // 全部平仓
  // ============================================================
  async flatten(): Promise<{ success: boolean; closedCount: number; error?: string }> {
    if (!this.currentRunId) {
      return { success: false, closedCount: 0, error: 'Not running' };
    }
    
    try {
      const positions = autopilotSqliteService.getOpenPositions(this.currentRunId);
      
      for (const pos of positions) {
        // TODO: 实际调用交易所 API 平仓
        // await this.closePosition(pos.id, 'flatten');
        
        autopilotSqliteService.updatePosition(pos.id, {
          status: 'closed',
          closeTime: Date.now(),
          exitPrice: pos.currentPrice,
          closeReason: 'flatten',
        });
      }
      
      this.addEvent('exit', 'SYSTEM', `Flattened ${positions.length} positions`);
      
      log.info(`[Autopilot] Flattened ${positions.length} positions`);
      
      return { success: true, closedCount: positions.length };
    } catch (error: any) {
      log.error('[Autopilot] Flatten failed:', error);
      return { success: false, closedCount: 0, error: error.message };
    }
  }

  // ============================================================
  // 状态查询
  // ============================================================
  getStatus(): AutopilotStatus & { simulation: boolean; balance: number; historicalPnl: number; historicalTrades: number; historicalWinRate: number } {
    const run = this.currentRunId 
      ? autopilotSqliteService.getRunById(this.currentRunId)
      : null;
    
    const config = autopilotSqliteService.getConfig();
    const openPositions = this.currentRunId 
      ? autopilotSqliteService.getOpenPositions(this.currentRunId)
      : [];
    
    // 当前 run 的统计数据
    const currentRunStats = this.currentRunId 
      ? autopilotSqliteService.getRunStats(this.currentRunId)
      : { totalTrades: 0, totalPnl: 0, wins: 0, losses: 0, winRate: 0 };
    
    // 所有历史数据的统计 (包括所有 run)
    const historicalStats = autopilotSqliteService.getStats();
    
    // 今日盈亏 (已实现 + 未实现)
    const dailyPnlStats = this.currentRunId
      ? autopilotSqliteService.getDailyPnl(this.currentRunId)
      : { realizedPnl: 0, unrealizedPnl: 0, totalDailyPnl: 0 };
    
    // 计算敞口
    const exposure = openPositions.reduce((sum, pos) => {
      return sum + (pos.quantity * pos.entryPrice * pos.leverage);
    }, 0);
    const exposurePercent = this.accountBalance > 0 
      ? (exposure / this.accountBalance) * 100 
      : 0;
    
    return {
      running: !!run && run.status === 'running',
      startTime: run?.startTime,
      riskMode: run?.riskMode || config?.riskMode || 'balanced',
      totalPnl: currentRunStats.totalPnl,
      totalTrades: currentRunStats.totalTrades,
      winRate: currentRunStats.winRate,
      // 历史累计数据
      historicalPnl: historicalStats.totalPnl,
      historicalTrades: historicalStats.totalTrades,
      historicalWinRate: historicalStats.winRate,
      currentPositions: openPositions.length,
      maxPositions: config?.maxPositions || 5,
      dailyPnl: dailyPnlStats.totalDailyPnl,
      unrealizedPnl: dailyPnlStats.unrealizedPnl,
      exposure: exposurePercent,
      breakers: this.breakers,
      simulation: this.simulationMode,
      balance: this.accountBalance,
    };
  }

  getPositions(): Array<{
    id: string;
    symbol: string;
    side: 'LONG' | 'SHORT';
    entryPrice: number;
    currentPrice: number;
    quantity: number;
    leverage: number;
    pnl: number;
    pnlPercent: number;
    openTime: number;
    tp: number;
    sl: number;
  }> {
    if (!this.currentRunId) return [];
    
    const positions = autopilotSqliteService.getOpenPositions(this.currentRunId);
    
    return positions.map(pos => {
      const priceDiff = pos.side === 'LONG' 
        ? pos.currentPrice - pos.entryPrice 
        : pos.entryPrice - pos.currentPrice;
      const pnlPercent = (priceDiff / pos.entryPrice) * 100 * pos.leverage;
      
      return {
        id: pos.id,
        symbol: pos.symbol,
        side: pos.side,
        entryPrice: pos.entryPrice,
        currentPrice: pos.currentPrice,
        quantity: pos.quantity,
        leverage: pos.leverage,
        pnl: pos.pnl,
        pnlPercent,
        openTime: pos.openTime,
        tp: pos.tp,
        sl: pos.sl,
      };
    });
  }

  getEvents(limit = 50): AutopilotEvent[] {
    if (!this.currentRunId) return [];
    return autopilotSqliteService.getRecentEvents(this.currentRunId, limit);
  }

  getConfig(): AutopilotConfig | null {
    return autopilotSqliteService.getConfig();
  }

  // 获取交易历史记录 (已平仓)
  getTradeHistory(limit = 50): Array<{
    id: string;
    symbol: string;
    side: 'LONG' | 'SHORT';
    entryPrice: number;
    exitPrice: number;
    quantity: number;
    leverage: number;
    pnl: number;
    pnlPercent: number;
    openTime: number;
    closeTime: number;
    closeReason: string;
  }> {
    // 获取所有已平仓的交易
    const positions = autopilotSqliteService.getAllClosedPositions(limit);
    
    return positions.map(pos => {
      const priceDiff = pos.side === 'LONG' 
        ? (pos.exitPrice || 0) - pos.entryPrice 
        : pos.entryPrice - (pos.exitPrice || 0);
      const pnlPercent = (priceDiff / pos.entryPrice) * 100 * pos.leverage;
      
      return {
        id: pos.id,
        symbol: pos.symbol,
        side: pos.side,
        entryPrice: pos.entryPrice,
        exitPrice: pos.exitPrice || 0,
        quantity: pos.quantity,
        leverage: pos.leverage,
        pnl: pos.pnl,
        pnlPercent,
        openTime: pos.openTime,
        closeTime: pos.closeTime || 0,
        closeReason: pos.closeReason || 'unknown',
      };
    });
  }

  // ============================================================
  // 事件记录
  // ============================================================
  addEvent(
    type: AutopilotEvent['type'], 
    symbol: string, 
    message: string, 
    data?: any
  ): void {
    if (!this.currentRunId) return;
    
    const event: AutopilotEvent = {
      id: `evt_${Date.now()}_${uuidv4().slice(0, 8)}`,
      runId: this.currentRunId,
      type,
      symbol,
      message,
      timestamp: Date.now(),
      data: data ? JSON.stringify(data) : undefined,
    };
    
    autopilotSqliteService.addEvent(event);
  }

  // ============================================================
  // 风控检查
  // ============================================================
  checkBreakers(): void {
    const config = autopilotSqliteService.getConfig();
    if (!config) return;
    
    // 日亏损检查
    const dailyLossPercent = Math.abs(this.dailyPnl) / this.accountBalance;
    if (this.dailyPnl < 0 && dailyLossPercent >= config.dailyLossLimit) {
      this.breakers.dailyLoss = true;
      this.addEvent('breaker', 'SYSTEM', `Daily loss limit reached: ${(dailyLossPercent * 100).toFixed(1)}%`);
      log.warn(`[Autopilot] Daily loss breaker triggered: ${(dailyLossPercent * 100).toFixed(1)}%`);
    }
    
    // 最大回撤检查
    const drawdown = (this.peakBalance - this.accountBalance) / this.peakBalance;
    if (drawdown >= config.maxDrawdown) {
      this.breakers.maxDrawdown = true;
      this.addEvent('breaker', 'SYSTEM', `Max drawdown reached: ${(drawdown * 100).toFixed(1)}%`);
      log.warn(`[Autopilot] Max drawdown breaker triggered: ${(drawdown * 100).toFixed(1)}%`);
    }
    
    // 连亏检查 (5连亏)
    if (this.consecutiveLosses >= 5) {
      this.breakers.consecutiveLoss = true;
      this.addEvent('breaker', 'SYSTEM', `Consecutive losses: ${this.consecutiveLosses}`);
      log.warn(`[Autopilot] Consecutive loss breaker triggered: ${this.consecutiveLosses}`);
    }
    
    // 如果触发熔断，停止运行
    if (this.breakers.dailyLoss || this.breakers.maxDrawdown || this.breakers.consecutiveLoss) {
      this.stop();
    }
  }

  // ============================================================
  // 交易记录
  // ============================================================
  recordTrade(pnl: number): void {
    if (!this.currentRunId) return;
    
    const run = autopilotSqliteService.getRunById(this.currentRunId);
    if (!run) return;
    
    const isWin = pnl > 0;
    
    // 更新运行统计
    autopilotSqliteService.updateRun(this.currentRunId, {
      totalPnl: run.totalPnl + pnl,
      totalTrades: run.totalTrades + 1,
      wins: isWin ? run.wins + 1 : run.wins,
      losses: isWin ? run.losses : run.losses + 1,
    });
    
    // 更新日统计
    this.dailyPnl += pnl;
    this.accountBalance += pnl;
    
    // 更新峰值
    if (this.accountBalance > this.peakBalance) {
      this.peakBalance = this.accountBalance;
    }
    
    // 连亏计数
    if (isWin) {
      this.consecutiveLosses = 0;
    } else {
      this.consecutiveLosses++;
    }
    
    // 检查熔断
    this.checkBreakers();
  }

  // ============================================================
  // 重置熔断
  // ============================================================
  resetBreakers(): void {
    this.breakers = {
      dailyLoss: false,
      maxDrawdown: false,
      consecutiveLoss: false,
    };
    this.consecutiveLosses = 0;
    log.info('[Autopilot] Breakers reset');
  }

  // 每日重置
  dailyReset(): void {
    this.dailyPnl = 0;
    this.breakers.dailyLoss = false;
    log.info('[Autopilot] Daily reset completed');
  }
}

export const autopilotService = new AutopilotService();
