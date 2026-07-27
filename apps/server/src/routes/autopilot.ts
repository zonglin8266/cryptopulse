/**
 * Autopilot API Routes
 * 
 * 端点:
 * - POST /api/autopilot/start    启动
 * - POST /api/autopilot/stop     停止
 * - POST /api/autopilot/flatten  全部平仓
 * - GET  /api/autopilot/status   状态
 * - POST /api/autopilot/config   配置 API Key
 * - GET  /api/autopilot/config   获取配置
 */

import { FastifyInstance } from 'fastify';
import { autopilotService } from '../services/AutopilotService.js';
import { marketScanner } from '../services/MarketScanner.js';
import { log } from '../utils/logger.js';
import type { RiskMode } from '../services/AutopilotSqliteService.js';

export async function autopilotRoutes(fastify: FastifyInstance) {
  // ============================================================
  // 启动 Autopilot
  // ============================================================
  fastify.post('/autopilot/start', async (req, reply) => {
    try {
      const { riskMode = 'balanced', simulation = true } = req.body as { 
        riskMode?: RiskMode;
        simulation?: boolean;
      };
      
      log.info(`[Autopilot API] Start request with mode: ${riskMode}, simulation: ${simulation}`);
      
      const result = await autopilotService.start(riskMode, simulation);
      
      if (result.success) {
        return { success: true, runId: result.runId, simulation };
      } else {
        return reply.status(400).send({ success: false, error: result.error });
      }
    } catch (e: any) {
      log.error(`[Autopilot API] Start failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 停止 Autopilot
  // ============================================================
  fastify.post('/autopilot/stop', async (req, reply) => {
    try {
      log.info('[Autopilot API] Stop request');
      
      const result = await autopilotService.stop();
      
      if (result.success) {
        return { success: true };
      } else {
        return reply.status(400).send({ success: false, error: result.error });
      }
    } catch (e: any) {
      log.error(`[Autopilot API] Stop failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 全部平仓
  // ============================================================
  fastify.post('/autopilot/flatten', async (req, reply) => {
    try {
      log.info('[Autopilot API] Flatten request');
      
      const result = await autopilotService.flatten();
      
      if (result.success) {
        return { success: true, closedCount: result.closedCount };
      } else {
        return reply.status(400).send({ success: false, error: result.error });
      }
    } catch (e: any) {
      log.error(`[Autopilot API] Flatten failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 获取状态
  // ============================================================
  fastify.get('/autopilot/status', async (req, reply) => {
    try {
      const status = autopilotService.getStatus();
      const positions = autopilotService.getPositions();
      const events = autopilotService.getEvents(50);
      const config = autopilotService.getConfig();
      
      return {
        status,
        positions,
        events,
        config: config ? {
          riskMode: config.riskMode,
          maxPositions: config.maxPositions,
          maxLeverage: config.maxLeverage,
          connected: !!(config.apiKey && config.apiSecret),
        } : null,
      };
    } catch (e: any) {
      log.error(`[Autopilot API] Status failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 配置 API Key
  // ============================================================
  fastify.post('/autopilot/config', async (req, reply) => {
    try {
      const { apiKey, apiSecret, riskMode } = req.body as {
        apiKey?: string;
        apiSecret?: string;
        riskMode?: RiskMode;
      };
      
      // 连接交易所
      if (apiKey && apiSecret) {
        log.info('[Autopilot API] Connect request');
        const result = await autopilotService.connect(apiKey, apiSecret);
        
        if (!result.success) {
          return reply.status(400).send({ success: false, error: result.error });
        }
        
        return {
          success: true,
          exchange: result.exchange,
          permissions: result.permissions,
          balance: result.balance,
        };
      }
      
      return { success: true };
    } catch (e: any) {
      log.error(`[Autopilot API] Config failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 获取配置
  // ============================================================
  fastify.get('/autopilot/config', async (req, reply) => {
    try {
      const config = autopilotService.getConfig();
      
      if (!config) {
        return { config: null };
      }
      
      return {
        config: {
          exchange: config.exchange,
          riskMode: config.riskMode,
          maxPositions: config.maxPositions,
          maxLeverage: config.maxLeverage,
          riskPerTrade: config.riskPerTrade,
          dailyLossLimit: config.dailyLossLimit,
          maxDrawdown: config.maxDrawdown,
          connected: !!(config.apiKey && config.apiSecret),
        },
      };
    } catch (e: any) {
      log.error(`[Autopilot API] Get config failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 重置熔断
  // ============================================================
  fastify.post('/autopilot/reset-breakers', async (req, reply) => {
    try {
      log.info('[Autopilot API] Reset breakers request');
      autopilotService.resetBreakers();
      return { success: true };
    } catch (e: any) {
      log.error(`[Autopilot API] Reset breakers failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 获取交易历史记录
  // ============================================================
  fastify.get('/autopilot/trades', async (req, reply) => {
    try {
      const { limit = '50' } = req.query as { limit?: string };
      const trades = autopilotService.getTradeHistory(parseInt(limit, 10));
      
      return {
        success: true,
        trades,
        count: trades.length,
      };
    } catch (e: any) {
      log.error(`[Autopilot API] Get trades failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 获取市场扫描状态
  // ============================================================
  fastify.get('/autopilot/scanner', async (req, reply) => {
    try {
      const stats = marketScanner.getStats();
      const candidates = marketScanner.getCandidates();
      const allSymbols = marketScanner.getAllSymbols();
      
      return {
        stats,
        candidates: candidates.map(c => ({
          symbol: c.symbol,
          price: c.price,
          priceChange1m: c.priceChange1m,
          priceChange5m: c.priceChange5m,
          volumeSpike: c.volumeSpike,
          fundingRate: c.fundingRate,
          volumeRank: marketScanner.getVolumeRank(c.symbol),
        })),
        symbolCount: allSymbols.length,
        topSymbols: allSymbols.slice(0, 20),
      };
    } catch (e: any) {
      log.error(`[Autopilot API] Scanner status failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 获取单个币种 Ticker
  // ============================================================
  fastify.get('/autopilot/ticker/:symbol', async (req, reply) => {
    try {
      const { symbol } = req.params as { symbol: string };
      const ticker = marketScanner.getTicker(symbol);
      
      if (!ticker) {
        return reply.status(404).send({ success: false, error: 'Symbol not found' });
      }
      
      return {
        ticker,
        volumeRank: marketScanner.getVolumeRank(symbol),
      };
    } catch (e: any) {
      log.error(`[Autopilot API] Get ticker failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });

  // ============================================================
  // 获取所有 Ticker
  // ============================================================
  fastify.get('/autopilot/tickers', async (req, reply) => {
    try {
      const { limit = '50', sortBy = 'volume' } = req.query as { limit?: string; sortBy?: string };
      let tickers = marketScanner.getAllTickers();
      
      // 排序
      if (sortBy === 'priceChange') {
        tickers.sort((a, b) => Math.abs(b.priceChange1m) - Math.abs(a.priceChange1m));
      } else if (sortBy === 'volumeSpike') {
        tickers.sort((a, b) => b.volumeSpike - a.volumeSpike);
      } else {
        // 默认按成交量排名
        tickers.sort((a, b) => 
          marketScanner.getVolumeRank(a.symbol) - marketScanner.getVolumeRank(b.symbol)
        );
      }
      
      return {
        tickers: tickers.slice(0, parseInt(limit, 10)).map(t => ({
          ...t,
          volumeRank: marketScanner.getVolumeRank(t.symbol),
        })),
        total: tickers.length,
      };
    } catch (e: any) {
      log.error(`[Autopilot API] Get tickers failed: ${e.message}`, { error: e });
      return reply.status(500).send({ success: false, error: e.message });
    }
  });
}
