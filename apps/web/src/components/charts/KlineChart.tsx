'use client';

import { useEffect, useRef, memo } from 'react';
import { createChart, type IChartApi, type ISeriesApi, ColorType } from 'lightweight-charts';
import { useMarketStore } from '@/stores/marketStore';

// 获取用户本地时区偏移 (秒)
const getTimezoneOffsetSeconds = () => {
  return -new Date().getTimezoneOffset() * 60; // 中国是 +28800 (UTC+8 = 8*3600)
};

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

// K线配置
const candlestickOptions = {
  upColor: '#22C55E',
  downColor: '#EF4444',
  borderUpColor: '#22C55E',
  borderDownColor: '#EF4444',
  wickUpColor: '#22C55E',
  wickDownColor: '#EF4444',
};

function KlineChartInner() {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);

  const klines = useMarketStore((s) => s.klines);

  // 初始化图表
  useEffect(() => {
    if (!chartContainerRef.current) return;

    const chart = createChart(chartContainerRef.current, {
      ...chartOptions,
      width: chartContainerRef.current.clientWidth,
      height: chartContainerRef.current.clientHeight,
    });

    const candlestickSeries = chart.addCandlestickSeries(candlestickOptions);
    
    chartRef.current = chart;
    seriesRef.current = candlestickSeries;

    // 响应式调整
    const handleResize = () => {
      if (chartContainerRef.current) {
        chart.applyOptions({
          width: chartContainerRef.current.clientWidth,
          height: chartContainerRef.current.clientHeight,
        });
      }
    };

    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
    };
  }, []);

  // 更新数据
  useEffect(() => {
    if (!seriesRef.current || klines.length === 0) return;

    // 去重 + 排序 (按时间升序)
    const uniqueMap = new Map<number, typeof klines[0]>();
    for (const k of klines) {
      uniqueMap.set(k.time, k);
    }
    const sortedKlines = Array.from(uniqueMap.values()).sort((a, b) => a.time - b.time);

    // 将 UTC 时间戳偏移到本地时区
    const tzOffset = getTimezoneOffsetSeconds();
    const data = sortedKlines.map((k) => ({
      time: k.time + tzOffset,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
    }));

    // @ts-expect-error lightweight-charts type issue with UTCTimestamp
    seriesRef.current.setData(data);
    chartRef.current?.timeScale().fitContent();
  }, [klines]);

  return (
    <div ref={chartContainerRef} className="w-full h-full" />
  );
}

export const KlineChart = memo(KlineChartInner);
