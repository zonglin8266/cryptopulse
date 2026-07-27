/**
 * 策略持久化服务
 * 使用 SQLite 保存用户动态添加的策略
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import type { StrategyConfig } from '../config/strategies.js';
import { logger } from '../utils/logger.js';

const DATA_DIR = path.join(process.cwd(), 'data', 'strategies');
const DB_PATH = path.join(DATA_DIR, 'strategies.db');

// 确保目录存在
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

class StrategyPersistence {
  private db: Database.Database;
  
  constructor() {
    this.db = new Database(DB_PATH);
    this.initTable();
  }
  
  private initTable() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS strategies (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL DEFAULT 'BTCUSDT',
        name TEXT NOT NULL,
        description TEXT,
        direction TEXT NOT NULL,
        holding_period TEXT NOT NULL DEFAULT '10m',
        enabled INTEGER NOT NULL DEFAULT 0,
        sessions TEXT NOT NULL,
        regimes TEXT NOT NULL,
        historical_win_rate REAL NOT NULL DEFAULT 60,
        historical_trades INTEGER NOT NULL DEFAULT 0,
        conditions TEXT,
        factors TEXT,
        ai_instruction TEXT,
        stats TEXT,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
        updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
      )
    `);
    
    // 尝试添加 factors 列（如果不存在）
    try {
      this.db.exec(`ALTER TABLE strategies ADD COLUMN factors TEXT`);
    } catch {
      // 列已存在，忽略
    }
    
    // 尝试添加 ai_instruction 列（如果不存在）
    try {
      this.db.exec(`ALTER TABLE strategies ADD COLUMN ai_instruction TEXT`);
    } catch {
      // 列已存在，忽略
    }
    
    // 尝试添加 structured_factors 列（如果不存在）
    try {
      this.db.exec(`ALTER TABLE strategies ADD COLUMN structured_factors TEXT`);
    } catch {
      // 列已存在，忽略
    }
    
    // 创建索引
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_strategies_symbol ON strategies(symbol)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_strategies_enabled ON strategies(enabled)`);
    
    logger.info(`[StrategyPersistence] 初始化完成，数据库: ${DB_PATH}`);
  }
  
  /**
   * AI 指令类型
   */
  aiInstruction?: {
    lossFeatures?: string[];
    winFeatures?: string[];
    rejectConditions?: string[];
    approveConditions?: string[];
    summary?: string;
    analyzedAt?: number;
  };

  /**
   * 保存策略到数据库
   */
  saveStrategy(strategy: StrategyConfig & { factors?: string[]; aiInstruction?: any; structuredFactors?: Array<{ id: string; value: number }> }, symbol: string = 'BTCUSDT'): boolean {
    try {
      const stmt = this.db.prepare(`
        INSERT OR REPLACE INTO strategies 
        (id, symbol, name, description, direction, holding_period, enabled, sessions, regimes, 
         historical_win_rate, historical_trades, conditions, factors, ai_instruction, structured_factors, stats, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      
      stmt.run(
        strategy.id,
        symbol,
        strategy.name,
        strategy.description,
        strategy.direction,
        strategy.holdingPeriod,
        strategy.enabled ? 1 : 0,
        JSON.stringify(strategy.sessions),
        JSON.stringify(strategy.regimes),
        strategy.historicalWinRate,
        strategy.historicalTrades,
        JSON.stringify(strategy.conditions || {}),
        JSON.stringify(strategy.factors || []),
        strategy.aiInstruction ? JSON.stringify(strategy.aiInstruction) : null,
        strategy.structuredFactors ? JSON.stringify(strategy.structuredFactors) : null,
        JSON.stringify(strategy.stats || { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 }),
        Date.now()
      );
      
      logger.info(`[StrategyPersistence] 保存策略: ${strategy.name} (${strategy.id}) [structuredFactors: ${(strategy.structuredFactors || []).length}个]`);
      return true;
    } catch (error: any) {
      logger.error(`[StrategyPersistence] 保存策略失败: ${error.message}`);
      return false;
    }
  }
  
  /**
   * 加载指定 symbol 的所有策略
   */
  loadStrategies(symbol: string = 'BTCUSDT'): StrategyConfig[] {
    try {
      const stmt = this.db.prepare(`SELECT * FROM strategies WHERE symbol = ?`);
      const rows = stmt.all(symbol) as any[];
      
      const strategies = rows.map(row => this.rowToStrategy(row));
      logger.info(`[StrategyPersistence] 加载 ${symbol} 策略: ${strategies.length} 个`);
      return strategies;
    } catch (error: any) {
      logger.error(`[StrategyPersistence] 加载策略失败: ${error.message}`);
      return [];
    }
  }
  
  /**
   * 删除策略
   */
  deleteStrategy(id: string): boolean {
    try {
      const stmt = this.db.prepare(`DELETE FROM strategies WHERE id = ?`);
      const result = stmt.run(id);
      
      if (result.changes > 0) {
        logger.info(`[StrategyPersistence] 删除策略: ${id}`);
        return true;
      }
      return false;
    } catch (error: any) {
      logger.error(`[StrategyPersistence] 删除策略失败: ${error.message}`);
      return false;
    }
  }
  
  /**
   * 更新策略启用状态
   */
  updateEnabled(id: string, enabled: boolean): boolean {
    try {
      const stmt = this.db.prepare(`UPDATE strategies SET enabled = ?, updated_at = ? WHERE id = ?`);
      const result = stmt.run(enabled ? 1 : 0, Date.now(), id);
      return result.changes > 0;
    } catch (error: any) {
      logger.error(`[StrategyPersistence] 更新状态失败: ${error.message}`);
      return false;
    }
  }
  
  /**
   * 更新策略统计
   */
  updateStats(id: string, stats: StrategyConfig['stats']): boolean {
    try {
      const stmt = this.db.prepare(`UPDATE strategies SET stats = ?, updated_at = ? WHERE id = ?`);
      const result = stmt.run(JSON.stringify(stats), Date.now(), id);
      return result.changes > 0;
    } catch (error: any) {
      logger.error(`[StrategyPersistence] 更新统计失败: ${error.message}`);
      return false;
    }
  }
  
  /**
   * 检查策略是否存在于数据库
   */
  exists(id: string): boolean {
    try {
      const stmt = this.db.prepare(`SELECT 1 FROM strategies WHERE id = ?`);
      return !!stmt.get(id);
    } catch {
      return false;
    }
  }
  
  /**
   * 将数据库行转换为 StrategyConfig
   */
  private rowToStrategy(row: any): StrategyConfig & { factors?: string[]; aiInstruction?: any; structuredFactors?: Array<{ id: string; value: number }> } {
    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      direction: row.direction as 'long' | 'short',
      holdingPeriod: row.holding_period as '10m' | '30m',
      enabled: row.enabled === 1,
      sessions: JSON.parse(row.sessions || '["asia","europe","us","late"]'),
      regimes: JSON.parse(row.regimes || '["BULLISH","BEARISH","SIDEWAYS","VOLATILE"]'),
      historicalWinRate: row.historical_win_rate || 60,
      historicalTrades: row.historical_trades || 0,
      conditions: JSON.parse(row.conditions || '{}'),
      factors: JSON.parse(row.factors || '[]'),
      aiInstruction: row.ai_instruction ? JSON.parse(row.ai_instruction) : null,
      structuredFactors: row.structured_factors ? JSON.parse(row.structured_factors) : [],
      stats: JSON.parse(row.stats || '{"totalTrades":0,"wins":0,"losses":0,"winRate":0,"lastUpdated":0}'),
    };
  }
  
  /**
   * 获取单个策略
   */
  getStrategy(id: string): (StrategyConfig & { factors?: string[]; aiInstruction?: any }) | null {
    try {
      const stmt = this.db.prepare(`SELECT * FROM strategies WHERE id = ?`);
      const row = stmt.get(id) as any;
      return row ? this.rowToStrategy(row) : null;
    } catch (error: any) {
      logger.error(`[StrategyPersistence] 获取策略失败: ${error.message}`);
      return null;
    }
  }
  
  /**
   * 更新 AI 指令
   */
  updateAiInstruction(id: string, aiInstruction: any): boolean {
    try {
      const stmt = this.db.prepare(`UPDATE strategies SET ai_instruction = ?, updated_at = ? WHERE id = ?`);
      const result = stmt.run(JSON.stringify(aiInstruction), Date.now(), id);
      if (result.changes > 0) {
        logger.info(`[StrategyPersistence] 更新 AI 指令: ${id}`);
        return true;
      }
      return false;
    } catch (error: any) {
      logger.error(`[StrategyPersistence] 更新 AI 指令失败: ${error.message}`);
      return false;
    }
  }
  
  /**
   * 关闭数据库连接
   */
  close() {
    this.db.close();
  }
}

// 导出单例
export const strategyPersistence = new StrategyPersistence();
