import dotenv from 'dotenv';
dotenv.config();
/**
 * 支持的时间帧配置
 * 二元期权主要时间周期: 1m, 5m, 10m, 15m, 30m
 * 行情查看周期: 1h, 4h (仅用于图表展示，不用于信号生成)
 */
export const TIMEFRAMES = {
    M1: '1m',
    M5: '5m',
    M10: '10m',
    M15: '15m',
    M30: '30m',
    H1: '1h',
    H4: '4h',
};
// OKX 原生支持的周期 (candle1m, candle5m, candle15m, candle30m, candle1H, candle4H)
export const OKX_TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h'];
// 信号生成支持的周期
export const SIGNAL_TIMEFRAMES = ['1m', '3m', '5m', '10m', '15m', '30m'];
// 所有支持的周期 (包含聚合生成的 3m/10m 和行情周期 1h, 4h)
export const SUPPORTED_TIMEFRAMES = ['1m', '3m', '5m', '10m', '15m', '30m', '1h', '4h'];
// 历史接口每次懒加载的页大小（上限），防止一次性读取过多 1m 数据
export const HISTORY_PAGE_SIZE = {
    '1m': 1000,
    '3m': 1000,
    '5m': 1000,
    '10m': 500,
    '15m': 400,
    '30m': 300,
    '1h': 200,
    '4h': 100,
};
// 支持的币种 (内部使用，对应 OKX instId: BTC-USDT-SWAP)
export const SUPPORTED_SYMBOLS = ['BTCUSDT', 'ETHUSDT'];
// OKX instId 映射
export const OKX_INST_ID_MAP = {
    'BTCUSDT': 'BTC-USDT-SWAP',
    'ETHUSDT': 'ETH-USDT-SWAP',
};
// 10m 通过聚合 1m K线生成
/**
 * 时间帧对应的毫秒数
 */
export const TIMEFRAME_MS = {
    '1m': 1 * 60 * 1000,
    '3m': 3 * 60 * 1000,
    '5m': 5 * 60 * 1000,
    '10m': 10 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '30m': 30 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
};
export const config = {
    // 服务器配置
    server: {
        port: parseInt(process.env.PORT || '3005'), // 默认 3005，避免与其他项目冲突
        nodeEnv: process.env.NODE_ENV || 'development',
    },
    // Redis 配置
    redis: {
        url: process.env.REDIS_URL || 'redis://localhost:6379',
        keyPrefix: 'CP:', // CryptoPulse 前缀
    },
    // OKX 配置
    okx: {
        restBaseUrl: 'https://www.okx.com',
        wsBaseUrl: 'wss://ws.okx.com:8443/ws/v5/public',
        historyLimit: 1000,
    },
    // 默认配置
    defaults: {
        symbol: process.env.DEFAULT_SYMBOL || 'BTCUSDT',
        timeframe: process.env.DEFAULT_TIMEFRAME || '1m',
    },
    // 策略参数 - 多周期独立配置
    strategy: {
        // M1 策略 (1分钟期权) - 最严格
        '1m': {
            rsi: { period: 14, oversold: 25, overbought: 75 },
            bollinger: { period: 20, stdDev: 2 },
            ema: { fast: 9, slow: 21, trend: 50 },
        },
        // M5 策略 (5分钟期权)
        '5m': {
            rsi: { period: 14, oversold: 30, overbought: 70 },
            bollinger: { period: 20, stdDev: 2 },
            ema: { fast: 9, slow: 21, trend: 50 },
        },
        // M15 策略 (15分钟期权)
        '15m': {
            rsi: { period: 14, oversold: 35, overbought: 65 },
            bollinger: { period: 20, stdDev: 2 },
            ema: { fast: 9, slow: 21, trend: 50 },
        },
        // M30 策略 (30分钟期权) - 最宽松
        '30m': {
            rsi: { period: 14, oversold: 35, overbought: 65 },
            bollinger: { period: 20, stdDev: 2 },
            ema: { fast: 9, slow: 21, trend: 50 },
        },
        // 默认策略 (兼容旧代码)
        rsi: {
            period: parseInt(process.env.RSI_PERIOD || '14'),
            oversold: parseInt(process.env.RSI_OVERSOLD || '30'),
            overbought: parseInt(process.env.RSI_OVERBOUGHT || '70'),
        },
        bollinger: {
            period: parseInt(process.env.BB_PERIOD || '20'),
            stdDev: parseInt(process.env.BB_STD_DEV || '2'),
        },
    },
    // 实时推送配置
    broadcast: {
        tickInterval: 250, // 毫秒
    },
    // 日志配置
    log: {
        level: process.env.LOG_LEVEL || 'info',
    },
};
// 导出策略参数的快捷访问
export const STRATEGY_PARAMS = {
    '1m': {
        oversold: config.strategy['1m'].rsi.oversold,
        overbought: config.strategy['1m'].rsi.overbought,
    },
    '3m': {
        oversold: 30,
        overbought: 70,
    },
    '5m': {
        oversold: config.strategy['5m'].rsi.oversold,
        overbought: config.strategy['5m'].rsi.overbought,
    },
    '10m': {
        oversold: 32, // 10m 使用中间值
        overbought: 68,
    },
    '15m': {
        oversold: config.strategy['15m'].rsi.oversold,
        overbought: config.strategy['15m'].rsi.overbought,
    },
    '30m': {
        oversold: config.strategy['30m'].rsi.oversold,
        overbought: config.strategy['30m'].rsi.overbought,
    },
    '1h': {
        oversold: 35,
        overbought: 65,
    },
    '4h': {
        oversold: 35,
        overbought: 65,
    },
};
