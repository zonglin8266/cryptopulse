/**
 * 策略管理 API 路由
 */

import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { strategyManager, getStrategyManager, type StrategyConfig } from '../config/strategies.js';
import { log as logger } from '../utils/logger.js';

// 请求体类型
interface ToggleStrategyBody {
  id: string;
  enabled: boolean;
}

interface BatchToggleBody {
  ids: string[];
  enabled: boolean;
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
      
      const strategies = manager.getAllStrategies();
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
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply
  ) => {
    try {
      const { id } = request.params;
      const strategy = strategyManager.getStrategy(id);
      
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
      const { ids, enabled } = request.body;
      
      if (!Array.isArray(ids) || typeof enabled !== 'boolean') {
        return reply.status(400).send({
          success: false,
          error: '参数错误: 需要 ids 数组和 enabled',
        });
      }
      
      strategyManager.setStrategiesEnabled(ids, enabled);
      
      logger.info(`批量${enabled ? '启用' : '禁用'} ${ids.length} 个策略`);
      
      return reply.send({
        success: true,
        data: {
          ids,
          enabled,
          total: ids.length,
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
}
