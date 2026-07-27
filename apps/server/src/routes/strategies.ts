/**
 * 策略管理 API 路由
 */

import * as fs from 'fs';
import * as path from 'path';
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { strategyManager, getStrategyManager, type RegimeType, type StrategyConfig } from '../config/strategies.js';
import { log as logger } from '../utils/logger.js';

// 请求体类型
interface ToggleStrategyBody {
  id: string;
  enabled: boolean;
}

interface BatchToggleBody {
  ids: string[];
  enabled: boolean;
  symbol?: string;
}

export async function strategiesRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/strategies
   * 获取所有策略列表及配置
   * 支持 ?symbol=BTCUSDT 或 ?symbol=ETHUSDT 参数
   */
  fastify.get('/strategies', async (request: FastifyRequest<{ Querystring: { symbol?: string } }>, reply: FastifyReply) => {
    try {
      const { symbol } = request.query;
      // getStrategyManager 已经处理了 BTC/ETH 的路由
      const manager = getStrategyManager(symbol);
      
      const rawStrategies = manager.getAllStrategies();
      // 确保每个策略都有 id，如果没有则用 name 生成
      const strategies = rawStrategies.map((s, idx) => ({
        ...s,
        id: s.id || `legacy_${idx}_${s.name?.replace(/[^a-zA-Z0-9]/g, '_') || idx}`,
      }));
      const summary = manager.getStatsSummary();
      
      return reply.send({
        success: true,
        data: {
          strategies,
          summary,
          symbol: symbol || 'BTCUSDT',
        },
      });
    } catch (error: any) {
      logger.error('获取策略列表失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '获取策略列表失败',
      });
    }
  });

  /**
   * GET /api/strategies/enabled
   * 获取启用的策略列表
   */
  fastify.get('/strategies/enabled', async (request: FastifyRequest<{ Querystring: { symbol?: string } }>, reply: FastifyReply) => {
    try {
      const { symbol } = request.query;
      const manager = getStrategyManager(symbol);
      const strategies = manager.getEnabledStrategies();
      
      return reply.send({
        success: true,
        data: strategies,
      });
    } catch (error: any) {
      logger.error('获取启用策略失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '获取启用策略失败',
      });
    }
  });

  /**
   * GET /api/strategies/:id
   * 获取单个策略详情
   */
  fastify.get('/strategies/:id', async (
    request: FastifyRequest<{
      Params: { id: string };
      Querystring: { symbol?: string };
    }>,
    reply: FastifyReply
  ) => {
    try {
      const { id } = request.params;
      const { symbol } = request.query;
      const manager = getStrategyManager(symbol);
      const strategy = manager.getStrategy(id);
      
      if (!strategy) {
        return reply.status(404).send({
          success: false,
          error: `策略 ${id} 不存在`,
        });
      }
      
      return reply.send({
        success: true,
        data: strategy,
      });
    } catch (error: any) {
      logger.error('获取策略详情失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '获取策略详情失败',
      });
    }
  });

  /**
   * POST /api/strategies/toggle
   * 切换单个策略的启用状态
   */
  fastify.post('/strategies/toggle', async (
    request: FastifyRequest<{ Body: ToggleStrategyBody & { symbol?: string } }>,
    reply: FastifyReply
  ) => {
    try {
      const { id, enabled, symbol } = request.body;
      
      if (!id || typeof enabled !== 'boolean') {
        return reply.status(400).send({
          success: false,
          error: '参数错误: 需要 id 和 enabled',
        });
      }
      
      const manager = getStrategyManager(symbol);
      const success = manager.setStrategyEnabled(id, enabled);
      
      if (!success) {
        return reply.status(404).send({
          success: false,
          error: `策略 ${id} 不存在`,
        });
      }
      
      const strategy = manager.getStrategy(id);
      logger.info(`策略 ${strategy?.name} (${id}) 已${enabled ? '启用' : '禁用'}`);
      
      return reply.send({
        success: true,
        data: {
          id,
          enabled,
          strategy,
        },
      });
    } catch (error: any) {
      logger.error('切换策略状态失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '切换策略状态失败',
      });
    }
  });

  /**
   * POST /api/strategies/batch-toggle
   * 批量切换策略启用状态
   */
  fastify.post('/strategies/batch-toggle', async (
    request: FastifyRequest<{ Body: BatchToggleBody }>,
    reply: FastifyReply
  ) => {
    try {
      const { ids, enabled, symbol } = request.body;
      
      if (!Array.isArray(ids) || typeof enabled !== 'boolean') {
        return reply.status(400).send({
          success: false,
          error: '参数错误: 需要 ids 数组和 enabled',
        });
      }
      
      const manager = getStrategyManager(symbol);
      const uniqueIds = [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0))];
      const updatedIds: string[] = [];
      const missingIds: string[] = [];
      for (const id of uniqueIds) {
        if (manager.setStrategyEnabled(id, enabled)) {
          updatedIds.push(id);
        } else {
          missingIds.push(id);
        }
      }
      
      logger.info(
        `批量${enabled ? '启用' : '禁用'} ${updatedIds.length}/${uniqueIds.length} 个 ${symbol || 'BTCUSDT'} 策略`
      );
      
      return reply.send({
        success: missingIds.length === 0,
        data: {
          ids: updatedIds,
          missingIds,
          enabled,
          total: updatedIds.length,
          requested: uniqueIds.length,
          symbol: symbol || 'BTCUSDT',
        },
      });
    } catch (error: any) {
      logger.error('批量切换策略失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '批量切换策略失败',
      });
    }
  });

  /**
   * POST /api/strategies/enable-all
   * 启用所有策略
   */
  fastify.post('/strategies/enable-all', async (request: FastifyRequest<{ Body: { symbol?: string } }>, reply: FastifyReply) => {
    try {
      const { symbol } = request.body || {};
      const manager = getStrategyManager(symbol);
      const all = manager.getAllStrategies();
      manager.setStrategiesEnabled(all.map((s: StrategyConfig) => s.id), true);
      
      logger.info(`已启用所有${symbol?.includes('ETH') ? 'ETH' : 'BTC'}策略`);
      
      return reply.send({
        success: true,
        message: `已启用 ${all.length} 个策略`,
      });
    } catch (error: any) {
      logger.error('启用所有策略失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '启用所有策略失败',
      });
    }
  });

  /**
   * POST /api/strategies/disable-all
   * 禁用所有策略
   */
  fastify.post('/strategies/disable-all', async (request: FastifyRequest<{ Body: { symbol?: string } }>, reply: FastifyReply) => {
    try {
      const { symbol } = request.body || {};
      const manager = getStrategyManager(symbol);
      const all = manager.getAllStrategies();
      manager.setStrategiesEnabled(all.map((s: StrategyConfig) => s.id), false);
      
      logger.info(`已禁用所有${symbol?.includes('ETH') ? 'ETH' : 'BTC'}策略`);
      
      return reply.send({
        success: true,
        message: `已禁用 ${all.length} 个策略`,
      });
    } catch (error: any) {
      logger.error('禁用所有策略失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '禁用所有策略失败',
      });
    }
  });

  /**
   * POST /api/strategies/reset-stats
   * 重置策略统计
   */
  fastify.post('/strategies/reset-stats', async (
    request: FastifyRequest<{ Body: { id?: string } }>,
    reply: FastifyReply
  ) => {
    try {
      const { id } = request.body || {};
      
      strategyManager.resetStrategyStats(id);
      
      logger.info(id ? `已重置策略 ${id} 的统计` : '已重置所有策略统计');
      
      return reply.send({
        success: true,
        message: id ? `已重置策略 ${id} 的统计` : '已重置所有策略统计',
      });
    } catch (error: any) {
      logger.error('重置策略统计失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '重置策略统计失败',
      });
    }
  });

  /**
   * GET /api/strategies/summary
   * 获取策略统计摘要
   */
  fastify.get('/strategies/summary', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      const summary = strategyManager.getStatsSummary();
      
      return reply.send({
        success: true,
        data: summary,
      });
    } catch (error: any) {
      logger.error('获取策略摘要失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '获取策略摘要失败',
      });
    }
  });

  /**
   * POST /api/strategies
   * 创建新策略 (从智能挖掘结果添加到运行中策略)
   */
  fastify.post('/strategies', async (
    request: FastifyRequest<{
      Body: {
        symbol?: string;
        strategies: Array<{
          id: string;
          name: string;
          description: string;
          direction: 'long' | 'short';
          holdingPeriod?: '3m' | '5m' | '10m' | '15m' | '30m';  // 持仓周期
          sessions: string[];
          regimes: string[];
          historicalWinRate: number;
          historicalTrades: number;
          factors?: string[];
          params?: Record<string, number>;
          structuredFactors?: Array<{ id: string; value: number }>;  // 结构化因子 (精确参数)
          aiInstruction?: {
            lossFeatures?: string[];
            winFeatures?: string[];
            rejectConditions?: string[];
            approveConditions?: string[];
            summary?: string;
            analyzedAt?: number;
          };
        }>;
      };
    }>,
    reply: FastifyReply
  ) => {
    try {
      const { symbol, strategies: newStrategies } = request.body;
      
      if (!Array.isArray(newStrategies) || newStrategies.length === 0) {
        return reply.status(400).send({
          success: false,
          error: '参数错误: 需要 strategies 数组',
        });
      }
      
      const manager = getStrategyManager(symbol);
      const results: { id: string; success: boolean; error?: string }[] = [];
      
      for (const s of newStrategies) {
        // 验证并转换 sessions
        const validSessions = ['asia', 'europe', 'us', 'late'] as const;
        const sessions = (s.sessions || ['asia', 'europe', 'us', 'late'])
          .filter(sess => validSessions.includes(sess as any)) as ('asia' | 'europe' | 'us' | 'late')[];
        
        // 验证并转换 regimes - 支持旧类型和 HMM 新类型
        const validRegimes = [
          // 旧类型
          'BULLISH', 'BEARISH', 'SIDEWAYS', 'VOLATILE',
          // HMM 新类型
          'Squeeze', 'Range', 'Weak Trend', 'Strong Trend', 'Choppy High-Vol', 'Volatility Spike',
        ] as const;
        const regimes = (s.regimes || ['SIDEWAYS'])
          .filter(reg => validRegimes.includes(reg as any)) as RegimeType[];
        
        // 构建 StrategyConfig 格式 (包含 factors, aiInstruction, structuredFactors 字段)
        const strategyConfig: StrategyConfig & { factors?: string[]; aiInstruction?: any; structuredFactors?: Array<{ id: string; value: number }> } = {
          id: s.id,
          name: s.name,
          description: s.description,
          direction: s.direction,
          holdingPeriod: s.holdingPeriod || '10m',  // 从请求体读取，默认10分钟
          // 新候选只登记，不直接进入真实信号流；启用必须走独立 toggle。
          enabled: false,
          sessions: sessions.length > 0 ? sessions : ['asia', 'europe', 'us', 'late'],
          regimes: regimes.length > 0 ? regimes : ['SIDEWAYS'],
          historicalWinRate: s.historicalWinRate || 60,
          historicalTrades: s.historicalTrades || 0,
          stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, lastUpdated: 0 },
          conditions: {}, // 待扩展: 从 params 构建 conditions
          factors: s.factors || [], // 传递因子列表 (旧版)
          aiInstruction: s.aiInstruction || null, // AI 指令
          structuredFactors: s.structuredFactors || [], // 结构化因子 (新版 - 精确参数)
        };
        
        // 传入 symbol 确保策略保存到正确的币种
        const targetSymbol = symbol || 'BTCUSDT';
        const success = manager.addStrategy(strategyConfig as any, targetSymbol);
        results.push({
          id: s.id,
          success,
          error: success ? undefined : '策略ID已存在',
        });
      }
      
      const successCount = results.filter(r => r.success).length;
      logger.info(`以禁用状态登记 ${successCount}/${newStrategies.length} 个策略到 ${symbol || 'BTCUSDT'}`);
      
      return reply.send({
        success: true,
        data: {
          total: newStrategies.length,
          added: successCount,
          results,
        },
      });
    } catch (error: any) {
      logger.error('创建策略失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '创建策略失败',
      });
    }
  });

  /**
   * GET /api/strategies/:id/ai-instruction
   * 获取策略的 AI 指令
   */
  fastify.get('/strategies/:id/ai-instruction', async (
    request: FastifyRequest<{ Params: { id: string }; Querystring: { symbol?: string } }>,
    reply: FastifyReply
  ) => {
    try {
      const { id } = request.params;
      const { symbol } = request.query;
      
      // 从持久化层获取策略
      const { strategyPersistence } = await import('../services/StrategyPersistence.js');
      const strategy = strategyPersistence.getStrategy(id);
      
      if (!strategy) {
        return reply.status(404).send({
          success: false,
          error: `策略 ${id} 不存在`,
        });
      }
      
      return reply.send({
        success: true,
        data: {
          id,
          name: strategy.name,
          aiInstruction: strategy.aiInstruction || null,
        },
      });
    } catch (error: any) {
      logger.error('获取 AI 指令失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '获取 AI 指令失败',
      });
    }
  });

  /**
   * PUT /api/strategies/:id/ai-instruction
   * 更新策略的 AI 指令
   */
  fastify.put('/strategies/:id/ai-instruction', async (
    request: FastifyRequest<{ 
      Params: { id: string }; 
      Body: {
        aiInstruction: {
          lossFeatures?: string[];
          winFeatures?: string[];
          rejectConditions?: string[];
          approveConditions?: string[];
          summary?: string;
          analyzedAt?: number;
        };
      };
    }>,
    reply: FastifyReply
  ) => {
    try {
      const { id } = request.params;
      const { aiInstruction } = request.body;
      
      if (!aiInstruction) {
        return reply.status(400).send({
          success: false,
          error: '参数错误: 需要 aiInstruction',
        });
      }
      
      // 更新持久化层
      const { strategyPersistence } = await import('../services/StrategyPersistence.js');
      const success = strategyPersistence.updateAiInstruction(id, aiInstruction);
      
      if (!success) {
        return reply.status(404).send({
          success: false,
          error: `策略 ${id} 不存在`,
        });
      }
      
      logger.info(`已更新策略 ${id} 的 AI 指令`);
      
      return reply.send({
        success: true,
        message: `已更新策略 ${id} 的 AI 指令`,
      });
    } catch (error: any) {
      logger.error('更新 AI 指令失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '更新 AI 指令失败',
      });
    }
  });

  // 过滤设置文件路径
  const FILTER_SETTINGS_PATH = path.join(process.cwd(), 'data', 'filter-settings.json');
  
  // 加载过滤设置
  function loadFilterSettings(): { enableRegimeFilter: boolean; enableSessionFilter: boolean } {
    try {
      if (fs.existsSync(FILTER_SETTINGS_PATH)) {
        const data = fs.readFileSync(FILTER_SETTINGS_PATH, 'utf-8');
        const parsed = JSON.parse(data);
        return {
          enableRegimeFilter: parsed.enableRegimeFilter !== false,
          enableSessionFilter: parsed.enableSessionFilter !== false,
        };
      }
    } catch (e) {
      logger.warn('加载过滤设置失败，使用默认值');
    }
    // 默认关闭过滤 (让所有行情都能触发)
    return { enableRegimeFilter: false, enableSessionFilter: false };
  }
  
  // 保存过滤设置
  function saveFilterSettings(settings: { enableRegimeFilter: boolean; enableSessionFilter: boolean }): void {
    try {
      const dir = path.dirname(FILTER_SETTINGS_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(FILTER_SETTINGS_PATH, JSON.stringify(settings, null, 2));
    } catch (e) {
      logger.error('保存过滤设置失败');
    }
  }
  
  // 初始化: 从文件加载设置
  (global as any).filterSettings = loadFilterSettings();
  logger.info(`过滤设置已加载: 行情=${(global as any).filterSettings.enableRegimeFilter}, 时段=${(global as any).filterSettings.enableSessionFilter}`);

  /**
   * POST /api/strategies/filter-settings
   * 设置筛选开关（行情筛选、时段筛选）
   */
  fastify.post('/strategies/filter-settings', async (
    request: FastifyRequest<{ Body: { enableRegimeFilter?: boolean; enableSessionFilter?: boolean } }>,
    reply: FastifyReply
  ) => {
    try {
      const { enableRegimeFilter, enableSessionFilter } = request.body || {};
      
      // 存储到全局状态 + 持久化到文件
      const settings = {
        enableRegimeFilter: enableRegimeFilter === true, // 默认 false
        enableSessionFilter: enableSessionFilter === true, // 默认 false
      };
      (global as any).filterSettings = settings;
      saveFilterSettings(settings);
      
      logger.info(`筛选设置已更新: 行情=${settings.enableRegimeFilter}, 时段=${settings.enableSessionFilter}`);
      
      return reply.send({
        success: true,
        data: settings,
      });
    } catch (error: any) {
      logger.error('设置筛选失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '设置筛选失败',
      });
    }
  });

  /**
   * GET /api/strategies/filter-settings
   * 获取筛选开关状态
   */
  fastify.get('/strategies/filter-settings', async (_request: FastifyRequest, reply: FastifyReply) => {
    const settings = (global as any).filterSettings || loadFilterSettings();
    return reply.send({
      success: true,
      data: settings,
    });
  });

  /**
   * DELETE /api/strategies/:id
   * 删除策略 (从内存中移除，服务重启后会恢复)
   */
  fastify.delete('/strategies/:id', async (
    request: FastifyRequest<{ Params: { id: string }; Querystring: { symbol?: string } }>,
    reply: FastifyReply
  ) => {
    try {
      const { id } = request.params;
      const { symbol } = request.query;
      const manager = getStrategyManager(symbol);
      
      const success = manager.deleteStrategy(id);
      
      if (!success) {
        return reply.status(404).send({
          success: false,
          error: `策略 ${id} 不存在`,
        });
      }
      
      logger.info(`已删除策略 ${id}`);
      
      return reply.send({
        success: true,
        message: `已删除策略 ${id}`,
      });
    } catch (error: any) {
      logger.error('删除策略失败', { error: error?.message });
      return reply.status(500).send({
        success: false,
        error: '删除策略失败',
      });
    }
  });
}
