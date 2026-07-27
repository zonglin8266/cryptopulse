/**
 * AutopilotSqliteService - Autopilot 数据持久化
 * 
 * 表结构:
 * - autopilot_runs: 运行记录
 * - autopilot_events: 决策事件
 * - autopilot_positions: 持仓记录
 * - autopilot_config: 配置
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { log } from '../utils/logger.js';

// ============================================================
// 类型定义
// ============================================================
export type RiskMode = 'conservative' | 'balanced' | 'aggressive';

export interface AutopilotRun {
  id: string;
  startTime: number;
  endTime?: number;
  riskMode: RiskMode;
  totalPnl: number;
  totalTrades: number;
  wins: number;
  losses: number;
  status: 'running' | 'stopped' | 'error';
}

export interface AutopilotEvent {
  id: string;
  runId: string;
  type: 'candidate' | 'entry' | 'exit' | 'rejected' | 'breaker' | 'pending' | 'timeout';
  symbol: string;
  message: string;
  timestamp: number;
  data?: string; // JSON
}

export interface AutopilotPosition {
  id: string;
  runId: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  currentPrice: number;
  quantity: number;
  leverage: number;
  tp: number;
  sl: number;
  openTime: number;
  closeTime?: number;
  exitPrice?: number;
  pnl: number;
  status: 'open' | 'closed' | 'liquidated';
  orderId?: string;
  closeReason?: string;
}

export interface AutopilotConfig {
  id: string;
  apiKey: string;       // 加密存储
  apiSecret: string;    // 加密存储
  exchange: string;
  riskMode: RiskMode;
  maxPositions: number;
  maxLeverage: number;
  riskPerTrade: number;
  dailyLossLimit: number;
  maxDrawdown: number;
  updatedAt: number;
}

// ============================================================
// SQLite Service
// ============================================================
class AutopilotSqliteService {
  private db: Database.Database;
  private dbPath: string;

  constructor() {
    // 数据目录
    const dataDir = path.join(process.cwd(), 'data', 'autopilot');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    this.dbPath = path.join(dataDir, 'autopilot.db');
    this.db = new Database(this.dbPath);
    this.db.pragma('journal_mode = WAL');
    
    this.initTables();
    log.info(`[AutopilotSqlite] Initialized at ${this.dbPath}`);
  }

  private initTables() {
    // autopilot_runs 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS autopilot_runs (
        id TEXT PRIMARY KEY,
        start_time INTEGER NOT NULL,
        end_time INTEGER,
        risk_mode TEXT NOT NULL,
        total_pnl REAL DEFAULT 0,
        total_trades INTEGER DEFAULT 0,
        wins INTEGER DEFAULT 0,
        losses INTEGER DEFAULT 0,
        status TEXT DEFAULT 'running'
      )
    `);

    // autopilot_events 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS autopilot_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        type TEXT NOT NULL,
        symbol TEXT NOT NULL,
        message TEXT,
        timestamp INTEGER NOT NULL,
        data TEXT,
        FOREIGN KEY (run_id) REFERENCES autopilot_runs(id)
      )
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_events_run_id ON autopilot_events(run_id);
      CREATE INDEX IF NOT EXISTS idx_events_timestamp ON autopilot_events(timestamp);
    `);

    // autopilot_positions 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS autopilot_positions (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        entry_price REAL NOT NULL,
        current_price REAL,
        quantity REAL NOT NULL,
        leverage INTEGER NOT NULL,
        tp REAL,
        sl REAL,
        open_time INTEGER NOT NULL,
        close_time INTEGER,
        exit_price REAL,
        pnl REAL DEFAULT 0,
        status TEXT DEFAULT 'open',
        order_id TEXT,
        close_reason TEXT,
        FOREIGN KEY (run_id) REFERENCES autopilot_runs(id)
      )
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_positions_run_id ON autopilot_positions(run_id);
      CREATE INDEX IF NOT EXISTS idx_positions_status ON autopilot_positions(status);
    `);

    // autopilot_config 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS autopilot_config (
        id TEXT PRIMARY KEY,
        api_key TEXT,
        api_secret TEXT,
        exchange TEXT DEFAULT 'binance',
        risk_mode TEXT DEFAULT 'balanced',
        max_positions INTEGER DEFAULT 5,
        max_leverage INTEGER DEFAULT 20,
        risk_per_trade REAL DEFAULT 0.02,
        daily_loss_limit REAL DEFAULT 0.05,
        max_drawdown REAL DEFAULT 0.10,
        updated_at INTEGER NOT NULL
      )
    `);

    log.info('[AutopilotSqlite] Tables initialized');
  }

  // ============================================================
  // Runs
  // ============================================================
  createRun(run: AutopilotRun): void {
    const stmt = this.db.prepare(`
      INSERT INTO autopilot_runs (id, start_time, end_time, risk_mode, total_pnl, total_trades, wins, losses, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      run.id,
      run.startTime,
      run.endTime || null,
      run.riskMode,
      run.totalPnl,
      run.totalTrades,
      run.wins,
      run.losses,
      run.status
    );
  }

  updateRun(id: string, updates: Partial<AutopilotRun>): void {
    const fields: string[] = [];
    const values: any[] = [];
    
    if (updates.endTime !== undefined) {
      fields.push('end_time = ?');
      values.push(updates.endTime);
    }
    if (updates.totalPnl !== undefined) {
      fields.push('total_pnl = ?');
      values.push(updates.totalPnl);
    }
    if (updates.totalTrades !== undefined) {
      fields.push('total_trades = ?');
      values.push(updates.totalTrades);
    }
    if (updates.wins !== undefined) {
      fields.push('wins = ?');
      values.push(updates.wins);
    }
    if (updates.losses !== undefined) {
      fields.push('losses = ?');
      values.push(updates.losses);
    }
    if (updates.status !== undefined) {
      fields.push('status = ?');
      values.push(updates.status);
    }

    if (fields.length === 0) return;

    values.push(id);
    const sql = `UPDATE autopilot_runs SET ${fields.join(', ')} WHERE id = ?`;
    this.db.prepare(sql).run(...values);
  }

  getCurrentRun(): AutopilotRun | null {
    const row = this.db.prepare(`
      SELECT * FROM autopilot_runs WHERE status = 'running' ORDER BY start_time DESC LIMIT 1
    `).get() as any;
    
    if (!row) return null;
    
    return {
      id: row.id,
      startTime: row.start_time,
      endTime: row.end_time,
      riskMode: row.risk_mode,
      totalPnl: row.total_pnl,
      totalTrades: row.total_trades,
      wins: row.wins,
      losses: row.losses,
      status: row.status,
    };
  }

  getRunById(id: string): AutopilotRun | null {
    const row = this.db.prepare(`SELECT * FROM autopilot_runs WHERE id = ?`).get(id) as any;
    if (!row) return null;
    
    return {
      id: row.id,
      startTime: row.start_time,
      endTime: row.end_time,
      riskMode: row.risk_mode,
      totalPnl: row.total_pnl,
      totalTrades: row.total_trades,
      wins: row.wins,
      losses: row.losses,
      status: row.status,
    };
  }

  // ============================================================
  // Events
  // ============================================================
  addEvent(event: AutopilotEvent): void {
    const stmt = this.db.prepare(`
      INSERT INTO autopilot_events (id, run_id, type, symbol, message, timestamp, data)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      event.id,
      event.runId,
      event.type,
      event.symbol,
      event.message,
      event.timestamp,
      event.data || null
    );
  }

  getRecentEvents(runId: string, limit = 50): AutopilotEvent[] {
    const rows = this.db.prepare(`
      SELECT * FROM autopilot_events 
      WHERE run_id = ? 
      ORDER BY timestamp DESC 
      LIMIT ?
    `).all(runId, limit) as any[];
    
    return rows.map(row => ({
      id: row.id,
      runId: row.run_id,
      type: row.type,
      symbol: row.symbol,
      message: row.message,
      timestamp: row.timestamp,
      data: row.data,
    }));
  }

  // ============================================================
  // Positions
  // ============================================================
  createPosition(pos: AutopilotPosition): void {
    const stmt = this.db.prepare(`
      INSERT INTO autopilot_positions 
      (id, run_id, symbol, side, entry_price, current_price, quantity, leverage, tp, sl, open_time, close_time, exit_price, pnl, status, order_id, close_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      pos.id,
      pos.runId,
      pos.symbol,
      pos.side,
      pos.entryPrice,
      pos.currentPrice,
      pos.quantity,
      pos.leverage,
      pos.tp,
      pos.sl,
      pos.openTime,
      pos.closeTime || null,
      pos.exitPrice || null,
      pos.pnl,
      pos.status,
      pos.orderId || null,
      pos.closeReason || null
    );
  }

  updatePosition(id: string, updates: Partial<AutopilotPosition>): void {
    const fields: string[] = [];
    const values: any[] = [];
    
    if (updates.currentPrice !== undefined) {
      fields.push('current_price = ?');
      values.push(updates.currentPrice);
    }
    if (updates.closeTime !== undefined) {
      fields.push('close_time = ?');
      values.push(updates.closeTime);
    }
    if (updates.exitPrice !== undefined) {
      fields.push('exit_price = ?');
      values.push(updates.exitPrice);
    }
    if (updates.pnl !== undefined) {
      fields.push('pnl = ?');
      values.push(updates.pnl);
    }
    if (updates.status !== undefined) {
      fields.push('status = ?');
      values.push(updates.status);
    }
    if (updates.closeReason !== undefined) {
      fields.push('close_reason = ?');
      values.push(updates.closeReason);
    }

    if (fields.length === 0) return;

    values.push(id);
    const sql = `UPDATE autopilot_positions SET ${fields.join(', ')} WHERE id = ?`;
    this.db.prepare(sql).run(...values);
  }

  getOpenPositions(runId: string): AutopilotPosition[] {
    const rows = this.db.prepare(`
      SELECT * FROM autopilot_positions 
      WHERE run_id = ? AND status = 'open'
      ORDER BY open_time DESC
    `).all(runId) as any[];
    
    return rows.map(this.rowToPosition);
  }

  getAllPositions(runId: string): AutopilotPosition[] {
    const rows = this.db.prepare(`
      SELECT * FROM autopilot_positions 
      WHERE run_id = ?
      ORDER BY open_time DESC
    `).all(runId) as any[];
    
    return rows.map(this.rowToPosition);
  }

  // 获取已平仓的交易记录
  getClosedPositions(runId: string, limit: number = 50): AutopilotPosition[] {
    const rows = this.db.prepare(`
      SELECT * FROM autopilot_positions 
      WHERE run_id = ? AND status = 'closed'
      ORDER BY close_time DESC
      LIMIT ?
    `).all(runId, limit) as any[];
    
    return rows.map(this.rowToPosition);
  }

  // 获取所有已平仓的交易记录 (所有 run)
  getAllClosedPositions(limit: number = 100): AutopilotPosition[] {
    const rows = this.db.prepare(`
      SELECT * FROM autopilot_positions 
      WHERE status = 'closed'
      ORDER BY close_time DESC
      LIMIT ?
    `).all(limit) as any[];
    
    return rows.map(this.rowToPosition);
  }

  getPositionById(id: string): AutopilotPosition | null {
    const row = this.db.prepare(`SELECT * FROM autopilot_positions WHERE id = ?`).get(id) as any;
    if (!row) return null;
    return this.rowToPosition(row);
  }

  private rowToPosition(row: any): AutopilotPosition {
    return {
      id: row.id,
      runId: row.run_id,
      symbol: row.symbol,
      side: row.side,
      entryPrice: row.entry_price,
      currentPrice: row.current_price,
      quantity: row.quantity,
      leverage: row.leverage,
      tp: row.tp,
      sl: row.sl,
      openTime: row.open_time,
      closeTime: row.close_time,
      exitPrice: row.exit_price,
      pnl: row.pnl,
      status: row.status,
      orderId: row.order_id,
      closeReason: row.close_reason,
    };
  }

  // ============================================================
  // Config
  // ============================================================
  getConfig(): AutopilotConfig | null {
    const row = this.db.prepare(`SELECT * FROM autopilot_config LIMIT 1`).get() as any;
    if (!row) return null;
    
    return {
      id: row.id,
      apiKey: row.api_key,
      apiSecret: row.api_secret,
      exchange: row.exchange,
      riskMode: row.risk_mode,
      maxPositions: row.max_positions,
      maxLeverage: row.max_leverage,
      riskPerTrade: row.risk_per_trade,
      dailyLossLimit: row.daily_loss_limit,
      maxDrawdown: row.max_drawdown,
      updatedAt: row.updated_at,
    };
  }

  saveConfig(config: Partial<AutopilotConfig>): void {
    const existing = this.getConfig();
    
    if (existing) {
      // Update
      const fields: string[] = [];
      const values: any[] = [];
      
      if (config.apiKey !== undefined) {
        fields.push('api_key = ?');
        values.push(config.apiKey);
      }
      if (config.apiSecret !== undefined) {
        fields.push('api_secret = ?');
        values.push(config.apiSecret);
      }
      if (config.exchange !== undefined) {
        fields.push('exchange = ?');
        values.push(config.exchange);
      }
      if (config.riskMode !== undefined) {
        fields.push('risk_mode = ?');
        values.push(config.riskMode);
      }
      if (config.maxPositions !== undefined) {
        fields.push('max_positions = ?');
        values.push(config.maxPositions);
      }
      if (config.maxLeverage !== undefined) {
        fields.push('max_leverage = ?');
        values.push(config.maxLeverage);
      }
      if (config.riskPerTrade !== undefined) {
        fields.push('risk_per_trade = ?');
        values.push(config.riskPerTrade);
      }
      if (config.dailyLossLimit !== undefined) {
        fields.push('daily_loss_limit = ?');
        values.push(config.dailyLossLimit);
      }
      if (config.maxDrawdown !== undefined) {
        fields.push('max_drawdown = ?');
        values.push(config.maxDrawdown);
      }
      
      fields.push('updated_at = ?');
      values.push(Date.now());
      values.push(existing.id);
      
      const sql = `UPDATE autopilot_config SET ${fields.join(', ')} WHERE id = ?`;
      this.db.prepare(sql).run(...values);
    } else {
      // Insert
      const stmt = this.db.prepare(`
        INSERT INTO autopilot_config 
        (id, api_key, api_secret, exchange, risk_mode, max_positions, max_leverage, risk_per_trade, daily_loss_limit, max_drawdown, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      stmt.run(
        `cfg_${Date.now()}`,
        config.apiKey || '',
        config.apiSecret || '',
        config.exchange || 'binance',
        config.riskMode || 'balanced',
        config.maxPositions || 5,
        config.maxLeverage || 20,
        config.riskPerTrade || 0.02,
        config.dailyLossLimit || 0.05,
        config.maxDrawdown || 0.10,
        Date.now()
      );
    }
  }

  // ============================================================
  // Stats
  // ============================================================
  getStats(): {
    totalRuns: number;
    totalTrades: number;
    totalPnl: number;
    winRate: number;
  } {
    const runsCount = this.db.prepare(`SELECT COUNT(*) as count FROM autopilot_runs`).get() as any;
    const posStats = this.db.prepare(`
      SELECT 
        COUNT(*) as total,
        SUM(pnl) as totalPnl,
        SUM(CASE WHEN pnl > 0 THEN 1 ELSE 0 END) as wins
      FROM autopilot_positions
      WHERE status = 'closed'
    `).get() as any;

    return {
      totalRuns: runsCount.count,
      totalTrades: posStats.total || 0,
      totalPnl: posStats.totalPnl || 0,
      winRate: posStats.total > 0 ? (posStats.wins / posStats.total) * 100 : 0,
    };
  }

  // 获取指定 run 的统计数据
  getRunStats(runId: string): {
    totalTrades: number;
    totalPnl: number;
    wins: number;
    losses: number;
    winRate: number;
  } {
    const posStats = this.db.prepare(`
      SELECT 
        COUNT(*) as total,
        COALESCE(SUM(pnl), 0) as totalPnl,
        SUM(CASE WHEN pnl > 0 THEN 1 ELSE 0 END) as wins,
        SUM(CASE WHEN pnl <= 0 THEN 1 ELSE 0 END) as losses
      FROM autopilot_positions
      WHERE run_id = ? AND status = 'closed'
    `).get(runId) as any;

    return {
      totalTrades: posStats?.total || 0,
      totalPnl: posStats?.totalPnl || 0,
      wins: posStats?.wins || 0,
      losses: posStats?.losses || 0,
      winRate: posStats?.total > 0 ? (posStats.wins / posStats.total) * 100 : 0,
    };
  }

  // 获取今日盈亏 (今天已平仓的 PnL + 当前持仓的未实现 PnL)
  getDailyPnl(runId: string): {
    realizedPnl: number;    // 今天已平仓的盈亏
    unrealizedPnl: number;  // 当前持仓的未实现盈亏
    totalDailyPnl: number;  // 总今日盈亏
  } {
    // 今天开始时间 (UTC 00:00)
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const todayStartMs = todayStart.getTime();

    // 今天已平仓的盈亏
    const realizedResult = this.db.prepare(`
      SELECT COALESCE(SUM(pnl), 0) as totalPnl
      FROM autopilot_positions
      WHERE run_id = ? AND status = 'closed' AND close_time >= ?
    `).get(runId, todayStartMs) as any;

    // 当前持仓的未实现盈亏
    const unrealizedResult = this.db.prepare(`
      SELECT COALESCE(SUM(pnl), 0) as totalPnl
      FROM autopilot_positions
      WHERE run_id = ? AND status = 'open'
    `).get(runId) as any;

    const realizedPnl = realizedResult?.totalPnl || 0;
    const unrealizedPnl = unrealizedResult?.totalPnl || 0;

    return {
      realizedPnl,
      unrealizedPnl,
      totalDailyPnl: realizedPnl + unrealizedPnl,
    };
  }

  close(): void {
    this.db.close();
  }
}

export const autopilotSqliteService = new AutopilotSqliteService();
