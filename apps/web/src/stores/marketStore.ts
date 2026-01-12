import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Candle, CVDBar, Signal, TickData, AIAnalysis, BacktestStats } from '@/types';
import type { MarketRegime, StrategyType, Timeframe } from '@/lib/utils';

// ====== 性能统计类型 ======
export interface PerformanceStats {
  totalSignals: number;
  winRate: number;
  avgConfidence: number;
  todaySignals: number;
  todayWinRate: number;
}

// ====== AI 状态类型 ======
export interface AIStatus {
  llmEnabled: boolean;
  smartTraderEnabled: boolean;
  lastVerification: number | null;
}

// ====== 主 Store 接口 ======
interface MarketState {
  // 连接状态
  isConnected: boolean;
  setConnected: (connected: boolean) => void;

  // 当前订阅
  symbol: string;
  timeframe: Timeframe;
  setSymbol: (symbol: string) => void;
  setTimeframe: (timeframe: Timeframe) => void;

  // ⭐ 每个 symbol 的实时价格
  symbolPrices: Record<string, number>;
  updateSymbolPrice: (symbol: string, price: number) => void;

  // ⭐ 市场状态 (Regime Bar)
  marketRegime: MarketRegime;
  setMarketRegime: (regime: MarketRegime) => void;

  // ⭐ 策略选择器
  activeStrategy: StrategyType;
  setActiveStrategy: (strategy: StrategyType) => void;

  // ⭐ K线倒计时 (秒)
  candleCountdown: number;
  setCandleCountdown: (seconds: number) => void;

  // ⭐ 二元期权到期时间 (分钟)
  optionExpiry: number;
  setOptionExpiry: (minutes: number) => void;

  // K线数据 (多时间周期缓存)
  klines: Candle[];
  klinesCache: Record<string, Candle[]>;
  setKlines: (klines: Candle[]) => void;
  setKlinesForTimeframe: (tf: string, klines: Candle[]) => void;
  updateKline: (kline: Candle) => void;

  // CVD 数据
  cvd: CVDBar[];
  cvdCache: Record<string, CVDBar[]>;
  currentCvd: { value: number; cumulative: number };
  setCvd: (cvd: CVDBar[]) => void;
  setCvdForTimeframe: (tf: string, cvd: CVDBar[]) => void;
  updateCvd: (cvd: { value: number; cumulative: number }) => void;

  // 指标
  rsi: number | null;
  bollinger: { lower: number; middle: number; upper: number } | null;
  updateIndicators: (indicators: TickData['indicators']) => void;

  // 信号
  currentSignal: Signal | null;
  signalHistory: Signal[];
  setCurrentSignal: (signal: Signal | null) => void;
  addSignal: (signal: Signal) => void;
  setSignalHistory: (signals: Signal[]) => void;
  updateSignalResult: (signalTime: number, result: Signal['result'], exitPrice: number, pnl: number) => void;
  updateSignalReview: (signalTime: number, aiReview: string) => void;

  // AI 分析
  aiAnalysis: AIAnalysis | null;
  setAIAnalysis: (analysis: AIAnalysis | null) => void;

  // 回测统计
  backtestStats: BacktestStats;
  setBacktestStats: (stats: BacktestStats) => void;

  // 性能统计
  stats: PerformanceStats;
  setStats: (stats: PerformanceStats) => void;

  // AI 状态
  aiStatus: AIStatus;
  setAIStatus: (status: Partial<AIStatus>) => void;

  // 初始化
  initialize: (data: {
    symbol: string;
    timeframe: string;
    klines: Candle[];
    cvd: CVDBar[];
    signals: Signal[];
  }) => void;

  // 切换时间周期
  switchTimeframe: (tf: Timeframe) => void;

  // 重置
  reset: () => void;
}

// ====== 初始状态 ======
const initialState = {
  isConnected: false,
  symbol: 'BTCUSDT',
  timeframe: '5m' as Timeframe,
  marketRegime: 'SIDEWAYS' as MarketRegime,
  activeStrategy: 'BALANCED' as StrategyType,
  candleCountdown: 0,
  optionExpiry: 10, // 默认 10 分钟持仓时间
  symbolPrices: {} as Record<string, number>,
  klines: [] as Candle[],
  klinesCache: {} as Record<string, Candle[]>,
  cvd: [] as CVDBar[],
  cvdCache: {} as Record<string, CVDBar[]>,
  currentCvd: { value: 0, cumulative: 0 },
  rsi: null as number | null,
  bollinger: null as { lower: number; middle: number; upper: number } | null,
  currentSignal: null as Signal | null,
  signalHistory: [] as Signal[],
  aiAnalysis: null as AIAnalysis | null,
  backtestStats: {
    totalSignals: 0,
    winCount: 0,
    lossCount: 0,
    winRate: 0,
    avgWin: 0,
    avgLoss: 0,
    profitFactor: 0,
    maxDrawdown: 0,
    todaySignals: 0,
    todayWinRate: 0,
    streak: 0,
  } as BacktestStats,
  stats: {
    totalSignals: 0,
    winRate: 0,
    avgConfidence: 0,
    todaySignals: 0,
    todayWinRate: 0,
  },
  aiStatus: {
    llmEnabled: false,
    smartTraderEnabled: false,
    lastVerification: null,
  },
};

// ====== Store 创建 ======
export const useMarketStore = create<MarketState>()(
  persist(
    (set) => ({
      ...initialState,

      // 连接状态
      setConnected: (connected) => set({ isConnected: connected }),

      // 订阅设置 - Symbol 变化时清空缓存
      setSymbol: (symbol) => set((state) => {
        // 如果 symbol 变化，清空缓存
        if (state.symbol !== symbol) {
          return {
            symbol,
            klines: [],
            cvd: [],
            klinesCache: {},
            cvdCache: {},
            currentSignal: null,
          };
        }
        return { symbol };
      }),
      setTimeframe: (timeframe) => set({ timeframe }),

      // ⭐ 市场状态
      setMarketRegime: (marketRegime) => set({ marketRegime }),

      // ⭐ 策略选择
      setActiveStrategy: (activeStrategy) => set({ activeStrategy }),

      // ⭐ 倒计时
      setCandleCountdown: (candleCountdown) => set({ candleCountdown }),

      // ⭐ 二元期权到期时间
      setOptionExpiry: (optionExpiry) => set({ optionExpiry }),

      // ⭐ 每个 symbol 的实时价格
      updateSymbolPrice: (symbol, price) =>
        set((state) => ({
          symbolPrices: { ...state.symbolPrices, [symbol]: price },
        })),

      // K线数据
      setKlines: (klines) => set({ klines }),
      setKlinesForTimeframe: (tf, klines) =>
        set((state) => ({
          klinesCache: { ...state.klinesCache, [tf]: klines },
        })),
      updateKline: (kline) =>
        set((state) => {
          const klines = [...state.klines];
          const lastIndex = klines.length - 1;

          if (lastIndex >= 0 && klines[lastIndex].time === kline.time) {
            klines[lastIndex] = kline;
          } else {
            klines.push(kline);
            if (klines.length > 1000) {
              klines.shift();
            }
          }

          return { klines };
        }),

      // CVD 数据
      setCvd: (cvd) => set({ cvd }),
      setCvdForTimeframe: (tf, cvd) =>
        set((state) => ({
          cvdCache: { ...state.cvdCache, [tf]: cvd },
        })),
      updateCvd: (currentCvd) => set({ currentCvd }),

      // 指标
      updateIndicators: (indicators) =>
        set({
          rsi: indicators.rsi,
          bollinger: indicators.bollinger,
        }),

      // 信号
      setCurrentSignal: (currentSignal) => set({ currentSignal }),
      addSignal: (signal) =>
        set((state) => ({
          signalHistory: [{ 
            ...signal, 
            result: 'pending' as const,
            // 根据 AI 决策设置 executed 字段
            executed: signal.aiApproved === true,
          }, ...state.signalHistory].slice(0, 100),
          currentSignal: signal,
        })),
      // 批量设置信号历史（用于从后端加载回测数据）
      setSignalHistory: (signals) => set({ signalHistory: signals }),
      updateSignalResult: (signalTime, result, exitPrice, pnl) =>
        set((state) => ({
          signalHistory: state.signalHistory.map((s) =>
            s.time === signalTime ? { ...s, result, exitPrice, exitTime: Date.now(), pnl } : s
          ),
        })),
      updateSignalReview: (signalTime, aiReview) =>
        set((state) => ({
          signalHistory: state.signalHistory.map((s) =>
            s.time === signalTime ? { ...s, aiReview } : s
          ),
        })),

      // AI 分析
      setAIAnalysis: (aiAnalysis) => set({ aiAnalysis }),

      // 回测统计
      setBacktestStats: (backtestStats) => set({ backtestStats }),

      // 性能统计
      setStats: (stats) => set({ stats }),

      // AI 状态
      setAIStatus: (status) =>
        set((state) => ({
          aiStatus: { ...state.aiStatus, ...status },
        })),

      // 初始化
      initialize: (data) =>
        set((state) => ({
          symbol: data.symbol,
          timeframe: data.timeframe as Timeframe,
          klines: data.klines,
          cvd: data.cvd,
          // 保留信号的原始 result 状态，如果没有则设为 pending
          signalHistory: data.signals.map(s => ({ 
            ...s, 
            result: s.result || 'pending' as const,
            // 根据 AI 决策设置 executed 字段
            executed: s.aiApproved === true,
          })),
          currentSignal: data.signals[0] || null,
          klinesCache: { ...state.klinesCache, [data.timeframe]: data.klines },
          cvdCache: { ...state.cvdCache, [data.timeframe]: data.cvd },
        })),

      // 切换时间周期 (从缓存加载)
      switchTimeframe: (tf) =>
        set((state) => {
          const cachedKlines = state.klinesCache[tf] || [];
          const cachedCvd = state.cvdCache[tf] || [];
          return {
            timeframe: tf,
            klines: cachedKlines,
            cvd: cachedCvd,
          };
        }),

      // 重置
      reset: () => set(initialState),
    }),
    {
      name: 'cryptopulse-market-store',
      // 只持久化用户偏好设置
      partialize: (state) => ({
        activeStrategy: state.activeStrategy,
        timeframe: state.timeframe,
      }) as MarketState,
    }
  )
);
