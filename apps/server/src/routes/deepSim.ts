import { FastifyInstance } from 'fastify';
import { deepSimService, DeepSimRequest, AIDecisionRequest, AIReviewRequest, SaveToLanceRequest, DeepSimTrade } from '../services/DeepSimService.js';
import { log } from '../utils/logger.js';

export async function deepSimRoutes(fastify: FastifyInstance) {
  /**
   * POST /deep-sim/run
   * 运行深度模拟回测
   */
  fastify.post('/deep-sim/run', async (req, reply) => {
    try {
      const body = req.body as DeepSimRequest;
      log.info(`[DeepSim API] Running simulation for ${body.strategy.composition}`);
      
      const result = await deepSimService.run(body);
      
      return { success: true, data: result };
    } catch (e: any) {
      log.error(`[DeepSim API] Run failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  /**
   * POST /deep-sim/ai-decision
   * 获取 AI 决策
   */
  fastify.post('/deep-sim/ai-decision', async (req, reply) => {
    try {
      const body = req.body as AIDecisionRequest;
      log.info(`[DeepSim API] Getting AI decision for trade ${body.trade.id}`);
      
      const decision = await deepSimService.getAIDecision(body);
      
      return { success: true, data: decision };
    } catch (e: any) {
      log.error(`[DeepSim API] AI decision failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  /**
   * POST /deep-sim/ai-review
   * 获取 AI 复盘
   */
  fastify.post('/deep-sim/ai-review', async (req, reply) => {
    try {
      const body = req.body as AIReviewRequest;
      log.info(`[DeepSim API] Getting AI review for trade ${body.trade.id}`);
      
      const review = await deepSimService.getAIReview(body);
      
      if (!review) {
        return { success: false, error: 'AI review not available' };
      }
      
      return { success: true, data: review };
    } catch (e: any) {
      log.error(`[DeepSim API] AI review failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  /**
   * POST /deep-sim/analyze-loss-pattern
   * 分析失败交易特征 - AI决策的前置条件
   */
  fastify.post('/deep-sim/analyze-loss-pattern', async (req, reply) => {
    try {
      const body = req.body as { trades: DeepSimTrade[]; strategyId?: string };
      log.info(`[DeepSim API] Analyzing loss pattern for ${body.trades.length} trades, strategy: ${body.strategyId}`);
      
      const lossPattern = await deepSimService.analyzeLossPattern(body.trades, body.strategyId);
      
      log.info(`[DeepSim API] Loss pattern: ${lossPattern.description}`);
      
      return { success: true, data: lossPattern };
    } catch (e: any) {
      log.error(`[DeepSim API] Analyze loss pattern failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });

  /**
   * POST /deep-sim/save-to-lance
   * 保存交易记录到 LanceDB
   */
  fastify.post('/deep-sim/save-to-lance', async (req, reply) => {
    try {
      const body = req.body as SaveToLanceRequest;
      log.info(`[DeepSim API] Saving ${body.trades.length} trades to LanceDB`);
      
      const result = await deepSimService.saveToLance(body);
      
      return { success: true, data: result };
    } catch (e: any) {
      log.error(`[DeepSim API] Save to LanceDB failed: ${e.message}`, { error: e });
      return { success: false, error: e.message };
    }
  });
}
