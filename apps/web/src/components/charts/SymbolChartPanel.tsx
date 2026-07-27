'use client';

import { useEffect, useRef, useState, memo, useCallback } from 'react';
import { createChart, type IChartApi, type ISeriesApi, ColorType } from 'lightweight-charts';
import { TrendingUp, TrendingDown, Wifi, WifiOff, Activity } from 'lucide-react';
import { formatPrice, formatCompactNumber, cn } from '@/lib/utils';

// 行情历史数据类型
interface RegimeHistoryItem {
  time: number;
  regime: string;
  regime_cn: string;
  color: string;
  confidence: number;
}

// HMM 实时行情类型
interface HmmRealtimeRegime {
  regime: string;
  regime_cn: string;
  color: string;
  confidence: number;
}

// v4.0 行情类型常量 - 用于图例 (3 种)
const REGIME_TYPES = [
  { name: 'BULLISH', cn: '上涨', color: '#22C55E' },
  { name: 'BEARISH', cn: '下跌', color: '#EF4444' },
  { name: 'SIDEWAYS', cn: '震荡', color: '#94A3B8' },
];

// 行情颜色映射 - 只有3种
const REGIME_COLORS: Record<string, string> = {
  'BULLISH': '#22C55E',
  'BEARISH': '#EF4444',
  'SIDEWAYS': '#94A3B8',
};

// 类型定义
interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface CVDBar {
  time: number;
  value: number;
}

interface SymbolChartPanelProps {
  symbol: string;
}

// 获取用户本地时区偏移 (秒) - 用于图表时间轴显示本地时间
const getTimezoneOffsetSeconds = () => {
  return -new Date().getTimezoneOffset() * 60; // 中国是 +28800 (UTC+8 = 8*3600)
};

// K线时间周期选项
const timeframeOptions = [
  { value: '1m', label: '1分' },
  { value: '5m', label: '5分' },
  { value: '10m', label: '10分' },
  { value: '15m', label: '15分' },
  { value: '30m', label: '30分' },
  { value: '1h', label: '1时' },
  { value: '4h', label: '4时' },
];

// 固定的右侧价格轴宽度 - 确保三个图表对齐
const PRICE_SCALE_WIDTH = 80;

// Chart 配置
const chartOptions = {
  layout: {
    background: { type: ColorType.Solid, color: 'transparent' },
    textColor: '#A1A1AA',
  },
  grid: {
    vertLines: { color: '#27272A' },
    horzLines: { color: '#27272A' },
  },
  crosshair: {
    mode: 0,
    vertLine: {
      color: '#0052FF',
      style: 2,
      labelBackgroundColor: '#0052FF',
    },
    horzLine: {
      color: '#0052FF',
      style: 2,
      labelBackgroundColor: '#0052FF',
    },
  },
  timeScale: {
    borderColor: '#27272A',
    timeVisible: true,
    secondsVisible: false,
  },
  rightPriceScale: {
    borderColor: '#27272A',
    minimumWidth: PRICE_SCALE_WIDTH,
  },
};

// 初始加载条数 (先加载最新的，拖动时再加载更多)
const INITIAL_LOAD_LIMIT = 500;  // 初始加载 500 条
const LOAD_MORE_LIMIT = 1000;    // 每次加载更多 1000 条
const MAX_CHART_BARS = 10000;    // 图表最大显示 10000 条 (避免性能问题)

// 从后端 API 获取 K 线数据
async function fetchKlinesFromBackend(symbol: string, timeframe: string, limit = INITIAL_LOAD_LIMIT): Promise<{ klines: Candle[]; cvd: CVDBar[] }> {
  try {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';
    const url = `${apiUrl}/api/history?symbol=${symbol}&timeframe=${timeframe}&limit=${limit}`;
    const res = await fetch(url);
    const data = await res.json();
    
    return {
      klines: data.klines || [],
      cvd: data.cvd || [],
    };
  } catch {
    return { klines: [], cvd: [] };
  }
}

// 从 K线计算 CVD - 确保和 K线时间完全对齐
function calculateCVDFromKlines(klines: Candle[]): CVDBar[] {
  if (klines.length === 0) return [];
  
  const cvdBars: CVDBar[] = [];
  
  // 第一根: 用当前 K线的涨跌方向
  const firstK = klines[0];
  const firstDelta = firstK.close >= firstK.open ? firstK.volume : -firstK.volume;
  cvdBars.push({ time: firstK.time, value: firstDelta });
  
  // 后续 K线: 与前一根比较
  for (let i = 1; i < klines.length; i++) {
    const k = klines[i];
    const prevK = klines[i - 1];
    const delta = k.close > prevK.close ? k.volume : -k.volume;
    cvdBars.push({ time: k.time, value: delta });
  }
  
  return cvdBars;
}

// 获取批量行情历史数据
async function fetchRegimeHistory(
  symbol: string, 
  timeframe: string, 
  limit = 500,
  startTime?: number,
  endTime?: number,
  useHmm = false, // 默认使用多周期计算
): Promise<RegimeHistoryItem[]> {
  try {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';
    
    let url: string;
    if (useHmm) {
      // 使用 HMM 服务
      const okxSymbol = symbol === 'BTCUSDT' ? 'BTC-USDT-SWAP' : 'ETH-USDT-SWAP';
      url = `${apiUrl}/api/regime/hmm/batch?symbol=${okxSymbol}&limit=${limit}&timeframe=${timeframe}`;
      if (startTime) url += `&startTime=${startTime}`;
      if (endTime) url += `&endTime=${endTime}`;
    } else {
      // 使用多周期计算服务（从 SQLite 读取历史）
      url = `${apiUrl}/api/regime/multi-timeframe?symbol=${symbol}&timeframe=${timeframe}&limit=${limit}`;
      if (startTime) url += `&startTime=${startTime}`;
      if (endTime) url += `&endTime=${endTime}`;
    }
    
    const res = await fetch(url);
    const data = await res.json();
    
    if (data.success && data.regimes) {
      // 直接返回数据，时间戳已经是毫秒级
      return data.regimes;
    }
    return [];
  } catch (error) {
    console.error('Failed to fetch regime history:', error);
    return [];
  }
}

function SymbolChartPanelInner({ symbol }: SymbolChartPanelProps) {
  const klineContainerRef = useRef<HTMLDivElement>(null);
  const cvdContainerRef = useRef<HTMLDivElement>(null);
  const regimeContainerRef = useRef<HTMLDivElement>(null);
  const klineChartRef = useRef<IChartApi | null>(null);
  const cvdChartRef = useRef<IChartApi | null>(null);
  const regimeChartRef = useRef<IChartApi | null>(null);
  const klineSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const cvdSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const regimeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  
  const [timeframe, setTimeframe] = useState('5m');
  const [klines, setKlines] = useState<Candle[]>([]);
  const [cvd, setCvd] = useState<CVDBar[]>([]);
  const [regimeHistory, setRegimeHistory] = useState<RegimeHistoryItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isConnected, setIsConnected] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [currentRegime, setCurrentRegime] = useState<HmmRealtimeRegime | null>(null); // HMM 实时行情
  const isFirstLoadRef = useRef(true);
  const earliestTimeRef = useRef<number | null>(null); // 记录已加载的最早时间
  const klinesRef = useRef<Candle[]>([]); // 用于初始化时获取最新数据
  const cvdRef = useRef<CVDBar[]>([]);
  const hasMoreHistoryRef = useRef(hasMoreHistory);
  const isLoadingMoreRef = useRef(isLoadingMore);
  const loadMoreHistoryRef = useRef<() => Promise<void>>();

  // 初始加载数据 (先加载 K 线，再根据 K 线时间范围加载行情数据)
  const loadData = useCallback(async (isInitial = false) => {
    if (isInitial) {
      setIsLoading(true);
      isFirstLoadRef.current = true;
      setHasMoreHistory(true);
      earliestTimeRef.current = null;
    }
    
    console.log(`📊 [${symbol}] Loading ${timeframe} data (initial: ${INITIAL_LOAD_LIMIT})...`);
    
    // 1. 先获取 K 线数据
    const klineResult = await fetchKlinesFromBackend(symbol, timeframe, INITIAL_LOAD_LIMIT);
    const { klines: data, cvd: backendCvd } = klineResult;
    
    if (data.length > 0) {
      console.log(`✅ [${symbol}] Loaded ${data.length} candles from backend`);
      setKlines(data);
      // 优先使用后端返回的真实 CVD 数据
      // 条件: CVD 数量至少是 K 线数量的 80%，且时间范围对齐
      // 覆盖率上限为 100%（CVD 可以比 K 线多，但覆盖率不能超过 100%）
      const cvdCoverage = backendCvd && backendCvd.length > 0 
        ? Math.min(backendCvd.length, data.length) / data.length 
        : 0;
      const isTimeAligned = backendCvd && backendCvd.length > 0 && 
        backendCvd[backendCvd.length - 1]?.time >= data[data.length - 1]?.time - 600; // 最后时间差 <= 10分钟（允许一个周期的延迟）
      
      if (backendCvd && backendCvd.length > 0 && cvdCoverage >= 0.8 && isTimeAligned) {
        console.log(`✅ [${symbol}] Using real CVD data from backend (${backendCvd.length} bars, ${(cvdCoverage * 100).toFixed(1)}% coverage)`);
        setCvd(backendCvd);
      } else {
        console.log(`⚠️ [${symbol}] Backend CVD insufficient (${backendCvd?.length || 0} bars, ${(cvdCoverage * 100).toFixed(1)}% coverage, timeAligned: ${isTimeAligned}), falling back to calculated CVD`);
        setCvd(calculateCVDFromKlines(data));
      }
      setIsConnected(true);
      // 记录最早时间
      earliestTimeRef.current = data[0]?.time || null;
      
      // 2. 根据 K 线时间范围获取行情数据
      const startTime = data[0]?.time;
      const endTime = data[data.length - 1]?.time;
      console.log(`📊 [${symbol}] Fetching regime data from ${startTime} to ${endTime}...`);
      
      const regimeResult = await fetchRegimeHistory(
        symbol, 
        timeframe, 
        data.length, // 请求与K线数量相同的行情数据
        startTime, 
        endTime, 
        false // 使用多周期计算服务（v4.0 简化版）
      );
      
      if (regimeResult.length > 0) {
        // 过滤只保留与 K 线时间范围匹配的数据
        const filtered = regimeResult.filter(r => r.time >= startTime && r.time <= endTime);
        setRegimeHistory(filtered);
        console.log(`✅ [${symbol}] Loaded ${filtered.length} regime items for ${timeframe}`);
      }
    } else {
      console.log(`⚠️ [${symbol}] No data available from backend`);
      setIsConnected(false);
    }
    
    if (isInitial) {
      setIsLoading(false);
    }
  }, [symbol, timeframe]);
  
  // 加载更多历史数据 (拖动到左侧时触发)
  const loadMoreHistory = useCallback(async () => {
    if (isLoadingMore || !hasMoreHistory || !earliestTimeRef.current) return;
    if (klines.length >= MAX_CHART_BARS) {
      console.log(`⚠️ [${symbol}] Max bars reached (${MAX_CHART_BARS})`);
      setHasMoreHistory(false);
      return;
    }

    setIsLoadingMore(true);
    console.log(`📊 [${symbol}] Loading more history...`);

    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';
      const prevEarliest = earliestTimeRef.current; // 记录加载前的最早时间
      // 请求 prevEarliest 之前的数据
      const url = `${apiUrl}/api/history?symbol=${symbol}&timeframe=${timeframe}&limit=${LOAD_MORE_LIMIT}&endTime=${prevEarliest}`;
      const res = await fetch(url);
      const data = await res.json();

      if (data.klines && data.klines.length > 0) {
        console.log(`✅ [${symbol}] Loaded ${data.klines.length} more candles`);
        const newStart = data.klines[0]?.time as number;
        const newEnd = prevEarliest as number;
        const backendCvd = data.cvd || [];

        // 先合并K线并更新CVD
        setKlines(prev => {
          const merged = [...data.klines, ...prev];
          const sorted = merged.sort((a, b) => a.time - b.time);
          const unique = sorted.filter((k, i, arr) => i === 0 || k.time !== arr[i - 1].time);
          const result = unique.slice(-MAX_CHART_BARS);
          
          // 加载更多历史数据时，始终使用计算的 CVD
          // 因为历史数据没有真实的 tick CVD，后端返回的 CVD 数量不足
          setCvd(calculateCVDFromKlines(result));
          return result;
        });
        // 更新最早时间
        earliestTimeRef.current = newStart || prevEarliest;

        // 同步拉取这一段对应的行情数据（使用多周期计算服务）
        try {
          const regimeChunk = await fetchRegimeHistory(
            symbol,
            timeframe,
            data.klines.length,
            newStart,
            newEnd,
            false // 使用多周期计算服务（v4.0 简化版）
          );
          if (regimeChunk.length > 0) {
            setRegimeHistory(prev => {
              // 仅合并 [newStart, newEnd] 区间内的数据
              const filteredChunk = regimeChunk.filter(r => r.time >= newStart && r.time <= newEnd);
              const merged = [...filteredChunk, ...prev];
              // 去重并按时间升序
              const map = new Map<number, RegimeHistoryItem>();
              for (const r of merged) map.set(r.time, r);
              return Array.from(map.values()).sort((a, b) => a.time - b.time);
            });
          }
        } catch (e) {
          console.warn(`⚠️ [${symbol}] Failed to fetch regime chunk:`, e);
        }

        // 只在"没有前进"或完全为空时才停止；
        // 有些分页会因为边界对齐导致 < limit，但仍有更早数据。
        const progressed = newStart && newStart < (prevEarliest || Number.MAX_SAFE_INTEGER);
        if (!progressed || (data.klines?.length || 0) === 0) {
          setHasMoreHistory(false);
        }
      } else {
        setHasMoreHistory(false);
      }
    } catch (error) {
      console.error(`❌ [${symbol}] Failed to load more history:`, error);
    } finally {
      setIsLoadingMore(false);
    }
  }, [symbol, timeframe, isLoadingMore, hasMoreHistory, klines.length]);

  // 更新 refs
  klinesRef.current = klines;
  cvdRef.current = cvd;
  const regimeHistoryRef = useRef<RegimeHistoryItem[]>([]);
  regimeHistoryRef.current = regimeHistory;
  hasMoreHistoryRef.current = hasMoreHistory;
  isLoadingMoreRef.current = isLoadingMore;
  loadMoreHistoryRef.current = loadMoreHistory;

  // 切换 timeframe 时重置图表
  useEffect(() => {
    // 销毁现有图表
    if (klineChartRef.current) {
      klineChartRef.current.remove();
      klineChartRef.current = null;
      klineSeriesRef.current = null;
      volumeSeriesRef.current = null;
    }
    if (cvdChartRef.current) {
      cvdChartRef.current.remove();
      cvdChartRef.current = null;
      cvdSeriesRef.current = null;
    }
    if (regimeChartRef.current) {
      regimeChartRef.current.remove();
      regimeChartRef.current = null;
      regimeSeriesRef.current = null;
    }
    
    // 重置状态
    setKlines([]);
    setCvd([]);
    setRegimeHistory([]);
    isFirstLoadRef.current = true;
    earliestTimeRef.current = null;
    setHasMoreHistory(true);
    
    // 加载新数据
    loadData(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, timeframe]); // 依赖 symbol 和 timeframe，不依赖 loadData 避免重复触发

  // 加载 HMM 实时行情 (用于工具栏和右侧标签显示)
  useEffect(() => {
    const fetchHmmRealtime = async () => {
      try {
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';
        const okxSymbol = symbol === 'BTCUSDT' ? 'BTC-USDT-SWAP' : 'ETH-USDT-SWAP';
        const res = await fetch(`${apiUrl}/api/regime/hmm?symbol=${okxSymbol}`);
        const data = await res.json();
        if (data.available && data.regime) {
          setCurrentRegime({
            regime: data.regime.regime,
            regime_cn: data.regime.regime_cn,
            color: data.regime.color,
            confidence: data.regime.confidence,
          });
        }
      } catch (error) {
        console.log('HMM realtime fetch failed:', error);
      }
    };

    fetchHmmRealtime();
    const interval = setInterval(fetchHmmRealtime, 30000); // 每 30 秒更新
    return () => clearInterval(interval);
  }, [symbol]);
  
  // WebSocket 实时更新最后一根 K 线 - 使用全局单例避免重复创建
  useEffect(() => {
    const wsUrl = process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:3005';
    const { io } = require('socket.io-client');
    
    // 使用全局单例
    const globalKey = `__chartSocket_${symbol}`;
    let socket = (window as any)[globalKey];
    
    if (!socket) {
      socket = io(wsUrl, { 
        transports: ['websocket', 'polling'],
        forceNew: false,
      });
      (window as any)[globalKey] = socket;
    }
    
    const handleUpdate = (payload: any) => {
      // 只处理当前 symbol 的数据
      if (payload.symbol !== symbol) return;
      
      const tfData = payload.data?.[timeframe];
      if (!tfData?.kline) return;
      
      const newKline = tfData.kline as Candle;
      const marketRegime = payload.marketRegime; // 获取当前行情
      
      setKlines(prev => {
        if (prev.length === 0) return prev;
        const last = prev[prev.length - 1];
        
        if (last.time === newKline.time) {
          // 更新最后一根
          const updated = [...prev];
          updated[updated.length - 1] = newKline;
          return updated;
        } else if (newKline.time > last.time) {
          // 新增一根
          return [...prev, newKline];
        }
        return prev;
      });
      
      // 同步更新 CVD
      setCvd(prev => {
        if (prev.length === 0) return prev;
        const lastCvd = prev[prev.length - 1];
        const klineList = [...klines];
        if (klineList.length >= 2) {
          const lastK = klineList[klineList.length - 1];
          const prevK = klineList[klineList.length - 2];
          const delta = lastK.close > prevK.close ? lastK.volume : -lastK.volume;
          
          if (lastCvd.time === newKline.time) {
            const updated = [...prev];
            updated[updated.length - 1] = { time: newKline.time, value: delta };
            return updated;
          } else if (newKline.time > lastCvd.time) {
            return [...prev, { time: newKline.time, value: delta }];
          }
        }
        return prev;
      });
      
      // 同步更新行情历史 - 为新 K 线添加对应的 regime
      if (marketRegime) {
        const regimeColor = REGIME_COLORS[marketRegime] || '#94A3B8';
        const regimeCn = marketRegime === 'BULLISH' ? '上涨' : marketRegime === 'BEARISH' ? '下跌' : '震荡';
        
        setRegimeHistory(prev => {
          if (prev.length === 0) return prev;
          const lastRegime = prev[prev.length - 1];
          
          if (lastRegime.time === newKline.time) {
            // 更新最后一条
            const updated = [...prev];
            updated[updated.length - 1] = {
              time: newKline.time,
              regime: marketRegime,
              regime_cn: regimeCn,
              color: regimeColor,
              confidence: 0.7,
            };
            return updated;
          } else if (newKline.time > lastRegime.time) {
            // 新增一条
            return [...prev, {
              time: newKline.time,
              regime: marketRegime,
              regime_cn: regimeCn,
              color: regimeColor,
              confidence: 0.7,
            }];
          }
          return prev;
        });
      }
    };
    
    socket.on('update', handleUpdate);
    
    return () => {
      socket.off('update', handleUpdate);
      // 不断开连接，保持单例
    };
  }, [symbol, timeframe, klines]);

  // 初始化三个图表 - 只在首次加载数据后执行一次
  useEffect(() => {
    if (isLoading || !klineContainerRef.current || !cvdContainerRef.current || !regimeContainerRef.current) return;
    if (klineChartRef.current && cvdChartRef.current && regimeChartRef.current) return; // 已经初始化
    if (klinesRef.current.length === 0) return; // 没有数据时不初始化
    
    // 同步初始化三个图表
    const initTimer = setTimeout(() => {
      if (!klineContainerRef.current || !cvdContainerRef.current || !regimeContainerRef.current) return;
      
      const tzOffset = getTimezoneOffsetSeconds();
      const currentKlines = klinesRef.current;
      const currentCvd = cvdRef.current;
      const currentRegimeHistory = regimeHistoryRef.current;
      
      // === 初始化 K线图 ===
      const klineWidth = klineContainerRef.current.clientWidth || 400;
      const klineHeight = klineContainerRef.current.clientHeight || 200;

      const klineChart = createChart(klineContainerRef.current, {
        ...chartOptions,
        width: klineWidth,
        height: klineHeight,
      });

      const candleSeries = klineChart.addCandlestickSeries({
        upColor: '#22C55E',
        downColor: '#EF4444',
        borderUpColor: '#22C55E',
        borderDownColor: '#EF4444',
        wickUpColor: '#22C55E',
        wickDownColor: '#EF4444',
      });
      
      const volumeSeries = klineChart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
      });
      
      klineChart.priceScale('volume').applyOptions({
        scaleMargins: { top: 0.85, bottom: 0 },
      });

      klineChartRef.current = klineChart;
      klineSeriesRef.current = candleSeries;
      volumeSeriesRef.current = volumeSeries;
      
      // === 初始化 CVD 图 ===
      const cvdWidth = cvdContainerRef.current.clientWidth || 400;
      const cvdHeight = cvdContainerRef.current.clientHeight || 100;

      const cvdChart = createChart(cvdContainerRef.current, {
        ...chartOptions,
        width: cvdWidth,
        height: cvdHeight,
      });

      const cvdSeries = cvdChart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: 'cvd',
      });

      cvdChart.priceScale('cvd').applyOptions({
        scaleMargins: { top: 0.1, bottom: 0.1 },
      });

      cvdChartRef.current = cvdChart;
      cvdSeriesRef.current = cvdSeries;
      
      // === 初始化行情图 ===
      const regimeWidth = regimeContainerRef.current.clientWidth || 400;
      const regimeHeight = regimeContainerRef.current.clientHeight || 40;

      const regimeChart = createChart(regimeContainerRef.current, {
        ...chartOptions,
        width: regimeWidth,
        height: regimeHeight,
        rightPriceScale: {
          visible: false, // 隐藏右侧价格轴
        },
        leftPriceScale: {
          visible: false,
        },
      });

      const regimeSeries = regimeChart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: 'regime',
        base: 0,
      });

      regimeChart.priceScale('regime').applyOptions({
        scaleMargins: { top: 0.05, bottom: 0.05 },
      });

      regimeChartRef.current = regimeChart;
      regimeSeriesRef.current = regimeSeries;
      
      // === 设置行情数据 ===
      // 使用与 K 线时间点对齐的行情数据
      if (currentKlines.length > 0) {
        // 先对 K 线去重排序
        const klineMapForRegime = new Map<number, typeof currentKlines[0]>();
        for (const k of currentKlines) {
          klineMapForRegime.set(k.time, k);
        }
        const uniqueKlinesForRegime = Array.from(klineMapForRegime.values()).sort((a, b) => a.time - b.time);
        
        // 创建行情时间戳到类型的映射
        const regimeTimeMap = new Map<number, string>();
        for (const r of currentRegimeHistory) {
          regimeTimeMap.set(r.time, r.regime);
        }
        
        // 为每个 K 线时间点生成对应的行情数据
        const defaultColor = '#94A3B8'; // 默认灰色 (SIDEWAYS)
        let lastRegime = currentRegimeHistory[0]?.regime || 'SIDEWAYS';
        const regimeData = uniqueKlinesForRegime.map((k) => {
          const regime = regimeTimeMap.get(k.time) || lastRegime;
          lastRegime = regime;
          // 使用 REGIME_COLORS 映射获取颜色
          const color = REGIME_COLORS[regime] || defaultColor;
          return {
            time: k.time + tzOffset,
            value: 1,
            color: color,
          };
        });
        // @ts-expect-error lightweight-charts type issue
        regimeSeries.setData(regimeData);
      }
      
      // === 设置 K 线和 CVD 数据 ===
      if (currentKlines.length > 0) {
        // 去重并排序 K 线数据 (lightweight-charts 要求时间戳唯一且升序)
        const klineMap = new Map<number, typeof currentKlines[0]>();
        for (const k of currentKlines) {
          klineMap.set(k.time, k);
        }
        const uniqueKlines = Array.from(klineMap.values()).sort((a, b) => a.time - b.time);
        
        const candleData = uniqueKlines.map((k) => ({
          time: k.time + tzOffset,
          open: k.open,
          high: k.high,
          low: k.low,
          close: k.close,
        }));
        // @ts-expect-error lightweight-charts type issue
        candleSeries.setData(candleData);
        
        const volumeData = uniqueKlines.map((k) => ({
          time: k.time + tzOffset,
          value: k.volume,
          color: k.close >= k.open ? 'rgba(34, 197, 94, 0.5)' : 'rgba(239, 68, 68, 0.5)',
        }));
        // @ts-expect-error lightweight-charts type issue
        volumeSeries.setData(volumeData);
      }
      
      if (currentCvd.length > 0) {
        // 去重并排序 CVD 数据 (lightweight-charts 要求时间戳唯一且升序)
        const cvdMap = new Map<number, typeof currentCvd[0]>();
        for (const c of currentCvd) {
          cvdMap.set(c.time, c); // 后面的覆盖前面的
        }
        const uniqueCvd = Array.from(cvdMap.values()).sort((a, b) => a.time - b.time);
        
        const cvdData = uniqueCvd.map((c) => ({
          time: c.time + tzOffset,
          value: c.value,
          color: c.value >= 0 ? '#22C55E' : '#EF4444',
        }));
        // @ts-expect-error lightweight-charts type issue
        cvdSeries.setData(cvdData);
      }
      
      // === 设置三图时间轴同步 ===
      const klineTimeScale = klineChart.timeScale();
      const cvdTimeScale = cvdChart.timeScale();
      const regimeTimeScale = regimeChart.timeScale();
      
      let isSyncing = false;
      
      // 同步函数 - 使用逻辑范围同步
      // 因为我们已经确保了三个图表的数据点数量和时间戳完全一致
      const syncAllCharts = (sourceTimeScale: any) => {
        if (isSyncing) return;
        isSyncing = true;
        
        const logicalRange = sourceTimeScale.getVisibleLogicalRange();
        if (logicalRange) {
          if (sourceTimeScale !== klineTimeScale) {
            klineTimeScale.setVisibleLogicalRange(logicalRange);
          }
          if (sourceTimeScale !== cvdTimeScale) {
            cvdTimeScale.setVisibleLogicalRange(logicalRange);
          }
          if (sourceTimeScale !== regimeTimeScale) {
            regimeTimeScale.setVisibleLogicalRange(logicalRange);
          }
          
          // 检查是否需要加载更多历史数据（基于 barsInLogicalRange，更稳健）
          const info = candleSeries.barsInLogicalRange(logicalRange);
          if (info && typeof info.barsBefore === 'number') {
            // 当左侧剩余可见bar很少时触发（< 20）
            if (info.barsBefore < 20 && hasMoreHistoryRef.current && !isLoadingMoreRef.current) {
              loadMoreHistoryRef.current?.();
            }
          }
        }
        
        isSyncing = false;
      };
      
      // K线图变化时同步到其他图 (使用 subscribeVisibleLogicalRangeChange 因为这是 lightweight-charts 支持的 API)
      klineTimeScale.subscribeVisibleLogicalRangeChange(() => syncAllCharts(klineTimeScale));
      // CVD图变化时同步到其他图
      cvdTimeScale.subscribeVisibleLogicalRangeChange(() => syncAllCharts(cvdTimeScale));
      // 行情图变化时同步到其他图
      regimeTimeScale.subscribeVisibleLogicalRangeChange(() => syncAllCharts(regimeTimeScale));
      
      // 设置初始显示范围（显示最后 100 根）
      const barsToShow = 100;
      const totalBars = currentKlines.length;
      if (totalBars > barsToShow) {
        const visibleRange = {
          from: totalBars - barsToShow,
          to: totalBars,
        };
        klineTimeScale.setVisibleLogicalRange(visibleRange);
        cvdTimeScale.setVisibleLogicalRange(visibleRange);
        regimeTimeScale.setVisibleLogicalRange(visibleRange);
      } else {
        klineTimeScale.scrollToRealTime();
        cvdTimeScale.scrollToRealTime();
        regimeTimeScale.scrollToRealTime();
      }
      
      isFirstLoadRef.current = false;
    }, 20);

    return () => clearTimeout(initTimer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading]);

  // 监听 resize
  useEffect(() => {
    const handleResize = () => {
      if (klineContainerRef.current && klineChartRef.current) {
        klineChartRef.current.applyOptions({
          width: klineContainerRef.current.clientWidth,
          height: klineContainerRef.current.clientHeight,
        });
      }
      if (cvdContainerRef.current && cvdChartRef.current) {
        cvdChartRef.current.applyOptions({
          width: cvdContainerRef.current.clientWidth,
          height: cvdContainerRef.current.clientHeight,
        });
      }
      if (regimeContainerRef.current && regimeChartRef.current) {
        regimeChartRef.current.applyOptions({
          width: regimeContainerRef.current.clientWidth,
          height: regimeContainerRef.current.clientHeight,
        });
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // 组件卸载时清理图表
  useEffect(() => {
    return () => {
      if (klineChartRef.current) {
        klineChartRef.current.remove();
        klineChartRef.current = null;
      }
      if (cvdChartRef.current) {
        cvdChartRef.current.remove();
        cvdChartRef.current = null;
      }
      if (regimeChartRef.current) {
        regimeChartRef.current.remove();
        regimeChartRef.current = null;
      }
    };
  }, []);

  // 同步更新 K线、CVD 和行情数据 - 确保三个图表使用完全相同的时间点
  useEffect(() => {
    if (!klineSeriesRef.current || !cvdSeriesRef.current || !regimeSeriesRef.current) return;
    if (klines.length === 0) return;

    const tzOffset = getTimezoneOffsetSeconds();

    // 1. 先对 K 线数据进行排序和去重，得到标准时间点
    const sortedKlines = [...klines].sort((a, b) => a.time - b.time);
    const uniqueKlines = sortedKlines.filter((k, i, arr) => i === 0 || k.time !== arr[i - 1].time);

    // 2. K 线数据
    const candleData = uniqueKlines.map((k) => ({
      time: k.time + tzOffset,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
    }));
    // @ts-expect-error lightweight-charts type issue
    klineSeriesRef.current.setData(candleData);
    
    // 3. 成交量数据 - 与 K 线完全一致
    if (volumeSeriesRef.current) {
      const volumeData = uniqueKlines.map((k) => ({
        time: k.time + tzOffset,
        value: k.volume,
        color: k.close >= k.open ? 'rgba(34, 197, 94, 0.5)' : 'rgba(239, 68, 68, 0.5)',
      }));
      // @ts-expect-error lightweight-charts type issue
      volumeSeriesRef.current.setData(volumeData);
    }
    
    // 4. CVD 数据 - 创建时间戳到值的映射
    const cvdMap = new Map<number, number>();
    for (const c of cvd) {
      cvdMap.set(c.time, c.value);
    }
    let lastCvdValue = 0;
    const cvdData = uniqueKlines.map((k) => {
      const value = cvdMap.get(k.time) ?? lastCvdValue;
      lastCvdValue = value;
      return {
        time: k.time + tzOffset,
        value: value,
        color: value >= 0 ? '#22C55E' : '#EF4444',
      };
    });
    // @ts-expect-error lightweight-charts type issue
    cvdSeriesRef.current.setData(cvdData);
    
    // 5. 行情数据 - 创建时间戳到颜色的映射
    const regimeMap = new Map<number, string>();
    for (const r of regimeHistory) {
      regimeMap.set(r.time, r.color);
    }
    
    const defaultColor = '#64748B';
    let lastColor = regimeHistory[0]?.color || defaultColor;
    const regimeData = uniqueKlines.map((k, index) => {
      // 最后一条（最新数据）使用 HMM realtime 的颜色，确保与工具栏一致
      const isLast = index === uniqueKlines.length - 1;
      const color = isLast && currentRegime?.color 
        ? currentRegime.color 
        : (regimeMap.get(k.time) || lastColor);
      lastColor = color;
      return {
        time: k.time + tzOffset,
        value: 1,
        color: color,
      };
    });
    // @ts-expect-error lightweight-charts type issue
    regimeSeriesRef.current.setData(regimeData);
  }, [klines, cvd, regimeHistory, currentRegime]);

  // 计算价格变化
  const lastCandle = klines[klines.length - 1];
  const prevCandle = klines[klines.length - 2];
  const currentPrice = lastCandle?.close ?? 0;
  const priceChange = lastCandle && prevCandle
    ? ((lastCandle.close - prevCandle.close) / prevCandle.close) * 100
    : 0;
  const isPositive = priceChange >= 0;

  // CVD 累计
  const cvdCumulative = cvd.reduce((sum, c) => sum + c.value, 0);

  // 显示名称
  const displayName = symbol.replace('USDT', '/USDT');

  return (
    <div className="h-full flex flex-col bg-card border border-border rounded-lg overflow-hidden relative">
      {/* 工具栏 - 第一行: 币种信息 + 价格 */}
      <div className="h-10 flex-shrink-0 flex items-center justify-between px-3 border-b border-border">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-foreground text-sm">{displayName}</span>
          <span className="text-xs text-muted-foreground">永续</span>
        </div>
        <div className="flex items-center gap-2">
          <span className={cn(
            'font-mono text-base font-semibold tabular-nums',
            isPositive ? 'text-bull' : 'text-bear'
          )}>
            {formatPrice(currentPrice)}
          </span>
          <div className={cn(
            'flex items-center gap-0.5 px-1.5 py-0.5 rounded text-xs font-medium',
            isPositive ? 'bg-bull-muted text-bull' : 'bg-bear-muted text-bear'
          )}>
            {isPositive ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
            <span className="tabular-nums">{isPositive ? '+' : ''}{priceChange.toFixed(2)}%</span>
          </div>
          {isConnected ? (
            <Wifi className="h-3.5 w-3.5 text-bull" />
          ) : (
            <WifiOff className="h-3.5 w-3.5 text-bear" />
          )}
        </div>
      </div>
      
      {/* 工具栏 - 第二行: 周期选择 + 行情状态 */}
      <div className="h-9 flex-shrink-0 flex items-center justify-between px-3 border-b border-border bg-muted/20">
        {/* 左侧: 周期选择器 */}
        <div className="flex items-center gap-0.5">
          {timeframeOptions.map((opt) => (
            <button
              key={opt.value}
              onClick={() => {
                if (opt.value !== timeframe) {
                  isFirstLoadRef.current = true; // 切换周期时重置
                  setTimeframe(opt.value);
                }
              }}
              className={cn(
                'px-2 py-1 text-xs font-medium rounded transition-all',
                timeframe === opt.value
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-card/50'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* 右侧: 当前行情状态 (来自 HMM 实时 API) */}
        {currentRegime && (
          <div 
            className="flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-medium"
            style={{ 
              backgroundColor: `${currentRegime.color}20`,
              color: currentRegime.color,
              border: `1px solid ${currentRegime.color}40`
            }}
          >
            <Activity className="h-3 w-3" />
            <span>{currentRegime.regime_cn}</span>
          </div>
        )}
      </div>

      {/* K线图 - 65% */}
      <div className="flex-[65] min-h-0">
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center">
            <div className="animate-spin w-6 h-6 border-2 border-accent border-t-transparent rounded-full" />
          </div>
        ) : (
          <div ref={klineContainerRef} className="w-full h-full" />
        )}
      </div>

      {/* CVD 分隔栏 */}
      <div className="h-6 flex-shrink-0 flex items-center justify-between px-3 border-t border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">CVD</span>
          <span className="text-xs text-muted-foreground">累计: {formatCompactNumber(cvdCumulative)}</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-bull" />
            <span className="text-xs text-muted-foreground">买</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-bear" />
            <span className="text-xs text-muted-foreground">卖</span>
          </div>
        </div>
      </div>

      {/* CVD 图 - 20% */}
      <div className="flex-[20] min-h-0">
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center">
            <div className="animate-spin w-6 h-6 border-2 border-accent border-t-transparent rounded-full" />
          </div>
        ) : (
          <div ref={cvdContainerRef} className="w-full h-full" />
        )}
      </div>

      {/* 行情分隔栏 + 图例 */}
      <div className="h-6 flex-shrink-0 flex items-center justify-between px-3 border-t border-border bg-muted/30">
        <span className="text-xs font-medium text-muted-foreground">行情</span>
        <div className="flex items-center gap-1.5">
          {REGIME_TYPES.map((r) => (
            <div key={r.name} className="flex items-center gap-0.5">
              <span 
                className="w-2 h-2 rounded-sm" 
                style={{ backgroundColor: r.color }}
              />
              <span className="text-[10px] text-muted-foreground">{r.cn}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 行情图 - 15% */}
      <div className="flex-[15] min-h-0 relative">
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center">
            <div className="animate-spin w-4 h-4 border-2 border-accent border-t-transparent rounded-full" />
          </div>
        ) : (
          <>
            <div className="w-full h-full" style={{ paddingRight: `${PRICE_SCALE_WIDTH}px` }}>
              <div ref={regimeContainerRef} className="w-full h-full" />
            </div>
            {/* 右侧行情名称显示 - 使用 HMM 实时数据 */}
            <div 
              className="absolute top-0 right-0 h-full flex items-center justify-center border-l border-border"
              style={{ width: `${PRICE_SCALE_WIDTH}px` }}
            >
              {currentRegime && (
                <span 
                  className="text-[10px] font-medium"
                  style={{ color: currentRegime.color }}
                >
                  {currentRegime.regime_cn}
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export const SymbolChartPanel = memo(SymbolChartPanelInner);
