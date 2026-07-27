/**
 * StrategyEngine - 统一策略引擎
 *
 * 核心职责:
 * 1. 因子库定义 (RSI、上插针、缩量等)
 * 2. Regime 分类算法
 * 3. 时段判断
 * 4. 信号生成
 * 5. 回测执行
 *
 * 被以下服务复用:
 * - 实时信号触发 (ConfigurableStrategyService)
 * - 智能挖掘 (GridBacktestService)
 * - 深度模拟 (DeepSimService)
 */
import { RSI, ATR, EMA, BollingerBands, MACD, Stochastic, CCI, ADX, WilliamsR, PSAR, OBV } from 'technicalindicators';
import { log } from '../utils/logger.js';
import { REGIME_CONFIG } from '../config/regime.js';
// ============================================================
// 配置常量 - 使用生产环境统一配置
// ============================================================
// ============================================================
// StrategyEngine 实现
// ============================================================
export class StrategyEngine {
    static instance;
    constructor() { }
    static getInstance() {
        if (!StrategyEngine.instance) {
            StrategyEngine.instance = new StrategyEngine();
        }
        return StrategyEngine.instance;
    }
    // ============================================================
    // 因子库
    // ============================================================
    getFactorLibrary(ctx) {
        return {
            // ========== RSI 因子 ==========
            'RSI_OVERBOUGHT': {
                id: 'RSI_OVERBOUGHT', name: 'RSI超买',
                logic: (i, _, val) => ctx.indicators['rsi'][i] > val ? -1 : 0
            },
            'RSI_OVERSOLD': {
                id: 'RSI_OVERSOLD', name: 'RSI超卖',
                logic: (i, _, val) => ctx.indicators['rsi'][i] < val ? 1 : 0
            },
            // RSI回升确认做多 - 等待RSI从超卖区回升确认（业界最佳实践）
            // Charles Schwab: "wait until the RSI moves back above 30 before buying"
            'RSI_REVERSAL_UP': {
                id: 'RSI_REVERSAL_UP', name: 'RSI超卖回升',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const rsi = ctx.indicators['rsi'];
                    // 前一根RSI在超卖区，当前RSI回升到阈值以上 = 确认反转
                    if (rsi[i - 1] < val && rsi[i] >= val)
                        return 1;
                    return 0;
                }
            },
            // RSI回落确认做空 - 等待RSI从超买区回落确认
            'RSI_REVERSAL_DOWN': {
                id: 'RSI_REVERSAL_DOWN', name: 'RSI超买回落',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const rsi = ctx.indicators['rsi'];
                    // 前一根RSI在超买区，当前RSI回落到阈值以下 = 确认反转
                    if (rsi[i - 1] > val && rsi[i] <= val)
                        return -1;
                    return 0;
                }
            },
            // RSI企稳做多 - RSI超卖且开始回升（较宽松）
            'RSI_OVERSOLD_STABLE': {
                id: 'RSI_OVERSOLD_STABLE', name: 'RSI超卖企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const rsi = ctx.indicators['rsi'];
                    // RSI超卖 且 RSI开始回升
                    if (rsi[i] < val && rsi[i] > rsi[i - 1])
                        return 1;
                    return 0;
                }
            },
            // RSI企稳做空 - RSI超买且开始回落
            'RSI_OVERBOUGHT_STABLE': {
                id: 'RSI_OVERBOUGHT_STABLE', name: 'RSI超买企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const rsi = ctx.indicators['rsi'];
                    // RSI超买 且 RSI开始回落
                    if (rsi[i] > val && rsi[i] < rsi[i - 1])
                        return -1;
                    return 0;
                }
            },
            // ========== 动量因子 ==========
            'MOM_PUMP': {
                id: 'MOM_PUMP', name: '动量急涨',
                logic: (i, _, val) => {
                    if (i < 5)
                        return 0;
                    const mom = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    return mom > val ? -1 : 0;
                }
            },
            'MOM_DUMP': {
                id: 'MOM_DUMP', name: '动量急跌',
                logic: (i, _, val) => {
                    if (i < 5)
                        return 0;
                    const mom = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    return mom < -val ? 1 : 0;
                }
            },
            // 动量急跌减缓 - 下跌动量正在减弱，适合吃涂
            'MOM_DUMP_SLOWING': {
                id: 'MOM_DUMP_SLOWING', name: '下跌动量减缓',
                logic: (i, _, val) => {
                    if (i < 6)
                        return 0;
                    const momNow = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    const momPrev = (ctx.closes[i - 1] - ctx.closes[i - 6]) / ctx.closes[i - 6] * 100;
                    // 当前下跌动量 < 阈值，且比前一根减弱
                    if (momNow < -val && momNow > momPrev)
                        return 1;
                    return 0;
                }
            },
            // 动量急涨减缓 - 上涨动量正在减弱
            'MOM_PUMP_SLOWING': {
                id: 'MOM_PUMP_SLOWING', name: '上涨动量减缓',
                logic: (i, _, val) => {
                    if (i < 6)
                        return 0;
                    const momNow = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    const momPrev = (ctx.closes[i - 1] - ctx.closes[i - 6]) / ctx.closes[i - 6] * 100;
                    // 当前上涨动量 > 阈值，且比前一根减弱
                    if (momNow > val && momNow < momPrev)
                        return -1;
                    return 0;
                }
            },
            // 极端下跌过滤 - 正在急跌中，不应做多（返回0表示过滤失败）
            'NOT_IN_DUMP': {
                id: 'NOT_IN_DUMP', name: '非急跌中',
                logic: (i, _, val) => {
                    if (i < 5)
                        return 2;
                    const mom = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    // 如果动量 < -val，表示正在急跌，不应做多
                    return mom >= -val ? 2 : 0; // 2 = 过滤通过，0 = 过滤失败
                }
            },
            // 极端上涨过滤 - 正在急涨中，不应做空
            'NOT_IN_PUMP': {
                id: 'NOT_IN_PUMP', name: '非急涨中',
                logic: (i, _, val) => {
                    if (i < 5)
                        return 2;
                    const mom = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    // 如果动量 > val，表示正在急涨，不应做空
                    return mom <= val ? 2 : 0;
                }
            },
            'MOM_LONG': {
                id: 'MOM_LONG', name: '长周期动量',
                logic: (i, _, val) => {
                    if (i < 20)
                        return 0;
                    const mom = (ctx.closes[i] - ctx.closes[i - 20]) / ctx.closes[i - 20] * 100;
                    return mom > val ? -1 : (mom < -val ? 1 : 0);
                }
            },
            // ========== 顺势因子 (跟随趋势) ==========
            // 动量顺势做多 - 上涨动量 + 继续做多
            'MOM_TREND_LONG': {
                id: 'MOM_TREND_LONG', name: '动量顺势做多',
                logic: (i, _, val) => {
                    if (i < 6)
                        return 0;
                    const momNow = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    const momPrev = (ctx.closes[i - 1] - ctx.closes[i - 6]) / ctx.closes[i - 6] * 100;
                    // 动量为正 + 动量加速 (趋势加强)
                    if (momNow > val && momNow > momPrev)
                        return 1;
                    return 0;
                }
            },
            // 动量顺势做空 - 下跌动量 + 继续做空
            'MOM_TREND_SHORT': {
                id: 'MOM_TREND_SHORT', name: '动量顺势做空',
                logic: (i, _, val) => {
                    if (i < 6)
                        return 0;
                    const momNow = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    const momPrev = (ctx.closes[i - 1] - ctx.closes[i - 6]) / ctx.closes[i - 6] * 100;
                    // 动量为负 + 动量加速 (趋势加强)
                    if (momNow < -val && momNow < momPrev)
                        return -1;
                    return 0;
                }
            },
            // RSI顺势做多 - RSI在中位以上且上升 (趋势延续)
            'RSI_TREND_LONG': {
                id: 'RSI_TREND_LONG', name: 'RSI顺势做多',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const rsi = ctx.indicators['rsi'];
                    // RSI > 50 且 RSI 上升 且 RSI < val (没达超买)
                    if (rsi[i] > 50 && rsi[i] < val && rsi[i] > rsi[i - 1])
                        return 1;
                    return 0;
                }
            },
            // RSI顺势做空 - RSI在中位以下且下降 (趋势延续)
            'RSI_TREND_SHORT': {
                id: 'RSI_TREND_SHORT', name: 'RSI顺势做空',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const rsi = ctx.indicators['rsi'];
                    // RSI < 50 且 RSI 下降 且 RSI > val (没达超卖)
                    if (rsi[i] < 50 && rsi[i] > val && rsi[i] < rsi[i - 1])
                        return -1;
                    return 0;
                }
            },
            // 价格突破EMA顺势做多 - 价格上穿EMA后继续上涨
            'EMA_BREAKOUT_LONG': {
                id: 'EMA_BREAKOUT_LONG', name: 'EMA突破做多',
                logic: (i) => {
                    if (i < 2)
                        return 0;
                    const ema20 = ctx.indicators['ema20'];
                    // 前一根在EMA下方，当前根突破EMA
                    if (ctx.closes[i - 1] < ema20[i - 1] && ctx.closes[i] > ema20[i])
                        return 1;
                    return 0;
                }
            },
            // 价格跌破EMA顺势做空
            'EMA_BREAKOUT_SHORT': {
                id: 'EMA_BREAKOUT_SHORT', name: 'EMA跌破做空',
                logic: (i) => {
                    if (i < 2)
                        return 0;
                    const ema20 = ctx.indicators['ema20'];
                    // 前一根在EMA上方，当前根跌破EMA
                    if (ctx.closes[i - 1] > ema20[i - 1] && ctx.closes[i] < ema20[i])
                        return -1;
                    return 0;
                }
            },
            // BB中轨顺势做多 - 价格在中轨上方且距离中轨不远 (回踌EMA后继续上涨)
            'BB_MID_BOUNCE_LONG': {
                id: 'BB_MID_BOUNCE_LONG', name: 'BB中轨反弹做多',
                logic: (i) => {
                    if (i < 2)
                        return 0;
                    const bb_mid = ctx.indicators['bb_middle'];
                    const bb_upper = ctx.indicators['bb_upper'];
                    const bb_lower = ctx.indicators['bb_lower'];
                    const bbWidth = bb_upper[i] - bb_lower[i];
                    // 价格从上方回踌到中轨附近，然后反弹
                    const nearMid = Math.abs(ctx.closes[i - 1] - bb_mid[i - 1]) < bbWidth * 0.1;
                    const bounceUp = ctx.closes[i] > ctx.closes[i - 1] && ctx.closes[i] > bb_mid[i];
                    if (nearMid && bounceUp)
                        return 1;
                    return 0;
                }
            },
            // BB中轨顺势做空
            'BB_MID_BOUNCE_SHORT': {
                id: 'BB_MID_BOUNCE_SHORT', name: 'BB中轨反弹做空',
                logic: (i) => {
                    if (i < 2)
                        return 0;
                    const bb_mid = ctx.indicators['bb_middle'];
                    const bb_upper = ctx.indicators['bb_upper'];
                    const bb_lower = ctx.indicators['bb_lower'];
                    const bbWidth = bb_upper[i] - bb_lower[i];
                    // 价格从下方反弹到中轨附近，然后回落
                    const nearMid = Math.abs(ctx.closes[i - 1] - bb_mid[i - 1]) < bbWidth * 0.1;
                    const bounceDown = ctx.closes[i] < ctx.closes[i - 1] && ctx.closes[i] < bb_mid[i];
                    if (nearMid && bounceDown)
                        return -1;
                    return 0;
                }
            },
            // Stoch顺势做多 - %K在中位上方且金叉
            'STOCH_TREND_LONG': {
                id: 'STOCH_TREND_LONG', name: 'Stoch顺势做多',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const k = ctx.indicators['stoch_k'];
                    const d = ctx.indicators['stoch_d'];
                    if (k[i] === undefined || d[i] === undefined)
                        return 0;
                    // %K > 50 且 %K > val (如 60)，且%K上穿%D (金叉)
                    const prevK = k[i - 1];
                    const prevD = d[i - 1];
                    if (k[i] > val && prevK <= prevD && k[i] > d[i])
                        return 1;
                    return 0;
                }
            },
            // Stoch顺势做空 - %K在中位下方且死叉
            'STOCH_TREND_SHORT': {
                id: 'STOCH_TREND_SHORT', name: 'Stoch顺势做空',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const k = ctx.indicators['stoch_k'];
                    const d = ctx.indicators['stoch_d'];
                    if (k[i] === undefined || d[i] === undefined)
                        return 0;
                    // %K < 50 且 %K < val (如 40)，且%K下穿%D (死叉)
                    const prevK = k[i - 1];
                    const prevD = d[i - 1];
                    if (k[i] < val && prevK >= prevD && k[i] < d[i])
                        return -1;
                    return 0;
                }
            },
            // ========== 插针因子 ==========
            'PIN_SHORT': {
                id: 'PIN_SHORT', name: '上插针',
                logic: (i, _, val) => {
                    const o = ctx.opens[i];
                    const h = ctx.highs[i];
                    const l = ctx.lows[i];
                    const c = ctx.closes[i];
                    const body = Math.abs(c - o);
                    const upperWick = h - Math.max(o, c);
                    const range = h - l;
                    if (range === 0 || body === 0)
                        return 0;
                    // 上影线 > 实体*N倍，且收盘在下半部
                    if (upperWick > body * val && c < (h + l) / 2)
                        return -1;
                    return 0;
                }
            },
            'PIN_LONG': {
                id: 'PIN_LONG', name: '下插针',
                logic: (i, _, val) => {
                    const o = ctx.opens[i];
                    const h = ctx.highs[i];
                    const l = ctx.lows[i];
                    const c = ctx.closes[i];
                    const body = Math.abs(c - o);
                    const lowerWick = Math.min(o, c) - l;
                    const range = h - l;
                    if (range === 0 || body === 0)
                        return 0;
                    // 下影线 > 实体*N倍，且收盘在上半部
                    if (lowerWick > body * val && c > (h + l) / 2)
                        return 1;
                    return 0;
                }
            },
            // ========== 成交量因子 ==========
            'VOL_SHRINK': {
                id: 'VOL_SHRINK', name: '缩量',
                logic: (i, _, val) => {
                    if (i < 20)
                        return 0;
                    const avg = ctx.volumes.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20;
                    return ctx.volumes[i] < avg * val ? 2 : 0; // 2 = 过滤因子
                }
            },
            'VOL_SPIKE': {
                id: 'VOL_SPIKE', name: '放量',
                logic: (i, _, val) => {
                    if (i < 20)
                        return 0;
                    const avg = ctx.volumes.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20;
                    return ctx.volumes[i] > avg * val ? 2 : 0;
                }
            },
            // ========== 布林带因子 ==========
            'BB_UPPER': {
                id: 'BB_UPPER', name: 'BB上轨',
                logic: (i) => {
                    const bbUpper = ctx.indicators['bb_upper'][i];
                    // 防止 undefined 或 0 导致误触发
                    if (!bbUpper || bbUpper === 0)
                        return 0;
                    return ctx.closes[i] > bbUpper ? -1 : 0;
                }
            },
            'BB_LOWER': {
                id: 'BB_LOWER', name: 'BB下轨',
                logic: (i) => {
                    const bbLower = ctx.indicators['bb_lower'][i];
                    // 防止 undefined 或 0 导致误触发
                    if (!bbLower || bbLower === 0)
                        return 0;
                    return ctx.closes[i] < bbLower ? 1 : 0;
                }
            },
            // BB上轨回落确认做空 - 从上轨区回落
            'BB_UPPER_REVERSAL': {
                id: 'BB_UPPER_REVERSAL', name: 'BB上轨回落',
                logic: (i) => {
                    if (i < 2)
                        return 0;
                    const bb_upper = ctx.indicators['bb_upper'];
                    // 前一根在上轨之上，当前根回落到上轨之下 = 确认反转
                    if (ctx.closes[i - 1] > bb_upper[i - 1] && ctx.closes[i] <= bb_upper[i])
                        return -1;
                    return 0;
                }
            },
            // BB下轨回升确认做多 - 从下轨区回升
            'BB_LOWER_REVERSAL': {
                id: 'BB_LOWER_REVERSAL', name: 'BB下轨回升',
                logic: (i) => {
                    if (i < 2)
                        return 0;
                    const bb_lower = ctx.indicators['bb_lower'];
                    // 前一根在下轨之下，当前根回升到下轨之上 = 确认反转
                    if (ctx.closes[i - 1] < bb_lower[i - 1] && ctx.closes[i] >= bb_lower[i])
                        return 1;
                    return 0;
                }
            },
            // BB上轨企稳做空 - 在上轨之上且价格开始下跌
            'BB_UPPER_STABLE': {
                id: 'BB_UPPER_STABLE', name: 'BB上轨企稳',
                logic: (i) => {
                    if (i < 2)
                        return 0;
                    const bb_upper = ctx.indicators['bb_upper'];
                    // 在上轨之上 且 价格开始回落
                    if (ctx.closes[i] > bb_upper[i] && ctx.closes[i] < ctx.closes[i - 1])
                        return -1;
                    return 0;
                }
            },
            // BB下轨企稳做多 - 在下轨之下且价格开始上涨
            'BB_LOWER_STABLE': {
                id: 'BB_LOWER_STABLE', name: 'BB下轨企稳',
                logic: (i) => {
                    if (i < 2)
                        return 0;
                    const bb_lower = ctx.indicators['bb_lower'];
                    // 在下轨之下 且 价格开始回升
                    if (ctx.closes[i] < bb_lower[i] && ctx.closes[i] > ctx.closes[i - 1])
                        return 1;
                    return 0;
                }
            },
            'BB_SQUEEZE': {
                id: 'BB_SQUEEZE', name: 'BB收窄',
                logic: (i, _, val) => {
                    const width = (ctx.indicators['bb_upper'][i] - ctx.indicators['bb_lower'][i]) / ctx.closes[i] * 100;
                    return width < val ? 2 : 0;
                }
            },
            // ========== ATR 因子 ==========
            'ATR_HIGH': {
                id: 'ATR_HIGH', name: '高波动',
                logic: (i, _, val) => {
                    if (i < 20)
                        return 0; // 需要足够数据计算平均值
                    const atr = ctx.indicators['atr'];
                    const sliceData = atr.slice(i - 20, i);
                    const avg = sliceData.reduce((a, b) => a + b, 0) / sliceData.length;
                    return atr[i] > avg * val ? 2 : 0;
                }
            },
            'ATR_LOW': {
                id: 'ATR_LOW', name: '低波动',
                logic: (i, _, val) => {
                    if (i < 20)
                        return 0; // 需要足够数据计算平均值
                    const atr = ctx.indicators['atr'];
                    const sliceData = atr.slice(i - 20, i);
                    const avg = sliceData.reduce((a, b) => a + b, 0) / sliceData.length;
                    return atr[i] < avg * val ? 2 : 0;
                }
            },
            // ========== EMA 因子 ==========
            'EMA_ABOVE': {
                id: 'EMA_ABOVE', name: '价格在EMA上',
                logic: (i) => ctx.closes[i] > ctx.indicators['ema20'][i] ? 2 : 0
            },
            'EMA_BELOW': {
                id: 'EMA_BELOW', name: '价格在EMA下',
                logic: (i) => ctx.closes[i] < ctx.indicators['ema20'][i] ? 2 : 0
            },
            // ========== 斜率因子 ==========
            'SLOPE_UP': {
                id: 'SLOPE_UP', name: 'EMA斜率向上',
                logic: (i, _, val) => {
                    if (i < 5)
                        return 0;
                    const slope = (ctx.indicators['ema20'][i] - ctx.indicators['ema20'][i - 5]) / ctx.indicators['ema20'][i - 5] * 100;
                    return slope > val ? 2 : 0;
                }
            },
            'SLOPE_DOWN': {
                id: 'SLOPE_DOWN', name: 'EMA斜率向下',
                logic: (i, _, val) => {
                    if (i < 5)
                        return 0;
                    const slope = (ctx.indicators['ema20'][i] - ctx.indicators['ema20'][i - 5]) / ctx.indicators['ema20'][i - 5] * 100;
                    return slope < -val ? 2 : 0;
                }
            },
            // ========== K线形态因子 ==========
            'DOJI': {
                id: 'DOJI', name: '十字星',
                logic: (i, _, val) => {
                    const o = ctx.opens[i];
                    const h = ctx.highs[i];
                    const l = ctx.lows[i];
                    const c = ctx.closes[i];
                    const body = Math.abs(c - o);
                    const range = h - l;
                    if (range === 0)
                        return 0;
                    return (body / range) < val ? 2 : 0; // val 一般 0.1
                }
            },
            'BIG_BULL': {
                id: 'BIG_BULL', name: '大阳线',
                logic: (i, _, val) => {
                    const o = ctx.opens[i];
                    const h = ctx.highs[i];
                    const l = ctx.lows[i];
                    const c = ctx.closes[i];
                    const body = c - o;
                    const range = h - l;
                    if (range === 0)
                        return 0;
                    return (body / range) > val && c > o ? 2 : 0;
                }
            },
            'BIG_BEAR': {
                id: 'BIG_BEAR', name: '大阴线',
                logic: (i, _, val) => {
                    const o = ctx.opens[i];
                    const h = ctx.highs[i];
                    const l = ctx.lows[i];
                    const c = ctx.closes[i];
                    const body = o - c;
                    const range = h - l;
                    if (range === 0)
                        return 0;
                    return (body / range) > val && c < o ? 2 : 0;
                }
            },
            'HAMMER': {
                id: 'HAMMER', name: '锤子线',
                logic: (i, _, val) => {
                    const o = ctx.opens[i];
                    const h = ctx.highs[i];
                    const l = ctx.lows[i];
                    const c = ctx.closes[i];
                    const body = Math.abs(c - o);
                    const lowerWick = Math.min(o, c) - l;
                    const upperWick = h - Math.max(o, c);
                    const range = h - l;
                    if (range === 0 || body === 0)
                        return 0;
                    // 下影线 > 实体*N倍，上影线很短，收盘接近高点
                    if (lowerWick > body * val && upperWick < body * 0.5)
                        return 2;
                    return 0;
                }
            },
            // ========== 支撑压力因子 ==========
            'NEAR_HIGH': {
                id: 'NEAR_HIGH', name: '接近日高',
                logic: (i, _, val) => {
                    const start = Math.max(0, i - 1440); // 24h * 60min
                    const dayHigh = Math.max(...ctx.highs.slice(start, i));
                    const dist = (dayHigh - ctx.closes[i]) / ctx.closes[i] * 100;
                    return dist < val ? -1 : 0; // 接近高点做空
                }
            },
            'NEAR_LOW': {
                id: 'NEAR_LOW', name: '接近日低',
                logic: (i, _, val) => {
                    const start = Math.max(0, i - 1440);
                    const dayLow = Math.min(...ctx.lows.slice(start, i));
                    const dist = (ctx.closes[i] - dayLow) / ctx.closes[i] * 100;
                    return dist < val ? 1 : 0; // 接近低点做多
                }
            },
            // ========== 时段因子 ==========
            'SESSION_ASIA': {
                id: 'SESSION_ASIA', name: '亚盘',
                logic: (i) => {
                    const h = new Date(ctx.times[i]).getUTCHours();
                    return (h >= 0 && h < 8) ? 2 : 0;
                }
            },
            'SESSION_EUROPE': {
                id: 'SESSION_EUROPE', name: '欧盘',
                logic: (i) => {
                    const h = new Date(ctx.times[i]).getUTCHours();
                    return (h >= 8 && h < 14) ? 2 : 0;
                }
            },
            'SESSION_US': {
                id: 'SESSION_US', name: '美盘',
                logic: (i) => {
                    const h = new Date(ctx.times[i]).getUTCHours();
                    return (h >= 14 && h < 21) ? 2 : 0;
                }
            },
            'EXCLUDE_ASIA': {
                id: 'EXCLUDE_ASIA', name: '排除亚盘',
                logic: (i) => {
                    const h = new Date(ctx.times[i]).getUTCHours();
                    return (h >= 0 && h < 8) ? 0 : 2;
                }
            },
            'SESSION_LATE': {
                id: 'SESSION_LATE', name: '晚间',
                logic: (i) => {
                    const h = new Date(ctx.times[i]).getUTCHours();
                    // 晚间: 21:00-23:59 UTC (h < 0 永远不成立，已移除)
                    return h >= 21 ? 2 : 0;
                }
            },
            // ========== 行情因子 - 简化为3种 (v4.0) ==========
            'REGIME_BULLISH': {
                id: 'REGIME_BULLISH', name: '上涨行情',
                logic: (i) => {
                    const r = ctx.indicators['regime'][i];
                    return r === 'BULLISH' ? 2 : 0;
                }
            },
            'REGIME_BEARISH': {
                id: 'REGIME_BEARISH', name: '下跌行情',
                logic: (i) => {
                    const r = ctx.indicators['regime'][i];
                    return r === 'BEARISH' ? 2 : 0;
                }
            },
            'REGIME_SIDEWAYS': {
                id: 'REGIME_SIDEWAYS', name: '震荡行情',
                logic: (i) => {
                    const r = ctx.indicators['regime'][i];
                    return r === 'SIDEWAYS' ? 2 : 0;
                }
            },
            // ========== 合约专用因子 ==========
            // 短线动量 - 1分钟级别
            'PRICE_PUMP_1M': {
                id: 'PRICE_PUMP_1M', name: '1分钟急涨',
                logic: (i, _, val) => {
                    if (i < 1)
                        return 0;
                    const mom = (ctx.closes[i] - ctx.closes[i - 1]) / ctx.closes[i - 1] * 100;
                    return mom > val ? -1 : 0; // 涨得太快，反转做空
                }
            },
            'PRICE_DUMP_1M': {
                id: 'PRICE_DUMP_1M', name: '1分钟急跌',
                logic: (i, _, val) => {
                    if (i < 1)
                        return 0;
                    const mom = (ctx.closes[i] - ctx.closes[i - 1]) / ctx.closes[i - 1] * 100;
                    return mom < -val ? 1 : 0; // 跌得太快，反转做多
                }
            },
            // 3分钟动量
            'PRICE_PUMP_3M': {
                id: 'PRICE_PUMP_3M', name: '3分钟急涨',
                logic: (i, _, val) => {
                    if (i < 3)
                        return 0;
                    const mom = (ctx.closes[i] - ctx.closes[i - 3]) / ctx.closes[i - 3] * 100;
                    return mom > val ? -1 : 0;
                }
            },
            'PRICE_DUMP_3M': {
                id: 'PRICE_DUMP_3M', name: '3分钟急跌',
                logic: (i, _, val) => {
                    if (i < 3)
                        return 0;
                    const mom = (ctx.closes[i] - ctx.closes[i - 3]) / ctx.closes[i - 3] * 100;
                    return mom < -val ? 1 : 0;
                }
            },
            // 突破因子
            'BREAKOUT_HIGH': {
                id: 'BREAKOUT_HIGH', name: '突破前N根高点',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 20;
                    if (i < n)
                        return 0;
                    const recentHigh = Math.max(...ctx.highs.slice(i - n, i));
                    return ctx.closes[i] > recentHigh ? 1 : 0; // 突破做多
                }
            },
            'BREAKOUT_LOW': {
                id: 'BREAKOUT_LOW', name: '突破前N根低点',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 20;
                    if (i < n)
                        return 0;
                    const recentLow = Math.min(...ctx.lows.slice(i - n, i));
                    return ctx.closes[i] < recentLow ? -1 : 0; // 突破做空
                }
            },
            // 突破反转 - 假突破回拉
            'FAKE_BREAKOUT_HIGH': {
                id: 'FAKE_BREAKOUT_HIGH', name: '假突破高点',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 20;
                    if (i < n + 1)
                        return 0;
                    const recentHigh = Math.max(...ctx.highs.slice(i - n - 1, i - 1));
                    // 前一根突破高点，当前根收回来
                    if (ctx.highs[i - 1] > recentHigh && ctx.closes[i] < recentHigh)
                        return -1;
                    return 0;
                }
            },
            'FAKE_BREAKOUT_LOW': {
                id: 'FAKE_BREAKOUT_LOW', name: '假突破低点',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 20;
                    if (i < n + 1)
                        return 0;
                    const recentLow = Math.min(...ctx.lows.slice(i - n - 1, i - 1));
                    if (ctx.lows[i - 1] < recentLow && ctx.closes[i] > recentLow)
                        return 1;
                    return 0;
                }
            },
            // 连续涨跌
            'CONSECUTIVE_UP': {
                id: 'CONSECUTIVE_UP', name: '连续N根阳线',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 3;
                    if (i < n)
                        return 0;
                    for (let j = 0; j < n; j++) {
                        if (ctx.closes[i - j] <= ctx.opens[i - j])
                            return 0;
                    }
                    return -1; // 连涨后反转做空
                }
            },
            'CONSECUTIVE_DOWN': {
                id: 'CONSECUTIVE_DOWN', name: '连续N根阴线',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 3;
                    if (i < n)
                        return 0;
                    for (let j = 0; j < n; j++) {
                        if (ctx.closes[i - j] >= ctx.opens[i - j])
                            return 0;
                    }
                    return 1; // 连跌后反转做多
                }
            },
            // 成交量突增 + 价格反向
            'VOL_CLIMAX_SELL': {
                id: 'VOL_CLIMAX_SELL', name: '缩量急跌后反弹',
                logic: (i, _, val) => {
                    if (i < 20)
                        return 0;
                    const avgVol = ctx.volumes.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20;
                    const volSpike = ctx.volumes[i] > avgVol * val;
                    const priceDown = ctx.closes[i] < ctx.opens[i];
                    const bigDrop = (ctx.opens[i] - ctx.closes[i]) / ctx.opens[i] * 100 > 0.5;
                    if (volSpike && priceDown && bigDrop)
                        return 1; // 放量急跌反弹做多
                    return 0;
                }
            },
            'VOL_CLIMAX_BUY': {
                id: 'VOL_CLIMAX_BUY', name: '缩量急涨后回调',
                logic: (i, _, val) => {
                    if (i < 20)
                        return 0;
                    const avgVol = ctx.volumes.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20;
                    const volSpike = ctx.volumes[i] > avgVol * val;
                    const priceUp = ctx.closes[i] > ctx.opens[i];
                    const bigRise = (ctx.closes[i] - ctx.opens[i]) / ctx.opens[i] * 100 > 0.5;
                    if (volSpike && priceUp && bigRise)
                        return -1; // 放量急涨回调做空
                    return 0;
                }
            },
            // RSI 背离
            // 改进版：背离 + RSI转向确认（动量转向才入场）
            'RSI_BULL_DIV': {
                id: 'RSI_BULL_DIV', name: 'RSI底背离',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 10;
                    if (i < n + 1)
                        return 0; // 需要额外1根K线判断转向
                    const rsi = ctx.indicators['rsi'];
                    // 1. 价格创新低
                    const priceNewLow = ctx.closes[i] < Math.min(...ctx.closes.slice(i - n, i));
                    // 2. RSI没创新低（背离）
                    const rsiNotNewLow = rsi[i] > Math.min(...rsi.slice(i - n, i));
                    // 3. RSI开始上升（动量转向确认）✨ 关键改进
                    const rsiTurningUp = rsi[i] > rsi[i - 1];
                    if (priceNewLow && rsiNotNewLow && rsi[i] < 40 && rsiTurningUp)
                        return 1;
                    return 0;
                }
            },
            'RSI_BEAR_DIV': {
                id: 'RSI_BEAR_DIV', name: 'RSI顶背离',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 10;
                    if (i < n + 1)
                        return 0; // 需要额外1根K线判断转向
                    const rsi = ctx.indicators['rsi'];
                    // 1. 价格创新高
                    const priceNewHigh = ctx.closes[i] > Math.max(...ctx.closes.slice(i - n, i));
                    // 2. RSI没创新高（背离）
                    const rsiNotNewHigh = rsi[i] < Math.max(...rsi.slice(i - n, i));
                    // 3. RSI开始下降（动量转向确认）✨ 关键改进
                    const rsiTurningDown = rsi[i] < rsi[i - 1];
                    if (priceNewHigh && rsiNotNewHigh && rsi[i] > 60 && rsiTurningDown)
                        return -1;
                    return 0;
                }
            },
            // ========== Stochastic 因子 ==========
            'STOCH_OVERSOLD': {
                id: 'STOCH_OVERSOLD', name: 'Stoch超卖',
                logic: (i, _, val) => {
                    const k = ctx.indicators['stoch_k'][i];
                    const d = ctx.indicators['stoch_d'][i];
                    if (k === undefined || d === undefined)
                        return 0;
                    // %K < val 且 %K 上穿 %D (金叉)
                    if (k < val && i > 0) {
                        const prevK = ctx.indicators['stoch_k'][i - 1];
                        const prevD = ctx.indicators['stoch_d'][i - 1];
                        if (prevK <= prevD && k > d)
                            return 1; // 超卖区金叉做多
                    }
                    return 0;
                }
            },
            'STOCH_OVERBOUGHT': {
                id: 'STOCH_OVERBOUGHT', name: 'Stoch超买',
                logic: (i, _, val) => {
                    const k = ctx.indicators['stoch_k'][i];
                    const d = ctx.indicators['stoch_d'][i];
                    if (k === undefined || d === undefined)
                        return 0;
                    // %K > val 且 %K 下穿 %D (死叉)
                    if (k > val && i > 0) {
                        const prevK = ctx.indicators['stoch_k'][i - 1];
                        const prevD = ctx.indicators['stoch_d'][i - 1];
                        if (prevK >= prevD && k < d)
                            return -1; // 超买区死叉做空
                    }
                    return 0;
                }
            },
            // Stochastic回升确认做多 - %K从超卖区回升到阈值以上
            'STOCH_REVERSAL_UP': {
                id: 'STOCH_REVERSAL_UP', name: 'Stoch超卖回升',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const k = ctx.indicators['stoch_k'];
                    if (k[i] === undefined)
                        return 0;
                    // 前一根%K在超卖区，当前%K回升到阈值以上
                    if (k[i - 1] < val && k[i] >= val)
                        return 1;
                    return 0;
                }
            },
            // Stochastic回落确认做空 - %K从超买区回落到阈值以下
            'STOCH_REVERSAL_DOWN': {
                id: 'STOCH_REVERSAL_DOWN', name: 'Stoch超买回落',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const k = ctx.indicators['stoch_k'];
                    if (k[i] === undefined)
                        return 0;
                    // 前一根%K在超买区，当前%K回落到阈值以下
                    if (k[i - 1] > val && k[i] <= val)
                        return -1;
                    return 0;
                }
            },
            // Stochastic企稳做多 - %K超卖且开始回升
            'STOCH_OVERSOLD_STABLE': {
                id: 'STOCH_OVERSOLD_STABLE', name: 'Stoch超卖企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const k = ctx.indicators['stoch_k'];
                    if (k[i] === undefined)
                        return 0;
                    // %K超卖 且 %K开始回升
                    if (k[i] < val && k[i] > k[i - 1])
                        return 1;
                    return 0;
                }
            },
            // Stochastic企稳做空 - %K超买且开始回落
            'STOCH_OVERBOUGHT_STABLE': {
                id: 'STOCH_OVERBOUGHT_STABLE', name: 'Stoch超买企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const k = ctx.indicators['stoch_k'];
                    if (k[i] === undefined)
                        return 0;
                    // %K超买 且 %K开始回落
                    if (k[i] > val && k[i] < k[i - 1])
                        return -1;
                    return 0;
                }
            },
            // ========== MACD 背离因子 ==========
            // 改进版：背离 + 柱状图转向确认（动量转向才入场）
            'MACD_BULL_DIV': {
                id: 'MACD_BULL_DIV', name: 'MACD底背离',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 10;
                    if (i < n + 1)
                        return 0; // 需要额外1根K线判断转向
                    const macd = ctx.indicators['macd_hist'];
                    // 1. 价格创新低
                    const priceNewLow = ctx.closes[i] < Math.min(...ctx.closes.slice(i - n, i));
                    // 2. MACD柱状图没创新低（背离）
                    const macdNotNewLow = macd[i] > Math.min(...macd.slice(i - n, i));
                    // 3. MACD柱开始上升（动量转向确认）✨ 关键改进
                    const macdTurningUp = macd[i] > macd[i - 1];
                    if (priceNewLow && macdNotNewLow && macd[i] < 0 && macdTurningUp)
                        return 1;
                    return 0;
                }
            },
            'MACD_BEAR_DIV': {
                id: 'MACD_BEAR_DIV', name: 'MACD顶背离',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 10;
                    if (i < n + 1)
                        return 0; // 需要额外1根K线判断转向
                    const macd = ctx.indicators['macd_hist'];
                    // 1. 价格创新高
                    const priceNewHigh = ctx.closes[i] > Math.max(...ctx.closes.slice(i - n, i));
                    // 2. MACD柱状图没创新高（背离）
                    const macdNotNewHigh = macd[i] < Math.max(...macd.slice(i - n, i));
                    // 3. MACD柱开始下降（动量转向确认）✨ 关键改进
                    const macdTurningDown = macd[i] < macd[i - 1];
                    if (priceNewHigh && macdNotNewHigh && macd[i] > 0 && macdTurningDown)
                        return -1;
                    return 0;
                }
            },
            // ========== MA 交叉因子 ==========
            'MA_CROSS_UP': {
                id: 'MA_CROSS_UP', name: 'MA金叉',
                logic: (i) => {
                    if (i < 1)
                        return 0;
                    const ema9 = ctx.indicators['ema9'];
                    const ema20 = ctx.indicators['ema20'];
                    // EMA9 上穿 EMA20 (金叉)
                    if (ema9[i - 1] <= ema20[i - 1] && ema9[i] > ema20[i])
                        return 1;
                    return 0;
                }
            },
            'MA_CROSS_DOWN': {
                id: 'MA_CROSS_DOWN', name: 'MA死叉',
                logic: (i) => {
                    if (i < 1)
                        return 0;
                    const ema9 = ctx.indicators['ema9'];
                    const ema20 = ctx.indicators['ema20'];
                    // EMA9 下穿 EMA20 (死叉)
                    if (ema9[i - 1] >= ema20[i - 1] && ema9[i] < ema20[i])
                        return -1;
                    return 0;
                }
            },
            // ========== Z-Score 均值回归因子 ==========
            'ZSCORE_HIGH': {
                id: 'ZSCORE_HIGH', name: 'Z-Score过高',
                logic: (i, _, val) => {
                    const z = ctx.indicators['zscore'][i];
                    if (z === undefined)
                        return 0;
                    // Z-Score > val (如 2.0) 表示价格过高，做空回归均值
                    return z > val ? -1 : 0;
                }
            },
            'ZSCORE_LOW': {
                id: 'ZSCORE_LOW', name: 'Z-Score过低',
                logic: (i, _, val) => {
                    const z = ctx.indicators['zscore'][i];
                    if (z === undefined)
                        return 0;
                    // Z-Score < -val (如 -2.0) 表示价格过低，做多回归均值
                    return z < -val ? 1 : 0;
                }
            },
            // Z-Score回落确认做空 - 从高位回落到阈值以下
            'ZSCORE_REVERSAL_DOWN': {
                id: 'ZSCORE_REVERSAL_DOWN', name: 'Z-Score高位回落',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const z = ctx.indicators['zscore'];
                    if (z[i] === undefined)
                        return 0;
                    // 前一根Z-Score > val，当前Z-Score <= val = 确认回落
                    if (z[i - 1] > val && z[i] <= val)
                        return -1;
                    return 0;
                }
            },
            // Z-Score回升确认做多 - 从低位回升到阈值以上
            'ZSCORE_REVERSAL_UP': {
                id: 'ZSCORE_REVERSAL_UP', name: 'Z-Score低位回升',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const z = ctx.indicators['zscore'];
                    if (z[i] === undefined)
                        return 0;
                    // 前一根Z-Score < -val，当前Z-Score >= -val = 确认回升
                    if (z[i - 1] < -val && z[i] >= -val)
                        return 1;
                    return 0;
                }
            },
            // Z-Score企稳做空 - Z-Score过高且开始回落
            'ZSCORE_HIGH_STABLE': {
                id: 'ZSCORE_HIGH_STABLE', name: 'Z-Score高位企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const z = ctx.indicators['zscore'];
                    if (z[i] === undefined)
                        return 0;
                    // Z-Score > val 且 Z-Score开始回落
                    if (z[i] > val && z[i] < z[i - 1])
                        return -1;
                    return 0;
                }
            },
            // Z-Score企稳做多 - Z-Score过低且开始回升
            'ZSCORE_LOW_STABLE': {
                id: 'ZSCORE_LOW_STABLE', name: 'Z-Score低位企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const z = ctx.indicators['zscore'];
                    if (z[i] === undefined)
                        return 0;
                    // Z-Score < -val 且 Z-Score开始回升
                    if (z[i] < -val && z[i] > z[i - 1])
                        return 1;
                    return 0;
                }
            },
            // ========== CCI 因子 (Commodity Channel Index) ==========
            'CCI_OVERBOUGHT': {
                id: 'CCI_OVERBOUGHT', name: 'CCI超买',
                logic: (i, _, val) => {
                    const cci = ctx.indicators['cci']?.[i];
                    if (cci === undefined)
                        return 0;
                    // CCI > val (如 100) 表示超买，做空
                    return cci > val ? -1 : 0;
                }
            },
            'CCI_OVERSOLD': {
                id: 'CCI_OVERSOLD', name: 'CCI超卖',
                logic: (i, _, val) => {
                    const cci = ctx.indicators['cci']?.[i];
                    if (cci === undefined)
                        return 0;
                    // CCI < -val (如 -100) 表示超卖，做多
                    return cci < -val ? 1 : 0;
                }
            },
            // CCI回落确认做空 - 从超买区回落到阈值以下
            'CCI_REVERSAL_DOWN': {
                id: 'CCI_REVERSAL_DOWN', name: 'CCI超买回落',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const cci = ctx.indicators['cci'];
                    if (!cci || cci[i] === undefined)
                        return 0;
                    // 前一根CCI > val，当前CCI <= val = 确认回落
                    if (cci[i - 1] > val && cci[i] <= val)
                        return -1;
                    return 0;
                }
            },
            // CCI回升确认做多 - 从超卖区回升到阈值以上
            'CCI_REVERSAL_UP': {
                id: 'CCI_REVERSAL_UP', name: 'CCI超卖回升',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const cci = ctx.indicators['cci'];
                    if (!cci || cci[i] === undefined)
                        return 0;
                    // 前一根CCI < -val，当前CCI >= -val = 确认回升
                    if (cci[i - 1] < -val && cci[i] >= -val)
                        return 1;
                    return 0;
                }
            },
            // CCI企稳做空 - CCI超买且开始回落
            'CCI_OVERBOUGHT_STABLE': {
                id: 'CCI_OVERBOUGHT_STABLE', name: 'CCI超买企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const cci = ctx.indicators['cci'];
                    if (!cci || cci[i] === undefined)
                        return 0;
                    // CCI > val 且 CCI开始回落
                    if (cci[i] > val && cci[i] < cci[i - 1])
                        return -1;
                    return 0;
                }
            },
            // CCI企稳做多 - CCI超卖且开始回升
            'CCI_OVERSOLD_STABLE': {
                id: 'CCI_OVERSOLD_STABLE', name: 'CCI超卖企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const cci = ctx.indicators['cci'];
                    if (!cci || cci[i] === undefined)
                        return 0;
                    // CCI < -val 且 CCI开始回升
                    if (cci[i] < -val && cci[i] > cci[i - 1])
                        return 1;
                    return 0;
                }
            },
            // ========== ADX 因子 (Average Directional Index) ==========
            'ADX_STRONG_TREND': {
                id: 'ADX_STRONG_TREND', name: 'ADX强趋势',
                logic: (i, _, val) => {
                    const adx = ctx.indicators['adx']?.[i];
                    if (adx === undefined)
                        return 0;
                    // ADX > val (如 25) 表示强趋势，过滤因子
                    return adx > val ? 2 : 0;
                }
            },
            'ADX_WEAK_TREND': {
                id: 'ADX_WEAK_TREND', name: 'ADX弱趋势',
                logic: (i, _, val) => {
                    const adx = ctx.indicators['adx']?.[i];
                    if (adx === undefined)
                        return 0;
                    // ADX < val (如 20) 表示震荡市，过滤因子
                    return adx < val ? 2 : 0;
                }
            },
            // ========== Parabolic SAR 因子 ==========
            'PSAR_BULLISH': {
                id: 'PSAR_BULLISH', name: 'SAR看多',
                logic: (i) => {
                    const psar = ctx.indicators['psar']?.[i];
                    if (psar === undefined)
                        return 0;
                    // 价格在 SAR 上方，看多
                    return ctx.closes[i] > psar ? 2 : 0;
                }
            },
            'PSAR_BEARISH': {
                id: 'PSAR_BEARISH', name: 'SAR看空',
                logic: (i) => {
                    const psar = ctx.indicators['psar']?.[i];
                    if (psar === undefined)
                        return 0;
                    // 价格在 SAR 下方，看空
                    return ctx.closes[i] < psar ? 2 : 0;
                }
            },
            'PSAR_FLIP_BULL': {
                id: 'PSAR_FLIP_BULL', name: 'SAR翻多',
                logic: (i) => {
                    if (i < 1)
                        return 0;
                    const psar = ctx.indicators['psar'];
                    if (!psar || psar[i] === undefined || psar[i - 1] === undefined)
                        return 0;
                    // 从价格下方翻转到价格上方 = 多头信号
                    if (ctx.closes[i - 1] < psar[i - 1] && ctx.closes[i] > psar[i])
                        return 1;
                    return 0;
                }
            },
            'PSAR_FLIP_BEAR': {
                id: 'PSAR_FLIP_BEAR', name: 'SAR翻空',
                logic: (i) => {
                    if (i < 1)
                        return 0;
                    const psar = ctx.indicators['psar'];
                    if (!psar || psar[i] === undefined || psar[i - 1] === undefined)
                        return 0;
                    // 从价格上方翻转到价格下方 = 空头信号
                    if (ctx.closes[i - 1] > psar[i - 1] && ctx.closes[i] < psar[i])
                        return -1;
                    return 0;
                }
            },
            // ========== Williams %R 因子 ==========
            'WILLR_OVERBOUGHT': {
                id: 'WILLR_OVERBOUGHT', name: 'Williams%R超买',
                logic: (i, _, val) => {
                    const willr = ctx.indicators['willr']?.[i];
                    if (willr === undefined)
                        return 0;
                    // Williams %R > -val (如 -20) 表示超买
                    return willr > -val ? -1 : 0;
                }
            },
            'WILLR_OVERSOLD': {
                id: 'WILLR_OVERSOLD', name: 'Williams%R超卖',
                logic: (i, _, val) => {
                    const willr = ctx.indicators['willr']?.[i];
                    if (willr === undefined)
                        return 0;
                    // Williams %R < -(100-val) (如 -80) 表示超卖
                    return willr < -(100 - val) ? 1 : 0;
                }
            },
            // Williams %R回落确认做空 - 从超买区回落
            'WILLR_REVERSAL_DOWN': {
                id: 'WILLR_REVERSAL_DOWN', name: 'Williams%R超买回落',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const willr = ctx.indicators['willr'];
                    if (!willr || willr[i] === undefined)
                        return 0;
                    // 前一根Williams %R > -val (超买)，当前 <= -val = 确认回落
                    if (willr[i - 1] > -val && willr[i] <= -val)
                        return -1;
                    return 0;
                }
            },
            // Williams %R回升确认做多 - 从超卖区回升
            'WILLR_REVERSAL_UP': {
                id: 'WILLR_REVERSAL_UP', name: 'Williams%R超卖回升',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const willr = ctx.indicators['willr'];
                    if (!willr || willr[i] === undefined)
                        return 0;
                    // 前一根Williams %R < -(100-val) (超卖)，当前 >= -(100-val) = 确认回升
                    if (willr[i - 1] < -(100 - val) && willr[i] >= -(100 - val))
                        return 1;
                    return 0;
                }
            },
            // Williams %R企稳做空 - 超买且开始回落
            'WILLR_OVERBOUGHT_STABLE': {
                id: 'WILLR_OVERBOUGHT_STABLE', name: 'Williams%R超买企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const willr = ctx.indicators['willr'];
                    if (!willr || willr[i] === undefined)
                        return 0;
                    // Williams %R > -val (超买) 且 %R开始回落 (更负)
                    if (willr[i] > -val && willr[i] < willr[i - 1])
                        return -1;
                    return 0;
                }
            },
            // Williams %R企稳做多 - 超卖且开始回升
            'WILLR_OVERSOLD_STABLE': {
                id: 'WILLR_OVERSOLD_STABLE', name: 'Williams%R超卖企稳',
                logic: (i, _, val) => {
                    if (i < 2)
                        return 0;
                    const willr = ctx.indicators['willr'];
                    if (!willr || willr[i] === undefined)
                        return 0;
                    // Williams %R < -(100-val) (超卖) 且 %R开始回升 (更正)
                    if (willr[i] < -(100 - val) && willr[i] > willr[i - 1])
                        return 1;
                    return 0;
                }
            },
            // ========== OBV 因子 (On-Balance Volume) ==========
            // 改进版：背离 + OBV转向确认
            'OBV_BULL_DIV': {
                id: 'OBV_BULL_DIV', name: 'OBV底背离',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 10;
                    if (i < n + 1)
                        return 0;
                    const obv = ctx.indicators['obv'];
                    if (!obv)
                        return 0;
                    // 1. 价格创新低
                    const priceNewLow = ctx.closes[i] < Math.min(...ctx.closes.slice(i - n, i));
                    // 2. OBV没创新低（背离）
                    const obvNotNewLow = obv[i] > Math.min(...obv.slice(i - n, i));
                    // 3. OBV开始上升（转向确认）✨
                    const obvTurningUp = obv[i] > obv[i - 1];
                    if (priceNewLow && obvNotNewLow && obvTurningUp)
                        return 1;
                    return 0;
                }
            },
            'OBV_BEAR_DIV': {
                id: 'OBV_BEAR_DIV', name: 'OBV顶背离',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 10;
                    if (i < n + 1)
                        return 0;
                    const obv = ctx.indicators['obv'];
                    if (!obv)
                        return 0;
                    // 1. 价格创新高
                    const priceNewHigh = ctx.closes[i] > Math.max(...ctx.closes.slice(i - n, i));
                    // 2. OBV没创新高（背离）
                    const obvNotNewHigh = obv[i] < Math.max(...obv.slice(i - n, i));
                    // 3. OBV开始下降（转向确认）✨
                    const obvTurningDown = obv[i] < obv[i - 1];
                    if (priceNewHigh && obvNotNewHigh && obvTurningDown)
                        return -1;
                    return 0;
                }
            },
            // ========== VWAP 因子 ==========
            'VWAP_ABOVE': {
                id: 'VWAP_ABOVE', name: '价格在VWAP上',
                logic: (i) => {
                    const vwap = ctx.indicators['vwap']?.[i];
                    if (vwap === undefined)
                        return 0;
                    return ctx.closes[i] > vwap ? 2 : 0;
                }
            },
            'VWAP_BELOW': {
                id: 'VWAP_BELOW', name: '价格在VWAP下',
                logic: (i) => {
                    const vwap = ctx.indicators['vwap']?.[i];
                    if (vwap === undefined)
                        return 0;
                    return ctx.closes[i] < vwap ? 2 : 0;
                }
            },
            'VWAP_CROSS_UP': {
                id: 'VWAP_CROSS_UP', name: '上穿VWAP',
                logic: (i) => {
                    if (i < 1)
                        return 0;
                    const vwap = ctx.indicators['vwap'];
                    if (!vwap || vwap[i] === undefined)
                        return 0;
                    if (ctx.closes[i - 1] <= vwap[i - 1] && ctx.closes[i] > vwap[i])
                        return 1;
                    return 0;
                }
            },
            'VWAP_CROSS_DOWN': {
                id: 'VWAP_CROSS_DOWN', name: '下穿VWAP',
                logic: (i) => {
                    if (i < 1)
                        return 0;
                    const vwap = ctx.indicators['vwap'];
                    if (!vwap || vwap[i] === undefined)
                        return 0;
                    if (ctx.closes[i - 1] >= vwap[i - 1] && ctx.closes[i] < vwap[i])
                        return -1;
                    return 0;
                }
            },
            // ========== 吞没形态因子 (Engulfing) ==========
            'ENGULF_BULL': {
                id: 'ENGULF_BULL', name: '看涨吞没',
                logic: (i) => {
                    if (i < 1)
                        return 0;
                    const o = ctx.opens[i], c = ctx.closes[i];
                    const po = ctx.opens[i - 1], pc = ctx.closes[i - 1];
                    // 前一根是阴线，当前阳线完全包裹
                    const prevBear = pc < po;
                    const currBull = c > o;
                    const engulf = o <= pc && c >= po;
                    if (prevBear && currBull && engulf)
                        return 1;
                    return 0;
                }
            },
            'ENGULF_BEAR': {
                id: 'ENGULF_BEAR', name: '看跌吞没',
                logic: (i) => {
                    if (i < 1)
                        return 0;
                    const o = ctx.opens[i], c = ctx.closes[i];
                    const po = ctx.opens[i - 1], pc = ctx.closes[i - 1];
                    // 前一根是阳线，当前阴线完全包裹
                    const prevBull = pc > po;
                    const currBear = c < o;
                    const engulf = o >= pc && c <= po;
                    if (prevBull && currBear && engulf)
                        return -1;
                    return 0;
                }
            },
            // ========== Fibonacci 回撇因子 ==========
            'FIB_382_SUPPORT': {
                id: 'FIB_382_SUPPORT', name: 'Fib38.2%支撑',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 50;
                    if (i < n)
                        return 0;
                    const recentHigh = Math.max(...ctx.highs.slice(i - n, i));
                    const recentLow = Math.min(...ctx.lows.slice(i - n, i));
                    const fib382 = recentHigh - (recentHigh - recentLow) * 0.382;
                    const tolerance = (recentHigh - recentLow) * 0.02;
                    // 价格接近38.2%回撇位
                    if (Math.abs(ctx.closes[i] - fib382) < tolerance && ctx.closes[i] > recentLow)
                        return 1;
                    return 0;
                }
            },
            'FIB_618_SUPPORT': {
                id: 'FIB_618_SUPPORT', name: 'Fib61.8%支撑',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 50;
                    if (i < n)
                        return 0;
                    const recentHigh = Math.max(...ctx.highs.slice(i - n, i));
                    const recentLow = Math.min(...ctx.lows.slice(i - n, i));
                    const fib618 = recentHigh - (recentHigh - recentLow) * 0.618;
                    const tolerance = (recentHigh - recentLow) * 0.02;
                    // 价格接近61.8%回撇位
                    if (Math.abs(ctx.closes[i] - fib618) < tolerance && ctx.closes[i] > recentLow)
                        return 1;
                    return 0;
                }
            },
            'FIB_382_RESIST': {
                id: 'FIB_382_RESIST', name: 'Fib38.2%压力',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 50;
                    if (i < n)
                        return 0;
                    const recentHigh = Math.max(...ctx.highs.slice(i - n, i));
                    const recentLow = Math.min(...ctx.lows.slice(i - n, i));
                    const fib382 = recentLow + (recentHigh - recentLow) * 0.382;
                    const tolerance = (recentHigh - recentLow) * 0.02;
                    // 价格接近38.2%反弹位
                    if (Math.abs(ctx.closes[i] - fib382) < tolerance && ctx.closes[i] < recentHigh)
                        return -1;
                    return 0;
                }
            },
            'FIB_618_RESIST': {
                id: 'FIB_618_RESIST', name: 'Fib61.8%压力',
                logic: (i, _, val) => {
                    const n = Math.floor(val) || 50;
                    if (i < n)
                        return 0;
                    const recentHigh = Math.max(...ctx.highs.slice(i - n, i));
                    const recentLow = Math.min(...ctx.lows.slice(i - n, i));
                    const fib618 = recentLow + (recentHigh - recentLow) * 0.618;
                    const tolerance = (recentHigh - recentLow) * 0.02;
                    // 价格接近61.8%反弹位
                    if (Math.abs(ctx.closes[i] - fib618) < tolerance && ctx.closes[i] < recentHigh)
                        return -1;
                    return 0;
                }
            },
            // ============================================================================
            // ========== Flow 因子 (v5.0 Tardis - Order Flow 深度数据) ==========
            // ============================================================================
            // ========== CVD (Cumulative Volume Delta) 因子 ==========
            'CVD_POSITIVE': {
                id: 'CVD_POSITIVE', name: 'CVD为正',
                logic: (i) => {
                    if (!ctx.flow?.cvd)
                        return 0;
                    return ctx.flow.cvd[i] > 0 ? 2 : 0; // 过滤因子
                }
            },
            'CVD_NEGATIVE': {
                id: 'CVD_NEGATIVE', name: 'CVD为负',
                logic: (i) => {
                    if (!ctx.flow?.cvd)
                        return 0;
                    return ctx.flow.cvd[i] < 0 ? 2 : 0;
                }
            },
            'CVD_SPIKE_UP': {
                id: 'CVD_SPIKE_UP', name: 'CVD大幅上升',
                logic: (i, _, val) => {
                    if (!ctx.flow?.cvd || i < 10)
                        return 0;
                    const avg = ctx.flow.cvd.slice(i - 10, i).reduce((a, b) => Math.abs(a) + Math.abs(b), 0) / 10;
                    return ctx.flow.cvd[i] > avg * val ? 1 : 0; // 大幅买入，做多
                }
            },
            'CVD_SPIKE_DOWN': {
                id: 'CVD_SPIKE_DOWN', name: 'CVD大幅下降',
                logic: (i, _, val) => {
                    if (!ctx.flow?.cvd || i < 10)
                        return 0;
                    const avg = ctx.flow.cvd.slice(i - 10, i).reduce((a, b) => Math.abs(a) + Math.abs(b), 0) / 10;
                    return ctx.flow.cvd[i] < -avg * val ? -1 : 0; // 大幅卖出，做空
                }
            },
            // 改进版：背离 + CVD转向确认
            'CVD_DIVERGENCE_BULL': {
                id: 'CVD_DIVERGENCE_BULL', name: 'CVD底背离',
                logic: (i, _, val) => {
                    if (!ctx.flow?.cvd_cumulative || i < val + 1)
                        return 0;
                    const n = Math.floor(val) || 10;
                    // 1. 价格创新低
                    const priceNewLow = ctx.closes[i] < Math.min(...ctx.closes.slice(i - n, i));
                    // 2. CVD没创新低（背离）
                    const cvdNotNewLow = ctx.flow.cvd_cumulative[i] > Math.min(...ctx.flow.cvd_cumulative.slice(i - n, i));
                    // 3. CVD开始上升（转向确认）✨
                    const cvdTurningUp = ctx.flow.cvd_cumulative[i] > ctx.flow.cvd_cumulative[i - 1];
                    if (priceNewLow && cvdNotNewLow && cvdTurningUp)
                        return 1;
                    return 0;
                }
            },
            'CVD_DIVERGENCE_BEAR': {
                id: 'CVD_DIVERGENCE_BEAR', name: 'CVD顶背离',
                logic: (i, _, val) => {
                    if (!ctx.flow?.cvd_cumulative || i < val + 1)
                        return 0;
                    const n = Math.floor(val) || 10;
                    // 1. 价格创新高
                    const priceNewHigh = ctx.closes[i] > Math.max(...ctx.closes.slice(i - n, i));
                    // 2. CVD没创新高（背离）
                    const cvdNotNewHigh = ctx.flow.cvd_cumulative[i] < Math.max(...ctx.flow.cvd_cumulative.slice(i - n, i));
                    // 3. CVD开始下降（转向确认）✨
                    const cvdTurningDown = ctx.flow.cvd_cumulative[i] < ctx.flow.cvd_cumulative[i - 1];
                    if (priceNewHigh && cvdNotNewHigh && cvdTurningDown)
                        return -1;
                    return 0;
                }
            },
            // ========== OBI (Order Book Imbalance) 因子 ==========
            'OBI_BUY_PRESSURE': {
                id: 'OBI_BUY_PRESSURE', name: 'OBI买压',
                logic: (i, _, val) => {
                    if (!ctx.flow?.obi)
                        return 0;
                    // OBI > val (如 0.3) 表示买盘压大
                    return ctx.flow.obi[i] > val ? 1 : 0;
                }
            },
            'OBI_SELL_PRESSURE': {
                id: 'OBI_SELL_PRESSURE', name: 'OBI卖压',
                logic: (i, _, val) => {
                    if (!ctx.flow?.obi)
                        return 0;
                    // OBI < -val (如 -0.3) 表示卖盘压大
                    return ctx.flow.obi[i] < -val ? -1 : 0;
                }
            },
            'OBI_EXTREME_BUY': {
                id: 'OBI_EXTREME_BUY', name: 'OBI极端买压',
                logic: (i, _, val) => {
                    if (!ctx.flow?.obi)
                        return 0;
                    // OBI > val (如 0.7) 表示极端买盘，可能反转
                    return ctx.flow.obi[i] > val ? -1 : 0;
                }
            },
            'OBI_EXTREME_SELL': {
                id: 'OBI_EXTREME_SELL', name: 'OBI极端卖压',
                logic: (i, _, val) => {
                    if (!ctx.flow?.obi)
                        return 0;
                    // OBI < -val (如 -0.7) 表示极端卖盘，可能反转
                    return ctx.flow.obi[i] < -val ? 1 : 0;
                }
            },
            // ========== Taker Buy Ratio 因子 ==========
            'TAKER_BUY_DOMINANT': {
                id: 'TAKER_BUY_DOMINANT', name: '吃单买入主导',
                logic: (i, _, val) => {
                    if (!ctx.flow?.taker_buy_ratio)
                        return 0;
                    // 吃单买入比 > val (如 0.6) 表示买方主导
                    return ctx.flow.taker_buy_ratio[i] > val ? 2 : 0;
                }
            },
            'TAKER_SELL_DOMINANT': {
                id: 'TAKER_SELL_DOMINANT', name: '吃单卖出主导',
                logic: (i, _, val) => {
                    if (!ctx.flow?.taker_buy_ratio)
                        return 0;
                    // 吃单买入比 < 1-val (如 0.4) 表示卖方主导
                    return ctx.flow.taker_buy_ratio[i] < (1 - val) ? 2 : 0;
                }
            },
            // ========== Funding Rate 因子 ==========
            'FUNDING_PREMIUM': {
                id: 'FUNDING_PREMIUM', name: '资金费率溢价',
                logic: (i, _, val) => {
                    if (!ctx.flow?.funding_rate)
                        return 0;
                    // 资金费率 > val (如 0.001) 表示多头过于拥挤，做空
                    return ctx.flow.funding_rate[i] > val ? -1 : 0;
                }
            },
            'FUNDING_DISCOUNT': {
                id: 'FUNDING_DISCOUNT', name: '资金费率折价',
                logic: (i, _, val) => {
                    if (!ctx.flow?.funding_rate)
                        return 0;
                    // 资金费率 < -val (如 -0.001) 表示空头过于拥挤，做多
                    return ctx.flow.funding_rate[i] < -val ? 1 : 0;
                }
            },
            'FUNDING_EXTREME_LONG': {
                id: 'FUNDING_EXTREME_LONG', name: '资金费率极端做多',
                logic: (i, _, val) => {
                    if (!ctx.flow?.funding_rate)
                        return 0;
                    // 资金费率 > val (如 0.003) 表示多头极度拥挤
                    return ctx.flow.funding_rate[i] > val ? 2 : 0; // 过滤因子
                }
            },
            // ========== Open Interest 因子 ==========
            'OI_INCREASE': {
                id: 'OI_INCREASE', name: '持仓量增加',
                logic: (i, _, val) => {
                    if (!ctx.flow?.open_interest || i < 1)
                        return 0;
                    const change = (ctx.flow.open_interest[i] - ctx.flow.open_interest[i - 1]) / ctx.flow.open_interest[i - 1] * 100;
                    return change > val ? 2 : 0; // 过滤因子
                }
            },
            'OI_DECREASE': {
                id: 'OI_DECREASE', name: '持仓量减少',
                logic: (i, _, val) => {
                    if (!ctx.flow?.open_interest || i < 1)
                        return 0;
                    const change = (ctx.flow.open_interest[i] - ctx.flow.open_interest[i - 1]) / ctx.flow.open_interest[i - 1] * 100;
                    return change < -val ? 2 : 0;
                }
            },
            'OI_DIVERGENCE_BULL': {
                id: 'OI_DIVERGENCE_BULL', name: 'OI背离做多',
                logic: (i, _, val) => {
                    if (!ctx.flow?.open_interest || i < val)
                        return 0;
                    const n = Math.floor(val) || 10;
                    // 价格下跌但 OI 增加 = 多头进场
                    const priceDown = ctx.closes[i] < ctx.closes[i - n];
                    const oiUp = ctx.flow.open_interest[i] > ctx.flow.open_interest[i - n];
                    if (priceDown && oiUp)
                        return 1;
                    return 0;
                }
            },
            'OI_DIVERGENCE_BEAR': {
                id: 'OI_DIVERGENCE_BEAR', name: 'OI背离做空',
                logic: (i, _, val) => {
                    if (!ctx.flow?.open_interest || i < val)
                        return 0;
                    const n = Math.floor(val) || 10;
                    // 价格上涨但 OI 减少 = 空头离场
                    const priceUp = ctx.closes[i] > ctx.closes[i - n];
                    const oiDown = ctx.flow.open_interest[i] < ctx.flow.open_interest[i - n];
                    if (priceUp && oiDown)
                        return -1;
                    return 0;
                }
            },
            // ========== Liquidation 因子 ==========
            'LIQ_SPIKE': {
                id: 'LIQ_SPIKE', name: '清算尖峰',
                logic: (i, _, val) => {
                    if (!ctx.flow?.liq_count || i < 10)
                        return 0;
                    const avg = ctx.flow.liq_count.slice(i - 10, i).reduce((a, b) => a + b, 0) / 10;
                    // 清算数量 > 平均 * val = 清算尖峰，可能反转
                    return ctx.flow.liq_count[i] > avg * val ? 2 : 0;
                }
            },
            'LIQ_CASCADE': {
                id: 'LIQ_CASCADE', name: '连续清算',
                logic: (i, _, val) => {
                    if (!ctx.flow?.liq_count || i < val)
                        return 0;
                    const n = Math.floor(val) || 3;
                    // 连续N根都有清算
                    for (let j = 0; j < n; j++) {
                        if (ctx.flow.liq_count[i - j] === 0)
                            return 0;
                    }
                    return 2;
                }
            },
            // ========== Spread 因子 ==========
            'SPREAD_WIDE': {
                id: 'SPREAD_WIDE', name: '价差扩大',
                logic: (i, _, val) => {
                    if (!ctx.flow?.spread || i < 20)
                        return 0;
                    const avg = ctx.flow.spread.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20;
                    return ctx.flow.spread[i] > avg * val ? 2 : 0; // 过滤因子 - 波动加剧
                }
            },
            'SPREAD_NARROW': {
                id: 'SPREAD_NARROW', name: '价差收窄',
                logic: (i, _, val) => {
                    if (!ctx.flow?.spread || i < 20)
                        return 0;
                    const avg = ctx.flow.spread.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20;
                    return ctx.flow.spread[i] < avg * val ? 2 : 0; // 过滤因子 - 流动性好
                }
            },
            // ========== 综合 Flow 因子 ==========
            'FLOW_BULLISH': {
                id: 'FLOW_BULLISH', name: 'Flow做多组合',
                logic: (i) => {
                    if (!ctx.flow)
                        return 0;
                    const cvdPos = ctx.flow.cvd?.[i] > 0;
                    const obiPos = ctx.flow.obi?.[i] > 0.2;
                    const takerBuy = ctx.flow.taker_buy_ratio?.[i] > 0.55;
                    // CVD正 + OBI买压 + 吃单买入主导 = 做多
                    if (cvdPos && obiPos && takerBuy)
                        return 1;
                    return 0;
                }
            },
            'FLOW_BEARISH': {
                id: 'FLOW_BEARISH', name: 'Flow做空组合',
                logic: (i) => {
                    if (!ctx.flow)
                        return 0;
                    const cvdNeg = ctx.flow.cvd?.[i] < 0;
                    const obiNeg = ctx.flow.obi?.[i] < -0.2;
                    const takerSell = ctx.flow.taker_buy_ratio?.[i] < 0.45;
                    // CVD负 + OBI卖压 + 吃单卖出主导 = 做空
                    if (cvdNeg && obiNeg && takerSell)
                        return -1;
                    return 0;
                }
            },
            'FLOW_REVERSAL_LONG': {
                id: 'FLOW_REVERSAL_LONG', name: 'Flow反转做多',
                logic: (i, _, val) => {
                    if (!ctx.flow || i < 5)
                        return 0;
                    // 价格下跌但 Flow 转正 = 反转做多
                    const priceDown = ctx.closes[i] < ctx.closes[i - 5];
                    const cvdTurningUp = ctx.flow.cvd?.[i] > 0 && ctx.flow.cvd?.[i - 1] < 0;
                    const obiTurningUp = ctx.flow.obi?.[i] > ctx.flow.obi?.[i - 1];
                    if (priceDown && cvdTurningUp && obiTurningUp)
                        return 1;
                    return 0;
                }
            },
            'FLOW_REVERSAL_SHORT': {
                id: 'FLOW_REVERSAL_SHORT', name: 'Flow反转做空',
                logic: (i, _, val) => {
                    if (!ctx.flow || i < 5)
                        return 0;
                    // 价格上涨但 Flow 转负 = 反转做空
                    const priceUp = ctx.closes[i] > ctx.closes[i - 5];
                    const cvdTurningDown = ctx.flow.cvd?.[i] < 0 && ctx.flow.cvd?.[i - 1] > 0;
                    const obiTurningDown = ctx.flow.obi?.[i] < ctx.flow.obi?.[i - 1];
                    if (priceUp && cvdTurningDown && obiTurningDown)
                        return -1;
                    return 0;
                }
            },
            // ========================================================
            // v3 流因子 (11 个) — 语义与 newguess/flow_factors.py 的
            // compute_flow_columns 逐一对应 (nan->0; rstd nan->Infinity)
            // ========================================================
            'FLOW_DELTA_SURGE_UP': {
                id: 'FLOW_DELTA_SURGE_UP', name: '主动买激增顺势做多',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const dz = f.deltaZ[i];
                    return !Number.isNaN(dz) && dz > val ? 1 : 0;
                }
            },
            'FLOW_DELTA_SURGE_DOWN': {
                id: 'FLOW_DELTA_SURGE_DOWN', name: '主动卖激增顺势做空',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const dz = f.deltaZ[i];
                    return !Number.isNaN(dz) && dz < -val ? -1 : 0;
                }
            },
            'FLOW_DELTA_DIV_BULL': {
                id: 'FLOW_DELTA_DIV_BULL', name: '价格新低而delta净买做多',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const N = Math.round(val);
                    let pm = f.priorMin.get(N);
                    if (!pm) {
                        pm = this.priorSeries(ctx.closes, N, true);
                        f.priorMin.set(N, pm);
                    }
                    const d5 = f.deltaSum5[i];
                    return !Number.isNaN(pm[i]) && ctx.closes[i] < pm[i]
                        && !Number.isNaN(d5) && d5 > 0 ? 1 : 0;
                }
            },
            'FLOW_DELTA_DIV_BEAR': {
                id: 'FLOW_DELTA_DIV_BEAR', name: '价格新高而delta净卖做空',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const N = Math.round(val);
                    let px = f.priorMax.get(N);
                    if (!px) {
                        px = this.priorSeries(ctx.closes, N, false);
                        f.priorMax.set(N, px);
                    }
                    const d5 = f.deltaSum5[i];
                    return !Number.isNaN(px[i]) && ctx.closes[i] > px[i]
                        && !Number.isNaN(d5) && d5 < 0 ? -1 : 0;
                }
            },
            'FLOW_ABSORB_BULL': {
                id: 'FLOW_ABSORB_BULL', name: '大主动卖被吸收做多',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const dz = f.deltaZ[i];
                    const rs = Number.isNaN(f.retStd[i]) ? Infinity : f.retStd[i];
                    const calm = Math.abs(f.ret1[i]) < 0.5 * rs;
                    return !Number.isNaN(dz) && dz < -val && calm ? 1 : 0;
                }
            },
            'FLOW_ABSORB_BEAR': {
                id: 'FLOW_ABSORB_BEAR', name: '大主动买被吸收做空',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const dz = f.deltaZ[i];
                    const rs = Number.isNaN(f.retStd[i]) ? Infinity : f.retStd[i];
                    const calm = Math.abs(f.ret1[i]) < 0.5 * rs;
                    return !Number.isNaN(dz) && dz > val && calm ? -1 : 0;
                }
            },
            'FLOW_CNT_SPIKE': {
                id: 'FLOW_CNT_SPIKE', name: '成交笔数激增确认',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const cz = f.cntZ[i];
                    return !Number.isNaN(cz) && cz > val ? 2 : 0;
                }
            },
            'FLOW_SIZE_BIG': {
                id: 'FLOW_SIZE_BIG', name: '平均单笔规模偏大确认',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const sz = f.sizeZ[i];
                    return !Number.isNaN(sz) && sz > val ? 2 : 0;
                }
            },
            'FLOW_SIZE_SMALL': {
                id: 'FLOW_SIZE_SMALL', name: '平均单笔规模偏小确认',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const sz = f.sizeZ[i];
                    return !Number.isNaN(sz) && sz < -val ? 2 : 0;
                }
            },
            'FLOW_BUY_SIDE': {
                id: 'FLOW_BUY_SIDE', name: '近5bar主动买占比高',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const br = Number.isNaN(f.buyRatio5[i]) ? 0.5 : f.buyRatio5[i];
                    return br > val ? 2 : 0;
                }
            },
            'FLOW_SELL_SIDE': {
                id: 'FLOW_SELL_SIDE', name: '近5bar主动卖占比高',
                logic: (i, _, val) => {
                    const f = ctx.flowStats;
                    if (!f)
                        return 0;
                    const br = Number.isNaN(f.buyRatio5[i]) ? 0.5 : f.buyRatio5[i];
                    return br < val ? 2 : 0;
                }
            },
            // ========================================================
            // v4 跨资产因子 (6 个) — 语义与 newguess/cross_factors.py 对应
            // ========================================================
            'CROSS_LEAD_UP': {
                id: 'CROSS_LEAD_UP', name: '对手币急涨而本币未跟做多',
                logic: (i, _, val) => {
                    const x = ctx.cross;
                    if (!x)
                        return 0;
                    const xz = x.xRet5Z[i];
                    const oz = Number.isNaN(x.ownRet5Z[i]) ? 0 : x.ownRet5Z[i];
                    return !Number.isNaN(xz) && xz > val && oz < val / 2 ? 1 : 0;
                }
            },
            'CROSS_LEAD_DOWN': {
                id: 'CROSS_LEAD_DOWN', name: '对手币急跌而本币未跟做空',
                logic: (i, _, val) => {
                    const x = ctx.cross;
                    if (!x)
                        return 0;
                    const xz = x.xRet5Z[i];
                    const oz = Number.isNaN(x.ownRet5Z[i]) ? 0 : x.ownRet5Z[i];
                    return !Number.isNaN(xz) && xz < -val && oz > -val / 2 ? -1 : 0;
                }
            },
            'CROSS_RATIO_HIGH': {
                id: 'CROSS_RATIO_HIGH', name: '本币/对手币比价偏高做空',
                logic: (i, _, val) => {
                    const x = ctx.cross;
                    if (!x)
                        return 0;
                    const rz = x.ratioZ[i];
                    return !Number.isNaN(rz) && rz > val ? -1 : 0;
                }
            },
            'CROSS_RATIO_LOW': {
                id: 'CROSS_RATIO_LOW', name: '本币/对手币比价偏低做多',
                logic: (i, _, val) => {
                    const x = ctx.cross;
                    if (!x)
                        return 0;
                    const rz = x.ratioZ[i];
                    return !Number.isNaN(rz) && rz < -val ? 1 : 0;
                }
            },
            'CROSS_MOM_UP': {
                id: 'CROSS_MOM_UP', name: '对手币15bar动量为正确认',
                logic: (i, _, val) => {
                    const x = ctx.cross;
                    if (!x)
                        return 0;
                    const m = x.xMom15[i];
                    return !Number.isNaN(m) && m > val ? 2 : 0;
                }
            },
            'CROSS_MOM_DOWN': {
                id: 'CROSS_MOM_DOWN', name: '对手币15bar动量为负确认',
                logic: (i, _, val) => {
                    const x = ctx.cross;
                    if (!x)
                        return 0;
                    const m = x.xMom15[i];
                    return !Number.isNaN(m) && m < -val ? 2 : 0;
                }
            },
        };
    }
    // ============================================================
    // 因子名称映射 (用于解析策略字符串)
    // ============================================================
    // ============================================================
    // 精英策略模板 (与 GridBacktestService 共享)
    // 这些策略有特殊的名称格式，无法通过因子库解析
    // ============================================================
    getEliteStrategies(ctx) {
        return [
            // 超涨回调类
            {
                name: '超涨回调(mom10>1%)',
                factorCount: 1,
                paramsDesc: '10分钟涨幅>1%, 做空',
                logic: (i) => {
                    if (i < 10)
                        return 0;
                    const mom10 = (ctx.closes[i] - ctx.closes[i - 10]) / ctx.closes[i - 10] * 100;
                    return mom10 > 1.0 ? -1 : 0;
                }
            },
            {
                name: '超涨回调(mom10>1.5%)',
                factorCount: 1,
                paramsDesc: '10分钟涨幅>1.5%, 做空',
                logic: (i) => {
                    if (i < 10)
                        return 0;
                    const mom10 = (ctx.closes[i] - ctx.closes[i - 10]) / ctx.closes[i - 10] * 100;
                    return mom10 > 1.5 ? -1 : 0;
                }
            },
            // 超跌反弹类
            {
                name: '超跌反弹(mom10<-1%)',
                factorCount: 1,
                paramsDesc: '10分钟跌幅>1%, 做多',
                logic: (i) => {
                    if (i < 10)
                        return 0;
                    const mom10 = (ctx.closes[i] - ctx.closes[i - 10]) / ctx.closes[i - 10] * 100;
                    return mom10 < -1.0 ? 1 : 0;
                }
            },
            // BB收窄突破
            {
                name: 'BB收窄(<2%)+突破上轨',
                factorCount: 2,
                logic: (i) => {
                    const width = (ctx.indicators['bb_upper'][i] - ctx.indicators['bb_lower'][i]) / ctx.closes[i] * 100;
                    if (width >= 2)
                        return 0;
                    if (ctx.closes[i] > ctx.indicators['bb_upper'][i])
                        return -1;
                    return 0;
                }
            },
            {
                name: 'BB收窄(<2%)+突破下轨',
                factorCount: 2,
                logic: (i) => {
                    const width = (ctx.indicators['bb_upper'][i] - ctx.indicators['bb_lower'][i]) / ctx.closes[i] * 100;
                    if (width >= 2)
                        return 0;
                    if (ctx.closes[i] < ctx.indicators['bb_lower'][i])
                        return 1;
                    return 0;
                }
            },
            // 长周期动量
            {
                name: '长周期超涨(mom20>1.5%)',
                factorCount: 1,
                logic: (i) => {
                    if (i < 20)
                        return 0;
                    const mom20 = (ctx.closes[i] - ctx.closes[i - 20]) / ctx.closes[i - 20] * 100;
                    return mom20 > 1.5 ? -1 : 0;
                }
            },
            {
                name: '长周期超跌(mom20<-1.5%)',
                factorCount: 1,
                logic: (i) => {
                    if (i < 20)
                        return 0;
                    const mom20 = (ctx.closes[i] - ctx.closes[i - 20]) / ctx.closes[i - 20] * 100;
                    return mom20 < -1.5 ? 1 : 0;
                }
            },
            // 缩量下跌反转
            {
                name: '缩量+下跌(vol<0.5x,mom5<-0.3%)',
                factorCount: 2,
                logic: (i) => {
                    if (i < 20)
                        return 0;
                    const avg = ctx.volumes.slice(i - 20, i).reduce((a, b) => a + b, 0) / 20;
                    if (ctx.volumes[i] >= avg * 0.5)
                        return 0;
                    const mom5 = (ctx.closes[i] - ctx.closes[i - 5]) / ctx.closes[i - 5] * 100;
                    return mom5 < -0.3 ? 1 : 0;
                }
            },
            // RSI+BB组合
            {
                name: 'RSI超买+BB上轨(rsi>70)',
                factorCount: 2,
                logic: (i) => {
                    const rsi = ctx.indicators['rsi'][i];
                    const bbUpper = ctx.indicators['bb_upper'][i];
                    if (rsi > 70 && ctx.closes[i] > bbUpper)
                        return -1;
                    return 0;
                }
            },
            {
                name: 'RSI超卖+BB下轨(rsi<30)',
                factorCount: 2,
                logic: (i) => {
                    const rsi = ctx.indicators['rsi'][i];
                    const bbLower = ctx.indicators['bb_lower'][i];
                    if (rsi < 30 && ctx.closes[i] < bbLower)
                        return 1;
                    return 0;
                }
            },
        ];
    }
    // 根据策略名称查找精英策略
    findEliteStrategy(name, ctx) {
        // 只检查策略部分 (第一个 | 前面的内容)
        const strategyPart = name.split(' | ')[0].trim();
        const elites = this.getEliteStrategies(ctx);
        const found = elites.find(e => e.name === strategyPart);
        return found ? found.logic : null;
    }
    getFactorNameToId() {
        return {
            // RSI 因子
            'RSI超买': { id: 'RSI_OVERBOUGHT', defaultVal: 70 },
            'RSI超卖': { id: 'RSI_OVERSOLD', defaultVal: 30 },
            'RSI超卖回升': { id: 'RSI_REVERSAL_UP', defaultVal: 30 },
            'RSI超买回落': { id: 'RSI_REVERSAL_DOWN', defaultVal: 70 },
            'RSI超卖企稳': { id: 'RSI_OVERSOLD_STABLE', defaultVal: 30 },
            'RSI超买企稳': { id: 'RSI_OVERBOUGHT_STABLE', defaultVal: 70 },
            // 动量因子
            '动量急涨': { id: 'MOM_PUMP', defaultVal: 0.5 },
            '动量急跌': { id: 'MOM_DUMP', defaultVal: 0.5 },
            '长周期动量': { id: 'MOM_LONG', defaultVal: 1.5 },
            '下跌动量减缓': { id: 'MOM_DUMP_SLOWING', defaultVal: 0.3 },
            '上涨动量减缓': { id: 'MOM_PUMP_SLOWING', defaultVal: 0.3 },
            '非急跌中': { id: 'NOT_IN_DUMP', defaultVal: 0.5 },
            '非急涨中': { id: 'NOT_IN_PUMP', defaultVal: 0.5 },
            // v5.2: 顺势因子
            '动量顺势做多': { id: 'MOM_TREND_LONG', defaultVal: 0.15 },
            '动量顺势做空': { id: 'MOM_TREND_SHORT', defaultVal: 0.15 },
            'RSI顺势做多': { id: 'RSI_TREND_LONG', defaultVal: 65 },
            'RSI顺势做空': { id: 'RSI_TREND_SHORT', defaultVal: 35 },
            'EMA突破做多': { id: 'EMA_BREAKOUT_LONG', defaultVal: 0 },
            'EMA跌破做空': { id: 'EMA_BREAKOUT_SHORT', defaultVal: 0 },
            'BB中轨反弹做多': { id: 'BB_MID_BOUNCE_LONG', defaultVal: 0 },
            'BB中轨反弹做空': { id: 'BB_MID_BOUNCE_SHORT', defaultVal: 0 },
            'Stoch顺势做多': { id: 'STOCH_TREND_LONG', defaultVal: 60 },
            'Stoch顺势做空': { id: 'STOCH_TREND_SHORT', defaultVal: 40 },
            // 插针因子
            '上插针': { id: 'PIN_SHORT', defaultVal: 2.0 },
            '下插针': { id: 'PIN_LONG', defaultVal: 2.0 },
            // 成交量因子
            '缩量': { id: 'VOL_SHRINK', defaultVal: 0.5 },
            '放量': { id: 'VOL_SPIKE', defaultVal: 2.0 },
            // 布林带因子
            'BB上轨': { id: 'BB_UPPER', defaultVal: 0 },
            'BB下轨': { id: 'BB_LOWER', defaultVal: 0 },
            'BB收窄': { id: 'BB_SQUEEZE', defaultVal: 2.0 },
            'BB上轨回落': { id: 'BB_UPPER_REVERSAL', defaultVal: 0 },
            'BB下轨回升': { id: 'BB_LOWER_REVERSAL', defaultVal: 0 },
            'BB上轨企稳': { id: 'BB_UPPER_STABLE', defaultVal: 0 },
            'BB下轨企稳': { id: 'BB_LOWER_STABLE', defaultVal: 0 },
            // ATR 因子
            '高波动': { id: 'ATR_HIGH', defaultVal: 1.5 },
            '低波动': { id: 'ATR_LOW', defaultVal: 0.7 },
            // EMA 因子
            '价格在EMA上': { id: 'EMA_ABOVE', defaultVal: 0 },
            '价格在EMA下': { id: 'EMA_BELOW', defaultVal: 0 },
            'EMA斜率向上': { id: 'SLOPE_UP', defaultVal: 0.1 },
            'EMA斜率向下': { id: 'SLOPE_DOWN', defaultVal: 0.1 },
            // K线形态因子
            '十字星': { id: 'DOJI', defaultVal: 0.1 },
            '大阳线': { id: 'BIG_BULL', defaultVal: 0.7 },
            '大阴线': { id: 'BIG_BEAR', defaultVal: 0.7 },
            '锤子线': { id: 'HAMMER', defaultVal: 2.0 },
            // 支撑压力因子
            '接近日高': { id: 'NEAR_HIGH', defaultVal: 0.3 },
            '接近日低': { id: 'NEAR_LOW', defaultVal: 0.3 },
            // 时段因子
            '亚盘': { id: 'SESSION_ASIA', defaultVal: 0 },
            '欧盘': { id: 'SESSION_EUROPE', defaultVal: 0 },
            '美盘': { id: 'SESSION_US', defaultVal: 0 },
            '晚间': { id: 'SESSION_LATE', defaultVal: 0 },
            '排除亚盘': { id: 'EXCLUDE_ASIA', defaultVal: 0 },
            // v4.0: 行情因子 (简化为3种)
            '上涨行情': { id: 'REGIME_BULLISH', defaultVal: 0 },
            '下跌行情': { id: 'REGIME_BEARISH', defaultVal: 0 },
            '震荡行情': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            // v4.0: 兼容旧名称 (全部映射到震荡)
            '趋势行情': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '高波动行情': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '静默吸筹': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '挤压盘整': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '区间震荡': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '趋势构建': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '弱势趋势': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '强势趋势': { id: 'REGIME_BULLISH', defaultVal: 0 },
            '混乱震荡': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '高波震荡': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '力竭加速': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            '剧烈波动': { id: 'REGIME_SIDEWAYS', defaultVal: 0 },
            // 合约专用因子
            '1分钟急涨': { id: 'PRICE_PUMP_1M', defaultVal: 0.8 },
            '1分钟急跌': { id: 'PRICE_DUMP_1M', defaultVal: 0.8 },
            '3分钟急涨': { id: 'PRICE_PUMP_3M', defaultVal: 1.5 },
            '3分钟急跌': { id: 'PRICE_DUMP_3M', defaultVal: 1.5 },
            '突破前N根高点': { id: 'BREAKOUT_HIGH', defaultVal: 20 },
            '突破前N根低点': { id: 'BREAKOUT_LOW', defaultVal: 20 },
            '假突破高点': { id: 'FAKE_BREAKOUT_HIGH', defaultVal: 20 },
            '假突破低点': { id: 'FAKE_BREAKOUT_LOW', defaultVal: 20 },
            '连续N根阳线': { id: 'CONSECUTIVE_UP', defaultVal: 3 },
            '连续N根阴线': { id: 'CONSECUTIVE_DOWN', defaultVal: 3 },
            '缩量急跌后反弹': { id: 'VOL_CLIMAX_SELL', defaultVal: 2.0 },
            '缩量急涨后回调': { id: 'VOL_CLIMAX_BUY', defaultVal: 2.0 },
            'RSI底背离': { id: 'RSI_BULL_DIV', defaultVal: 10 },
            'RSI顶背离': { id: 'RSI_BEAR_DIV', defaultVal: 10 },
            // v4.1: Stochastic 因子
            'Stoch超卖': { id: 'STOCH_OVERSOLD', defaultVal: 20 },
            'Stoch超买': { id: 'STOCH_OVERBOUGHT', defaultVal: 80 },
            'Stoch超卖回升': { id: 'STOCH_REVERSAL_UP', defaultVal: 20 },
            'Stoch超买回落': { id: 'STOCH_REVERSAL_DOWN', defaultVal: 80 },
            'Stoch超卖企稳': { id: 'STOCH_OVERSOLD_STABLE', defaultVal: 20 },
            'Stoch超买企稳': { id: 'STOCH_OVERBOUGHT_STABLE', defaultVal: 80 },
            // v4.1: MACD 背离因子
            'MACD底背离': { id: 'MACD_BULL_DIV', defaultVal: 10 },
            'MACD顶背离': { id: 'MACD_BEAR_DIV', defaultVal: 10 },
            // v4.1: MA 交叉因子
            'MA金叉': { id: 'MA_CROSS_UP', defaultVal: 0 },
            'MA死叉': { id: 'MA_CROSS_DOWN', defaultVal: 0 },
            // v4.1: Z-Score 均值回归因子
            'Z-Score过高': { id: 'ZSCORE_HIGH', defaultVal: 2.0 },
            'Z-Score过低': { id: 'ZSCORE_LOW', defaultVal: 2.0 },
            'Z-Score高位回落': { id: 'ZSCORE_REVERSAL_DOWN', defaultVal: 2.0 },
            'Z-Score低位回升': { id: 'ZSCORE_REVERSAL_UP', defaultVal: 2.0 },
            'Z-Score高位企稳': { id: 'ZSCORE_HIGH_STABLE', defaultVal: 2.0 },
            'Z-Score低位企稳': { id: 'ZSCORE_LOW_STABLE', defaultVal: 2.0 },
            // v5.1: CCI 企稳/回升因子
            'CCI超买': { id: 'CCI_OVERBOUGHT', defaultVal: 100 },
            'CCI超卖': { id: 'CCI_OVERSOLD', defaultVal: 100 },
            'CCI超买回落': { id: 'CCI_REVERSAL_DOWN', defaultVal: 100 },
            'CCI超卖回升': { id: 'CCI_REVERSAL_UP', defaultVal: 100 },
            'CCI超买企稳': { id: 'CCI_OVERBOUGHT_STABLE', defaultVal: 100 },
            'CCI超卖企稳': { id: 'CCI_OVERSOLD_STABLE', defaultVal: 100 },
            // v5.1: Williams%R 企稳/回升因子
            'Williams%R超买': { id: 'WILLR_OVERBOUGHT', defaultVal: 20 },
            'Williams%R超卖': { id: 'WILLR_OVERSOLD', defaultVal: 20 },
            'Williams%R超买回落': { id: 'WILLR_REVERSAL_DOWN', defaultVal: 20 },
            'Williams%R超卖回升': { id: 'WILLR_REVERSAL_UP', defaultVal: 20 },
            'Williams%R超买企稳': { id: 'WILLR_OVERBOUGHT_STABLE', defaultVal: 20 },
            'Williams%R超卖企稳': { id: 'WILLR_OVERSOLD_STABLE', defaultVal: 20 },
            // ============================================================
            // v5.0: Flow 因子 (Tardis Order Flow 深度数据)
            // ============================================================
            // CVD 因子
            'CVD为正': { id: 'CVD_POSITIVE', defaultVal: 0 },
            'CVD为负': { id: 'CVD_NEGATIVE', defaultVal: 0 },
            'CVD大幅上升': { id: 'CVD_SPIKE_UP', defaultVal: 2.0 },
            'CVD大幅下降': { id: 'CVD_SPIKE_DOWN', defaultVal: 2.0 },
            'CVD底背离': { id: 'CVD_DIVERGENCE_BULL', defaultVal: 10 },
            'CVD顶背离': { id: 'CVD_DIVERGENCE_BEAR', defaultVal: 10 },
            // OBI 因子
            'OBI买压': { id: 'OBI_BUY_PRESSURE', defaultVal: 0.3 },
            'OBI卖压': { id: 'OBI_SELL_PRESSURE', defaultVal: 0.3 },
            'OBI极端买压': { id: 'OBI_EXTREME_BUY', defaultVal: 0.7 },
            'OBI极端卖压': { id: 'OBI_EXTREME_SELL', defaultVal: 0.7 },
            // Taker 因子
            '吃单买入主导': { id: 'TAKER_BUY_DOMINANT', defaultVal: 0.6 },
            '吃单卖出主导': { id: 'TAKER_SELL_DOMINANT', defaultVal: 0.6 },
            // Funding 因子
            '资金费率溢价': { id: 'FUNDING_PREMIUM', defaultVal: 0.001 },
            '资金费率折价': { id: 'FUNDING_DISCOUNT', defaultVal: 0.001 },
            '资金费率极端做多': { id: 'FUNDING_EXTREME_LONG', defaultVal: 0.003 },
            // OI 因子
            '持仓量增加': { id: 'OI_INCREASE', defaultVal: 0.5 },
            '持仓量减少': { id: 'OI_DECREASE', defaultVal: 0.5 },
            'OI背离做多': { id: 'OI_DIVERGENCE_BULL', defaultVal: 10 },
            'OI背离做空': { id: 'OI_DIVERGENCE_BEAR', defaultVal: 10 },
            // Liquidation 因子
            '清算尖峰': { id: 'LIQ_SPIKE', defaultVal: 3.0 },
            '连续清算': { id: 'LIQ_CASCADE', defaultVal: 3 },
            // Spread 因子
            '价差扩大': { id: 'SPREAD_WIDE', defaultVal: 2.0 },
            '价差收窄': { id: 'SPREAD_NARROW', defaultVal: 0.5 },
            // 综合 Flow 因子
            'Flow做多组合': { id: 'FLOW_BULLISH', defaultVal: 0 },
            'Flow做空组合': { id: 'FLOW_BEARISH', defaultVal: 0 },
            'Flow反转做多': { id: 'FLOW_REVERSAL_LONG', defaultVal: 0 },
            'Flow反转做空': { id: 'FLOW_REVERSAL_SHORT', defaultVal: 0 },
        };
    }
    // ============================================================
    // Context 构建
    // ============================================================
    buildContext(candles) {
        const closes = candles.map(c => c.close);
        const highs = candles.map(c => c.high);
        const lows = candles.map(c => c.low);
        const volumes = candles.map(c => c.volume);
        const opens = candles.map(c => c.open);
        const times = candles.map(c => c.time);
        const ctx = {
            closes, highs, lows, volumes, opens, times,
            indicators: {},
        };
        // v3 流因子统计: 只要有任何一根 K 线带 takerBuy 就整段计算
        // (缺流数据的 bar 记 NaN, 因子在该 bar 上不触发)
        if (candles.some(c => typeof c.takerBuy === 'number')) {
            ctx.flowStats = this.buildFlowStats(candles, closes);
        }
        // RSI
        ctx.indicators['rsi'] = this.pad(RSI.calculate({ values: closes, period: 14 }), closes.length);
        // ATR
        ctx.indicators['atr'] = this.pad(ATR.calculate({ high: highs, low: lows, close: closes, period: 14 }), closes.length);
        // Bollinger Bands
        const bb = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
        ctx.indicators['bb_upper'] = this.pad(bb.map(b => b.upper), closes.length);
        ctx.indicators['bb_lower'] = this.pad(bb.map(b => b.lower), closes.length);
        ctx.indicators['bb_middle'] = this.pad(bb.map(b => b.middle), closes.length);
        // EMA
        ctx.indicators['ema20'] = this.pad(EMA.calculate({ values: closes, period: 20 }), closes.length);
        ctx.indicators['ema9'] = this.pad(EMA.calculate({ values: closes, period: 9 }), closes.length);
        // MACD
        const macd = MACD.calculate({
            values: closes,
            fastPeriod: 12,
            slowPeriod: 26,
            signalPeriod: 9,
            SimpleMAOscillator: false,
            SimpleMASignal: false,
        });
        ctx.indicators['macd_hist'] = this.pad(macd.map(m => m.histogram ?? 0), closes.length);
        // Stochastic (%K, %D)
        const stoch = Stochastic.calculate({
            high: highs,
            low: lows,
            close: closes,
            period: 14,
            signalPeriod: 3,
        });
        ctx.indicators['stoch_k'] = this.pad(stoch.map(s => s.k), closes.length);
        ctx.indicators['stoch_d'] = this.pad(stoch.map(s => s.d), closes.length);
        // Z-Score (均值回归)
        ctx.indicators['zscore'] = this.pad(this.zscoreSeries(closes, 20), closes.length);
        // CCI (Commodity Channel Index)
        const cci = CCI.calculate({ high: highs, low: lows, close: closes, period: 20 });
        ctx.indicators['cci'] = this.pad(cci, closes.length);
        // ADX (Average Directional Index)
        const adx = ADX.calculate({ high: highs, low: lows, close: closes, period: 14 });
        ctx.indicators['adx'] = this.pad(adx.map(a => a.adx), closes.length);
        // Williams %R
        const willr = WilliamsR.calculate({ high: highs, low: lows, close: closes, period: 14 });
        ctx.indicators['willr'] = this.pad(willr, closes.length);
        // Parabolic SAR
        const psar = PSAR.calculate({ high: highs, low: lows, step: 0.02, max: 0.2 });
        ctx.indicators['psar'] = this.pad(psar, closes.length);
        // OBV (On-Balance Volume)
        const obv = OBV.calculate({ close: closes, volume: volumes });
        ctx.indicators['obv'] = this.pad(obv, closes.length);
        // VWAP (成交量加权平均价 - 简化版，每日重置)
        ctx.indicators['vwap'] = this.calculateVWAP(candles);
        // Regime
        const c1h = this.aggregate(candles, 60);
        const c4h = this.aggregate(candles, 240);
        const regimeMap = this.classifyRegime(c1h, c4h);
        ctx.indicators['regime'] = candles.map(c => {
            const hTime = Math.floor(c.time / 3600000) * 3600000;
            return regimeMap.get(hTime) || 'SIDEWAYS';
        });
        // Session
        ctx.indicators['session'] = candles.map(c => this.getSession(c.time));
        return ctx;
    }
    /**
     * 从 FlowBar 数据构建上下文 (v5.0 Tardis)
     * 支持全部 Flow 因子
     */
    // ============================================================
    // v3 流因子统计 (语义对齐 newguess/flow_factors.py: pandas rolling,
    // min_periods=win, ddof=0, 窗口含 NaN 则结果 NaN)
    // ============================================================
    rollMoments(x, win) {
        const n = x.length;
        const mean = new Array(n).fill(NaN);
        const std = new Array(n).fill(NaN);
        // 前缀和 + NaN 计数 (窗口内含 NaN -> NaN, 与 pandas min_periods=win 一致)
        const ps = new Float64Array(n + 1);
        const ps2 = new Float64Array(n + 1);
        const pn = new Int32Array(n + 1);
        for (let i = 0; i < n; i++) {
            const v = x[i];
            const bad = Number.isNaN(v);
            ps[i + 1] = ps[i] + (bad ? 0 : v);
            ps2[i + 1] = ps2[i] + (bad ? 0 : v * v);
            pn[i + 1] = pn[i] + (bad ? 1 : 0);
        }
        for (let i = win - 1; i < n; i++) {
            const lo = i - win + 1;
            if (pn[i + 1] - pn[lo] > 0)
                continue;
            const s = ps[i + 1] - ps[lo];
            const s2 = ps2[i + 1] - ps2[lo];
            const mu = s / win;
            const varr = Math.max(0, s2 / win - mu * mu);
            mean[i] = mu;
            std[i] = Math.sqrt(varr);
        }
        return { mean, std };
    }
    rollZ(x, win) {
        const { mean, std } = this.rollMoments(x, win);
        return x.map((v, i) => Number.isNaN(v) || Number.isNaN(mean[i]) || !(std[i] > 0)
            ? NaN : (v - mean[i]) / std[i]);
    }
    rollAgg(x, win, kind) {
        const { mean } = this.rollMoments(x, win);
        return kind === 'mean' ? mean : mean.map(m => (Number.isNaN(m) ? NaN : m * win));
    }
    /** 前 N 根 (不含当根) 收盘极值; 与 rolling(N,min_periods=N).min/max().shift(1) 一致 */
    priorSeries(closes, N, isMin) {
        const n = closes.length;
        const out = new Array(n).fill(NaN);
        const dq = [];
        for (let i = 0; i < n; i++) {
            const j = i - 1;
            if (j >= 0) {
                while (dq.length && (isMin
                    ? closes[dq[dq.length - 1]] >= closes[j]
                    : closes[dq[dq.length - 1]] <= closes[j]))
                    dq.pop();
                dq.push(j);
            }
            while (dq.length && dq[0] < i - N)
                dq.shift();
            if (i >= N && dq.length)
                out[i] = closes[dq[0]];
        }
        return out;
    }
    buildFlowStats(candles, closes) {
        const n = candles.length;
        const delta = new Array(n);
        const cnt = new Array(n);
        const avgSize = new Array(n);
        const buyRatio = new Array(n);
        for (let i = 0; i < n; i++) {
            const c = candles[i];
            if (typeof c.takerBuy === 'number') {
                delta[i] = 2 * c.takerBuy - c.volume;
                buyRatio[i] = c.volume > 0 ? c.takerBuy / c.volume : 0.5;
            }
            else {
                delta[i] = NaN;
                buyRatio[i] = NaN;
            }
            if (typeof c.tradeCount === 'number') {
                cnt[i] = c.tradeCount;
                avgSize[i] = c.tradeCount > 0 ? c.volume / c.tradeCount : 0;
            }
            else {
                cnt[i] = NaN;
                avgSize[i] = NaN;
            }
        }
        const ret1 = new Array(n).fill(0);
        for (let i = 1; i < n; i++) {
            ret1[i] = closes[i - 1] !== 0 ? (closes[i] - closes[i - 1]) / closes[i - 1] : 0;
        }
        return {
            deltaZ: this.rollZ(delta, 60),
            cntZ: this.rollZ(cnt, 60),
            sizeZ: this.rollZ(avgSize, 60),
            buyRatio5: this.rollAgg(buyRatio, 5, 'mean'),
            deltaSum5: this.rollAgg(delta, 5, 'sum'),
            ret1,
            retStd: this.rollMoments(ret1, 60).std,
            priorMin: new Map(),
            priorMax: new Map(),
        };
    }
    // ============================================================
    // v4 跨资产上下文 (对手币序列对齐 + 预计算; 语义对应 cross_factors.py)
    // ============================================================
    /** 把对手币 (time秒, close) 序列前向填充对齐到 ctx.times, 并预计算跨资产统计 */
    attachCrossContext(ctx, xBars) {
        const n = ctx.times.length;
        const xCloses = new Array(n).fill(NaN);
        let j = 0;
        let last = NaN;
        for (let i = 0; i < n; i++) {
            const tMs = ctx.times[i];
            while (j < xBars.length && xBars[j].time * 1000 <= tMs) {
                last = xBars[j].close;
                j++;
            }
            xCloses[i] = last;
        }
        const pct = (arr, k) => {
            const out = new Array(n).fill(NaN);
            for (let i = k; i < n; i++) {
                const a = arr[i - k];
                if (!Number.isNaN(arr[i]) && !Number.isNaN(a) && a !== 0) {
                    out[i] = (arr[i] - a) / a;
                }
            }
            return out;
        };
        const ratio = new Array(n).fill(NaN);
        for (let i = 0; i < n; i++) {
            if (!Number.isNaN(xCloses[i]) && xCloses[i] !== 0) {
                ratio[i] = ctx.closes[i] / xCloses[i];
            }
        }
        ctx.cross = {
            closes: xCloses,
            xRet5Z: this.rollZ(pct(xCloses, 5), 60),
            ownRet5Z: this.rollZ(pct(ctx.closes, 5), 60),
            ratioZ: this.rollZ(ratio, 240),
            xMom15: pct(xCloses, 15).map(v => (Number.isNaN(v) ? NaN : v * 100)),
        };
    }
    buildContextWithFlow(flowBars) {
        // 转换为标准 Candle 格式
        const candles = flowBars.map(fb => ({
            time: fb.time * 1000, // 转换为毫秒
            open: fb.open ?? fb.close,
            high: fb.high ?? fb.close,
            low: fb.low ?? fb.close,
            close: fb.close,
            volume: fb.volume,
        }));
        // 先构建基础上下文
        const ctx = this.buildContext(candles);
        // 添加 Flow 数据
        ctx.flow = {
            cvd: flowBars.map(fb => fb.cvd ?? (fb.buy_volume ?? 0) - (fb.sell_volume ?? 0)),
            cvd_cumulative: flowBars.map(fb => fb.cvd_cumulative ?? 0),
            obi: flowBars.map(fb => fb.obi ?? 0),
            taker_buy_ratio: flowBars.map(fb => fb.taker_buy_ratio ?? 0.5),
            funding_rate: flowBars.map(fb => fb.funding_rate ?? 0),
            open_interest: flowBars.map(fb => fb.open_interest ?? 0),
            liq_count: flowBars.map(fb => fb.liq_count ?? 0),
            spread: flowBars.map(fb => fb.spread ?? 0),
            l2_bid_volume: flowBars.map(fb => fb.l2_bid_volume ?? 0),
            l2_ask_volume: flowBars.map(fb => fb.l2_ask_volume ?? 0),
        };
        // 重新计算累积 CVD (如果原始数据没有)
        if (flowBars.every(fb => !fb.cvd_cumulative)) {
            let cumCVD = 0;
            ctx.flow.cvd_cumulative = ctx.flow.cvd.map(cvd => {
                cumCVD += cvd;
                return cumCVD;
            });
        }
        return ctx;
    }
    // ============================================================
    // Regime 分类 (唯一实现)
    // ============================================================
    classifyRegime(c1h, c4h) {
        const closes = c1h.map(k => k.close);
        const highs = c1h.map(k => k.high);
        const lows = c1h.map(k => k.low);
        const m20 = this.momSeries(closes, 20);
        const ema20 = EMA.calculate({ values: closes, period: 20 });
        const ema50 = EMA.calculate({ values: closes, period: 50 });
        const ker = this.kerSeries(closes, 20);
        const atr = ATR.calculate({ high: highs, low: lows, close: closes, period: 14 });
        const rATR = atr.map((a, i) => a / closes[i + (closes.length - atr.length)]);
        const bb = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });
        const bbw = bb.map(x => (x.upper - x.lower) / (x.middle || 1));
        // 对齐偏移量
        const off = {
            e20: closes.length - ema20.length,
            e50: closes.length - ema50.length,
            ker: closes.length - ker.length,
            r: closes.length - rATR.length,
            b: closes.length - bbw.length,
        };
        // 动态阈值 (基于百分位数)
        const thr = {
            up: this.q(m20, REGIME_CONFIG.trendUpPct),
            dn: this.q(m20, REGIME_CONFIG.trendDownPct),
            ker: this.q(ker, REGIME_CONFIG.trendUpPct),
            ratr: this.q(rATR, REGIME_CONFIG.highVolPct),
            bbw: this.q(bbw, REGIME_CONFIG.highVolPct),
        };
        // 第一步: 计算每根K线的原始行情
        const rawRegimes = [];
        for (let i = 0; i < c1h.length; i++) {
            const m = m20[i];
            const e20 = i >= off.e20 ? ema20[i - off.e20] : NaN;
            const e50 = i >= off.e50 ? ema50[i - off.e50] : NaN;
            const k = i >= off.ker ? ker[i - off.ker] : NaN;
            let cand = 'SIDEWAYS';
            const bull = m >= thr.up && e20 > e50 && k >= thr.ker;
            const bear = m <= thr.dn && e20 < e50 && k >= thr.ker;
            if (bull)
                cand = 'BULLISH';
            else if (bear)
                cand = 'BEARISH';
            rawRegimes.push(cand);
        }
        // 第二步: 投票平滑 (业界最佳实践 - 减少噪音)
        const voteWindow = REGIME_CONFIG.voteWindow || 5;
        const voteThreshold = REGIME_CONFIG.voteThreshold || 3;
        const smoothedRegimes = [];
        for (let i = 0; i < rawRegimes.length; i++) {
            if (i < voteWindow - 1) {
                smoothedRegimes.push(rawRegimes[i]);
                continue;
            }
            // 统计最近 voteWindow 根的行情票数
            let bullVotes = 0, bearVotes = 0;
            for (let j = i - voteWindow + 1; j <= i; j++) {
                if (rawRegimes[j] === 'BULLISH')
                    bullVotes++;
                else if (rawRegimes[j] === 'BEARISH')
                    bearVotes++;
            }
            // 需要超过阈值才能确认趋势
            if (bullVotes >= voteThreshold)
                smoothedRegimes.push('BULLISH');
            else if (bearVotes >= voteThreshold)
                smoothedRegimes.push('BEARISH');
            else
                smoothedRegimes.push('SIDEWAYS');
        }
        // 第三步: 趋势延续模式 (趋势中小回调不切换到震荡)
        const useTrendContinuation = REGIME_CONFIG.trendContinuation !== false;
        const regimeMap = new Map();
        let prev = 'SIDEWAYS';
        let dwell = 0;
        let trendStrength = 0; // 趋势强度计数器
        for (let i = 0; i < c1h.length; i++) {
            let voted = smoothedRegimes[i];
            // 趋势延续逻辑: 如果当前是趋势，下一根变震荡，检查是否真的转向
            if (useTrendContinuation && (prev === 'BULLISH' || prev === 'BEARISH')) {
                if (voted === 'SIDEWAYS') {
                    // 趋势中变震荡，检查动量方向
                    const m = m20[i];
                    if (prev === 'BULLISH' && m > 0) {
                        // 上涨趋势中，动量仍为正，保持上涨
                        voted = 'BULLISH';
                        trendStrength = Math.max(0, trendStrength - 1);
                    }
                    else if (prev === 'BEARISH' && m < 0) {
                        // 下跌趋势中，动量仍为负，保持下跌
                        voted = 'BEARISH';
                        trendStrength = Math.max(0, trendStrength - 1);
                    }
                    else {
                        // 动量反向了，允许切换
                        trendStrength = 0;
                    }
                }
                else if (voted === prev) {
                    // 趋势延续，增加强度
                    trendStrength = Math.min(10, trendStrength + 1);
                }
            }
            // Dwell 逻辑 (防止频繁切换)
            if (voted !== prev && dwell < REGIME_CONFIG.minDwellBars) {
                voted = prev;
                dwell++;
            }
            else {
                dwell = 1;
            }
            regimeMap.set(c1h[i].time, voted);
            prev = voted;
        }
        return regimeMap;
    }
    // ============================================================
    // Session 判断 (唯一实现)
    // ============================================================
    getSession(ts) {
        const h = new Date(ts).getUTCHours();
        return h >= 14 && h < 21 ? 'us' : h >= 8 && h < 14 ? 'europe' : h >= 0 && h < 8 ? 'asia' : 'late';
    }
    // ============================================================
    // 解析策略字符串
    // ============================================================
    parseStrategy(composition, ctx) {
        // 格式: "RSI超买(70) + 缩量 | 高波动行情 | 欧盘"
        // 或: "BB收窄(<2%)+突破下轨 | 高波震荡 | 美盘" (精英策略)
        const parts = composition.split(' | ').map(p => p.trim());
        const strategyPart = parts[0] || '';
        const regimePart = parts[1] || '';
        const sessionPart = parts[2] || '';
        const factorLib = this.getFactorLibrary(ctx);
        const nameToId = this.getFactorNameToId();
        // 1. 先检查是否是精英策略模板
        const eliteLogic = this.findEliteStrategy(strategyPart, ctx);
        // 2. 解析行情过滤 (精英策略和因子策略都需要)
        let regimeChecker = () => true;
        if (regimePart) {
            const regimeMapping = nameToId[regimePart];
            if (regimeMapping) {
                const regimeDef = factorLib[regimeMapping.id];
                if (regimeDef) {
                    regimeChecker = (i) => regimeDef.logic(i, ctx, 0) !== 0;
                }
            }
        }
        // 3. 解析时段过滤 (精英策略和因子策略都需要)
        let sessionChecker = () => true;
        if (sessionPart) {
            const sessionMapping = nameToId[sessionPart];
            if (sessionMapping) {
                const sessionDef = factorLib[sessionMapping.id];
                if (sessionDef) {
                    sessionChecker = (i) => sessionDef.logic(i, ctx, 0) !== 0;
                }
            }
        }
        // 4. 如果是精英策略，组合精英逻辑 + 行情/时段过滤
        if (eliteLogic) {
            return (i) => {
                if (!regimeChecker(i))
                    return 0;
                if (!sessionChecker(i))
                    return 0;
                return eliteLogic(i);
            };
        }
        // 5. 否则用因子库解析
        const factors = strategyPart.split('+').map(f => f.trim());
        const factorCheckers = [];
        for (const factor of factors) {
            // 提取因子名称和参数
            const match = factor.match(/^([^\(]+)(?:\(([^)]+)\))?$/);
            if (!match)
                continue;
            const factorName = match[1].trim();
            const paramStr = match[2];
            // 查找因子定义
            const mapping = nameToId[factorName];
            if (!mapping) {
                log.warn(`[StrategyEngine] Unknown factor: ${factorName}`);
                continue;
            }
            const factorDef = factorLib[mapping.id];
            if (!factorDef)
                continue;
            const paramVal = paramStr ? parseFloat(paramStr) : mapping.defaultVal;
            factorCheckers.push({
                check: (i) => factorDef.logic(i, ctx, paramVal),
            });
        }
        // 返回信号函数
        return (i) => {
            if (!regimeChecker(i))
                return 0;
            if (!sessionChecker(i))
                return 0;
            let direction = 0;
            for (const fc of factorCheckers) {
                const res = fc.check(i);
                if (res === 0)
                    return 0; // 任一因子不满足
                if (res === 1 || res === -1)
                    direction = res; // 方向因子
                // res === 2 表示过滤因子通过，继续
            }
            return direction;
        };
    }
    // ============================================================
    // 回测执行 (唯一实现)
    // ============================================================
    /**
     * 回测执行
     *
     * @param ctx 策略上下文
     * @param signalFn 信号函数
     * @param holdBars 持仓K线数
     * @param cooldownBars 冷却K线数
     * @param userStartTimeMs 可选，用户请求的开始时间(毫秒)，用于过滤掉预热期交易
     */
    backtest(ctx, signalFn, holdBars = 10, cooldownBars = 10, // 10分钟冷却 (同一策略10分钟内只触发一次)
    userStartTimeMs // 可选：只统计此时间之后的交易
    ) {
        const { closes, times } = ctx;
        const length = closes.length;
        let signals = 0, wins = 0, pnl = 0;
        const equityCurve = [];
        const trades = [];
        let lastSignalBar = -cooldownBars - 1;
        for (let i = 50; i < length - holdBars; i++) {
            // 冷却检查
            if (i - lastSignalBar < cooldownBars)
                continue;
            // 如果指定了 userStartTimeMs，跳过预热期的信号
            if (userStartTimeMs && times[i] < userStartTimeMs)
                continue;
            const res = signalFn(i);
            if (res !== 0) {
                signals++;
                lastSignalBar = i;
                const entry = closes[i];
                const exit = closes[i + holdBars];
                const pricePnl = res === 1 ? (exit - entry) : (entry - exit);
                const isWin = pricePnl > 0;
                const tradePnl = isWin ? 0.8 : -1.0;
                if (isWin) {
                    wins++;
                    pnl += 0.8;
                }
                else {
                    pnl -= 1.0;
                }
                trades.push({
                    entryTime: times[i],
                    entryPrice: entry,
                    exitTime: times[i + holdBars],
                    exitPrice: exit,
                    direction: res === 1 ? 'CALL' : 'PUT',
                    result: isWin ? 'WIN' : 'LOSS',
                    pnl: tradePnl,
                });
                if (signals % 5 === 0)
                    equityCurve.push(Number(pnl.toFixed(2)));
            }
        }
        if (equityCurve.length === 0 || equityCurve[equityCurve.length - 1] !== Number(pnl.toFixed(2))) {
            equityCurve.push(Number(pnl.toFixed(2)));
        }
        return { signals, wins, pnl, equityCurve, trades };
    }
    // ============================================================
    // 辅助方法
    // ============================================================
    pad(arr, targetLen, fillVal) {
        const diff = targetLen - arr.length;
        if (diff <= 0)
            return arr;
        const fill = fillVal !== undefined ? fillVal : (typeof arr[0] === 'number' ? 0 : arr[0]);
        return [...new Array(diff).fill(fill), ...arr];
    }
    aggregate(candles, minutes) {
        const out = [];
        const ms = minutes * 60 * 1000;
        const grouped = new Map();
        for (const c of candles) {
            const period = Math.floor(c.time / ms) * ms;
            if (!grouped.has(period))
                grouped.set(period, []);
            grouped.get(period).push(c);
        }
        const sortedKeys = Array.from(grouped.keys()).sort((a, b) => a - b);
        for (const time of sortedKeys) {
            const group = grouped.get(time);
            if (group.length === 0)
                continue;
            out.push({
                time,
                open: group[0].open,
                high: Math.max(...group.map(c => c.high)),
                low: Math.min(...group.map(c => c.low)),
                close: group[group.length - 1].close,
                volume: group.reduce((s, c) => s + c.volume, 0),
            });
        }
        return out;
    }
    momSeries(v, n) {
        const out = [];
        for (let i = 0; i < v.length; i++) {
            if (i < n) {
                out.push(NaN);
                continue;
            }
            out.push((v[i] - v[i - n]) / v[i - n] * 100);
        }
        return out;
    }
    kerSeries(v, n) {
        const out = [];
        for (let i = 0; i < v.length; i++) {
            if (i < n) {
                out.push(NaN);
                continue;
            }
            const ch = Math.abs(v[i] - v[i - n]);
            let vol = 0;
            for (let j = i - n + 1; j <= i; j++)
                vol += Math.abs(v[j] - v[j - 1]);
            out.push(vol === 0 ? 0 : ch / vol);
        }
        return out;
    }
    zscoreSeries(v, n) {
        const out = [];
        for (let i = 0; i < v.length; i++) {
            if (i < n - 1) {
                out.push(NaN);
                continue;
            }
            const slice = v.slice(i - n + 1, i + 1);
            const mean = slice.reduce((a, b) => a + b, 0) / n;
            const std = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
            if (std === 0) {
                out.push(0);
                continue;
            }
            out.push((v[i] - mean) / std);
        }
        return out;
    }
    /**
     * 计算 VWAP (成交量加权平均价)
     * 简化版: 使用滚动窗口而不是每日重置
     */
    calculateVWAP(candles) {
        const out = [];
        let cumPV = 0; // 累计价量
        let cumVol = 0; // 累计成交量
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const typicalPrice = (c.high + c.low + c.close) / 3;
            cumPV += typicalPrice * c.volume;
            cumVol += c.volume;
            if (cumVol === 0) {
                out.push(c.close);
            }
            else {
                out.push(cumPV / cumVol);
            }
        }
        return out;
    }
    q(arr, p) {
        const a = arr.filter(Number.isFinite).slice().sort((x, y) => x - y);
        if (!a.length)
            return 0;
        const i = Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)));
        return a[i];
    }
}
// 导出单例
export const strategyEngine = StrategyEngine.getInstance();
