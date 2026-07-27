'use client';

import { useEffect, useRef, memo } from 'react';
import { createChart, type IChartApi, type ISeriesApi, ColorType } from 'lightweight-charts';
import { useMarketStore } from '@/stores/marketStore';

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
  timeScale: {
    borderColor: '#27272A',
    timeVisible: true,
    secondsVisible: false,
  },
  rightPriceScale: {
    borderColor: '#27272A',
  },
};

function CVDChartInner() {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);

  const cvd = useMarketStore((s) => s.cvd);
  const currentCvd = useMarketStore((s) => s.currentCvd);
  const klines = useMarketStore((s) => s.klines);

  // 初始化图表
  useEffect(() => {
    if (!chartContainerRef.current) return;

    const chart = createChart(chartContainerRef.current, {
      ...chartOptions,
      width: chartContainerRef.current.clientWidth,
      height: chartContainerRef.current.clientHeight,
    });

    const histogramSeries = chart.addHistogramSeries({
      priceFormat: {
        type: 'volume',
      },
      priceScaleId: 'cvd',
    });

    chart.priceScale('cvd').applyOptions({
      scaleMargins: {
        top: 0.1,
        bottom: 0.1,
      },
    });

    chartRef.current = chart;
    seriesRef.current = histogramSeries;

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
    if (!seriesRef.current) return;

    // 只使用真实 CVD 数据
    if (cvd.length > 0) {
      // 去重 + 排序 (按时间升序)
      const uniqueMap = new Map<number, typeof cvd[0]>();
      for (const c of cvd) {
        uniqueMap.set(c.time, c);
      }
      const sortedCvd = Array.from(uniqueMap.values()).sort((a, b) => a.time - b.time);

      const data = sortedCvd.map((c) => ({
        time: c.time,
        value: c.value,
        color: c.value >= 0 ? '#22C55E' : '#EF4444',
      }));

      // @ts-expect-error lightweight-charts type issue
      seriesRef.current.setData(data);
      chartRef.current?.timeScale().fitContent();
    } else {
      // 没有数据时清空图表
      seriesRef.current.setData([]);
    }
  }, [cvd]);

  return (
    <div ref={chartContainerRef} className="w-full h-full" />
  );
}

export const CVDChart = memo(CVDChartInner);
