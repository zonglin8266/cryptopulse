import { startServer, gracefulShutdown } from './app.js';
import { log } from './utils/logger.js';

// 全局未捕获异常处理
process.on('uncaughtException', (error) => {
  log.error('💥 Uncaught Exception:', { error: error.message, stack: error.stack });
  // 不退出，继续运行
});

process.on('unhandledRejection', (reason, promise) => {
  log.error('💥 Unhandled Rejection:', { reason: String(reason) });
  // 不退出，继续运行
});

// 保存 keep-alive 定时器引用
let keepAliveTimer: NodeJS.Timeout | null = null;

// 启动服务器
startServer()
  .then(() => {
    log.info('🚀 CryptoPulse server started successfully');
    
    // Keep-alive: 每 30 秒确认事件循环正常
    keepAliveTimer = setInterval(() => {
      // 空操作保持事件循环活跃
    }, 30000);
  })
  .catch((error) => {
    log.error('Failed to start server', { error });
    process.exit(1);
  });

// 优雅退出处理函数
async function handleShutdown(signal: string): Promise<void> {
  log.info(`Received ${signal}, shutting down gracefully...`);
  
  // 清理 keep-alive 定时器
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
  
  try {
    // 等待所有资源清理完成 (最多 5 秒)
    const shutdownPromise = gracefulShutdown();
    const timeoutPromise = new Promise<void>((_, reject) => 
      setTimeout(() => reject(new Error('Shutdown timeout')), 5000)
    );
    
    await Promise.race([shutdownPromise, timeoutPromise]);
    log.info('✅ Graceful shutdown completed');
  } catch (error) {
    log.warn('⚠️ Shutdown timeout or error, forcing exit');
  }
  
  process.exit(0);
}

// 优雅退出
process.on('SIGINT', () => handleShutdown('SIGINT'));
process.on('SIGTERM', () => handleShutdown('SIGTERM'));
