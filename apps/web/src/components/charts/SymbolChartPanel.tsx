'use client';

import { useEffect, useRef, useState, memo, useCallback } from 'react';
import { createChart, type IChartApi, type ISeriesApi, ColorType } from 'lightweight-charts';
import { TrendingUp, TrendingDown, Wifi, WifiOff } from 'lucide-react';
import { formatPrice, formatCompactNumber, cn } from '@/lib/utils';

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
  },
};

// 时间周期映射
const timeframeToBinanceInterval: Record<string, string> = {
  '1m': '1m',
  '5m': '5m',
  '10m': '15m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '4h': '4h',
  '1d': '1d',
};

// 初始加载条数 (先加载最新的，拖动时再加载更多)
const INITIAL_LOAD_LIMIT = 500;  // 初始加载 500 条
const LOAD_MORE_LIMIT = 1000;    // 每次加载更多 1000 条
const MAX_CHART_BARS = 10000;    // 图表最大显示 10000 条 (避免性能问题)

// 从 Binance 获取 K 线数据
async function fetchKlinesFromBinance(symbol: string, interval: string, limit = INITIAL_LOAD_LIMIT): Promise<Candle[]> {
  try {
    // Binance API 单次最多 1500 条，需要从后端获取
    const actualLimit = Math.min(limit, 1500);
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${actualLimit}`;
    const res = await fetch(url);
    const data = await res.json();
    
    if (!Array.isArray(data)) return [];
    
    return data.map((k: any[]) => ({
      time: Math.floor(k[0] / 1000),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));
  } catch {
    return [];
  }
}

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

// 从 Binance 获取实时成交数据计算 CVD
function calculateCVDFromKlines(klines: Candle[]): CVDBar[] {
  // 简化版 CVD：使用价格变化方向 * 成交量
  const cvdBars: CVDBar[] = [];
  let cumulative = 0;
  
  for (let i = 1; i < klines.length; i++) {
    const k = klines[i];
    const prevK = klines[i - 1];
    // 价格上涨则为买入量，下跌则为卖出量
    const delta = k.close > prevK.close ? k.volume : -k.volume;
    cumulative += delta;
    cvdBars.push({
      time: k.time,
      value: delta,
    });
  }
  
  return cvdBars;
}

function SymbolChartPanelInner({ symbol }: SymbolChartPanelProps) {
  const klineContainerRef = useRef<HTMLDivElement>(null);
  const cvdContainerRef = useRef<HTMLDivElement>(null);
  const klineChartRef = useRef<IChartApi | null>(null);
  const cvdChartRef = useRef<IChartApi | null>(null);
  const klineSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const cvdSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  
  const [timeframe, setTimeframe] = useState('5m');
  const [klines, setKlines] = useState<Candle[]>([]);
  const [cvd, setCvd] = useState<CVDBar[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isConnected, setIsConnected] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const isFirstLoadRef = useRef(true); // 标记是否首次加载
  const earliestTimeRef = useRef<number | null>(null); // 记录已加载的最早时间

  // 初始加载数据 (只加载最新的)
  const loadData = useCallback(async (isInitial = false) => {
    if (isInitial) {
      setIsLoading(true);
      isFirstLoadRef.current = true;
      setHasMoreHistory(true);
      earliestTimeRef.current = null;
    }
    
    console.log(`📊 [${symbol}] Loading ${timeframe} data (initial: ${INITIAL_LOAD_LIMIT})...`);
    
    // 初始只加载最新的 500 条
    const { klines: data } = await fetchKlinesFromBackend(symbol, timeframe, INITIAL_LOAD_LIMIT);
    if (data.length > 0) {
      console.log(`✅ [${symbol}] Loaded ${data.length} candles from backend`);
      setKlines(data);
      // 始终从 K线数据计算 CVD，确保数量一致 (最佳实践)
      setCvd(calculateCVDFromKlines(data));
      setIsConnected(true);
      // 记录最早时间
      earliestTimeRef.current = data[0]?.time || null;
    } else {
      // 后端无数据时回退到 Binance
      console.log(`⚠️ [${symbol}] Backend empty, falling back to Binance...`);
      const interval = timeframeToBinanceInterval[timeframe] || '5m';
      const binanceData = await fetchKlinesFromBinance(symbol, interval, 1500);
      
      if (binanceData.length > 0) {
        console.log(`✅ [${symbol}] Loaded ${binanceData.length} candles from Binance`);
        setKlines(binanceData);
        setCvd(calculateCVDFromKlines(binanceData));
        setIsConnected(true);
        earliestTimeRef.current = binanceData[0]?.time || null;
      } else {
        console.log(`❌ [${symbol}] No data available`);
      }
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
      // 请求最早时间之前的数据
      const url = `${apiUrl}/api/history?symbol=${symbol}&timeframe=${timeframe}&limit=${LOAD_MORE_LIMIT}&endTime=${earliestTimeRef.current}`;
      const res = await fetch(url);
      const data = await res.json();
      
      if (data.klines && data.klines.length > 0) {
        console.log(`✅ [${symbol}] Loaded ${data.klines.length} more candles`);
        // 合并数据并按时间升序排序
        setKlines(prev => {
          const merged = [...data.klines, ...prev];
          // 按时间升序排序 + 去重
          const sorted = merged.sort((a, b) => a.time - b.time);
          const unique = sorted.filter((k, i, arr) => i === 0 || k.time !== arr[i - 1].time);
          // 限制最大数量
          const result = unique.slice(-MAX_CHART_BARS);
          // 同步更新 CVD (从合并后的 K线计算，确保数量一致)
          setCvd(calculateCVDFromKlines(result));
          return result;
        });
        earliestTimeRef.current = data.klines[0]?.time || earliestTimeRef.current;
        
        if (data.klines.length < LOAD_MORE_LIMIT) {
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
    
    // 重置状态
    setKlines([]);
    setCvd([]);
    isFirstLoadRef.current = true;
    earliestTimeRef.current = null;
    setHasMoreHistory(true);
    
    // 加载新数据
    loadData(true);
  }, [symbol, timeframe]); // 依赖 symbol 和 timeframe
  
  // 定时刷新 (不重置视图)
  useEffect(() => {
    const interval = setInterval(() => loadData(false), 10000); // 每10秒刷新
    return () => clearInterval(interval);
  }, [loadData]);

  // 初始化两个图表 - 同时初始化确保同步
  useEffect(() => {
    if (isLoading || !klineContainerRef.current || !cvdContainerRef.current) return;
    if (klineChartRef.current && cvdChartRef.current) return; // 已经初始化
    
    // 同步初始化两个图表
    const initTimer = setTimeout(() => {
      if (!klineContainerRef.current || !cvdContainerRef.current) return;
      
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
      
      // === 同时设置数据并同步显示范围 ===
      const tzOffset = getTimezoneOffsetSeconds();
      
      if (klines.length > 0) {
        // K线数据 - 偏移到本地时区
        const candleData = klines.map((k) => ({
          time: k.time + tzOffset,
          open: k.open,
          high: k.high,
          low: k.low,
          close: k.close,
        }));
        // @ts-expect-error lightweight-charts type issue
        candleSeries.setData(candleData);
        
        // 成交量数据
        const volumeData = klines.map((k) => ({
          time: k.time + tzOffset,
          value: k.volume,
          color: k.close >= k.open ? 'rgba(34, 197, 94, 0.5)' : 'rgba(239, 68, 68, 0.5)',
        }));
        // @ts-expect-error lightweight-charts type issue
        volumeSeries.setData(volumeData);
      }
      
      if (cvd.length > 0) {
        const cvdData = cvd.map((c) => ({
          time: c.time + tzOffset,
          value: c.value,
          color: c.value >= 0 ? '#22C55E' : '#EF4444',
        }));
        // @ts-expect-error lightweight-charts type issue
        cvdSeries.setData(cvdData);
      }
      
      // 同步设置显示范围 (显示最后 100 根)
      const barsToShow = 100;
      const totalBars = klines.length;
      const visibleRange = {
        from: totalBars - barsToShow,
        to: totalBars,
      };
      klineChart.timeScale().setVisibleLogicalRange(visibleRange);
      cvdChart.timeScale().setVisibleLogicalRange(visibleRange);
      
      isFirstLoadRef.current = false;
    }, 50);

    return () => clearTimeout(initTimer);
  }, [isLoading, klines, cvd]);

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
    };
  }, []);

  // 同步 K 线图和 CVD 图的时间轴 + 拖动到左边缘时加载更多
  useEffect(() => {
    if (!klineChartRef.current || !cvdChartRef.current) return;
    
    const klineTimeScale = klineChartRef.current.timeScale();
    const cvdTimeScale = cvdChartRef.current.timeScale();
    
    let isSyncing = false;
    
    // K线图变化时同步到 CVD + 检测是否需要加载更多
    const syncFromKline = () => {
      if (isSyncing) return;
      isSyncing = true;
      const range = klineTimeScale.getVisibleLogicalRange();
      if (range) {
        cvdTimeScale.setVisibleLogicalRange(range);
        // 如果拖动到左边缘 (显示第 0 根之前)，加载更多历史
        if (range.from < 10 && hasMoreHistory && !isLoadingMore) {
          loadMoreHistory();
        }
      }
      isSyncing = false;
    };
    
    // CVD图变化时同步到 K线
    const syncFromCvd = () => {
      if (isSyncing) return;
      isSyncing = true;
      const range = cvdTimeScale.getVisibleLogicalRange();
      if (range) {
        klineTimeScale.setVisibleLogicalRange(range);
      }
      isSyncing = false;
    };
    
    klineTimeScale.subscribeVisibleLogicalRangeChange(syncFromKline);
    cvdTimeScale.subscribeVisibleLogicalRangeChange(syncFromCvd);
    
    return () => {
      klineTimeScale.unsubscribeVisibleLogicalRangeChange(syncFromKline);
      cvdTimeScale.unsubscribeVisibleLogicalRangeChange(syncFromCvd);
    };
  }, [klines, cvd, hasMoreHistory, isLoadingMore, loadMoreHistory]); // 当数据加载后重新绑定

  // 同步更新 K线和 CVD 数据
  useEffect(() => {
    if (!klineSeriesRef.current || !cvdSeriesRef.current) return;
    if (klines.length === 0) return;

    const tzOffset = getTimezoneOffsetSeconds();

    // K 线数据 - 偏移到本地时区，按时间排序并去重
    const candleData = klines
      .map((k) => ({
        time: k.time + tzOffset,
        open: k.open,
        high: k.high,
        low: k.low,
        close: k.close,
      }))
      .sort((a, b) => (a.time as number) - (b.time as number))
      .filter((item, index, arr) => index === 0 || item.time !== arr[index - 1].time);
    // @ts-expect-error lightweight-charts type issue
    klineSeriesRef.current.setData(candleData);
    
    // 成交量数据 - 排序并去重
    if (volumeSeriesRef.current) {
      const volumeData = klines
        .map((k) => ({
          time: k.time + tzOffset,
          value: k.volume,
          color: k.close >= k.open ? 'rgba(34, 197, 94, 0.5)' : 'rgba(239, 68, 68, 0.5)',
        }))
        .sort((a, b) => (a.time as number) - (b.time as number))
        .filter((item, index, arr) => index === 0 || item.time !== arr[index - 1].time);
      // @ts-expect-error lightweight-charts type issue
      volumeSeriesRef.current.setData(volumeData);
    }
    
    // CVD 数据 - 排序并去重
    if (cvd.length > 0) {
      const cvdData = cvd
        .map((c) => ({
          time: c.time + tzOffset,
          value: c.value,
          color: c.value >= 0 ? '#22C55E' : '#EF4444',
        }))
        .sort((a, b) => (a.time as number) - (b.time as number))
        .filter((item, index, arr) => index === 0 || item.time !== arr[index - 1].time);
      // @ts-expect-error lightweight-charts type issue
      cvdSeriesRef.current.setData(cvdData);
    }
  }, [klines, cvd]);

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
      
      {/* 工具栏 - 第二行: 周期选择 */}
      <div className="h-9 flex-shrink-0 flex items-center px-3 border-b border-border bg-muted/20">
        {/* 周期选择器 */}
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
      </div>

      {/* K线图 - 70% */}
      <div className="flex-[7] min-h-0">
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center">
            <div className="animate-spin w-6 h-6 border-2 border-accent border-t-transparent rounded-full" />
          </div>
        ) : (
          <div ref={klineContainerRef} className="w-full h-full" />
        )}
      </div>

      {/* CVD 分隔栏 */}
      <div className="h-7 flex-shrink-0 flex items-center justify-between px-4 border-t border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">CVD</span>
          <span className="text-xs text-muted-foreground">|</span>
          <span className="text-xs text-muted-foreground">
            累计: {formatCompactNumber(cvdCumulative)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-bull" />
            <span className="text-xs text-muted-foreground">买入</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-bear" />
            <span className="text-xs text-muted-foreground">卖出</span>
          </div>
        </div>
      </div>

      {/* CVD 图 - 30% */}
      <div className="flex-[3] min-h-0">
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center">
            <div className="animate-spin w-6 h-6 border-2 border-accent border-t-transparent rounded-full" />
          </div>
        ) : (
          <div ref={cvdContainerRef} className="w-full h-full" />
        )}
      </div>
    </div>
  );
}

export const SymbolChartPanel = memo(SymbolChartPanelInner);
