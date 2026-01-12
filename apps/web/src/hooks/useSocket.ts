'use client';

import { useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { useMarketStore } from '@/stores/marketStore';
import type { InitData, TickData, Signal, Candle } from '@/types';

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:3005';
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// 从 Binance 获取 K 线数据
async function fetchKlinesFromBinance(symbol: string, interval: string, limit = 500): Promise<Candle[]> {
  try {
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    const res = await fetch(url);
    const data = await res.json();
    
    return data.map((k: any[]) => ({
      time: Math.floor(k[0] / 1000),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));
  } catch (error) {
    console.error('Failed to fetch klines from Binance:', error);
    return [];
  }
}

// 时间周期转换为 Binance 格式
const timeframeToBinanceInterval: Record<string, string> = {
  '1m': '1m',
  '5m': '5m',
  '10m': '15m', // Binance 没有 10m，用 15m 替代
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '4h': '4h',
  '1d': '1d',
};

// 全局单例 Socket 实例，避免 React Strict Mode 双重挂载问题
let globalSocket: Socket | null = null;
let socketInitialized = false;

export function useSocket() {
  const socketRef = useRef<Socket | null>(null);
  const {
    setConnected,
    initialize,
    updateKline,
    updateCvd,
    updateIndicators,
    addSignal,
    setCurrentSignal,
    setKlinesForTimeframe,
    setCvdForTimeframe,
    updateSymbolPrice,
    timeframe,
    symbol,
  } = useMarketStore();

  useEffect(() => {
    // 如果已经初始化过，直接复用
    if (socketInitialized && globalSocket) {
      socketRef.current = globalSocket;
      if (globalSocket.connected) {
        setConnected(true);
      }
      // 不在 cleanup 中断开，保持连接
      return;
    }

    // 标记已初始化
    socketInitialized = true;

    // 创建新的 Socket 连接
    const socket = io(WS_URL, {
      transports: ['websocket', 'polling'],
      upgrade: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 20000,
      forceNew: false,
    });

    globalSocket = socket;
    socketRef.current = socket;

    // 连接事件
    socket.on('connect', () => {
      console.log('🟢 Socket connected');
      setConnected(true);
    });

    socket.on('disconnect', () => {
      console.log('🔴 Socket disconnected');
      setConnected(false);
    });

    socket.on('connect_error', (error) => {
      console.log('🔴 Socket connect error:', error.message);
    });

    // 初始化数据 (支持多币种格式)
    socket.on('init', (data: any) => {
      console.log('📊 Received init data', data);
      
      // 获取当前选择的币种和时间周期
      const currentSymbol = useMarketStore.getState().symbol || 'BTCUSDT';
      const currentTf = useMarketStore.getState().timeframe || '5m';
      
      // 新格式: data.allSymbolsData[symbol][tf]
      if (data.allSymbolsData) {
        // 缓存所有币种的所有时间周期数据
        Object.keys(data.allSymbolsData).forEach((sym) => {
          const symbolData = data.allSymbolsData[sym];
          Object.keys(symbolData).forEach((tf) => {
            const tfData = symbolData[tf];
            // 只缓存当前币种的数据
            if (sym === currentSymbol) {
              if (tfData.klines?.length > 0) {
                setKlinesForTimeframe(tf, tfData.klines);
              }
              if (tfData.cvd?.length > 0) {
                setCvdForTimeframe(tf, tfData.cvd);
              }
            }
          });
        });

        // 用当前选择的币种和时间周期初始化
        const symbolData = data.allSymbolsData[currentSymbol];
        const tfData = symbolData?.[currentTf] || symbolData?.['5m'];
        
        if (tfData) {
          console.log(`📊 Initializing with ${currentSymbol} ${currentTf} data, klines:`, tfData.klines?.length);
          
          // 过滤出当前币种的信号
          const symbolSignals = (data.signals || []).filter((s: Signal) => 
            s.symbol === currentSymbol || !s.symbol
          );
          console.log(`📊 Loaded ${symbolSignals.length} signals for ${currentSymbol}`);
          
          initialize({
            symbol: currentSymbol,
            timeframe: currentTf,
            klines: tfData.klines || [],
            cvd: tfData.cvd || [],
            signals: symbolSignals,
          });
        }
      } else if (data.data) {
        // 旧格式: data.data[tf]
        Object.keys(data.data).forEach((tf) => {
          const tfData = data.data[tf];
          if (tfData.klines?.length > 0) {
            setKlinesForTimeframe(tf, tfData.klines);
          }
          if (tfData.cvd?.length > 0) {
            setCvdForTimeframe(tf, tfData.cvd);
          }
        });

        const tfData = data.data[currentTf] || data.data['5m'];
        if (tfData) {
          initialize({
            symbol: data.symbol || currentSymbol,
            timeframe: currentTf,
            klines: tfData.klines || [],
            cvd: tfData.cvd || [],
            signals: data.signals || [],
          });
        }
      } else if (data.klines) {
        // 更旧的格式兼容
        console.log('📊 Using old format, klines:', data.klines?.length);
        initialize(data);
      } else {
        console.log('❌ No klines found in init data!');
      }
    });

    // 实时 tick 更新 - 只更新 K 线、CVD、指标，不更新信号
    socket.on('tick', (data: TickData) => {
      updateKline(data.kline);
      updateCvd(data.cvd);
      updateIndicators(data.indicators);
      // 更新对应 symbol 的实时价格
      if (data.symbol && data.kline?.close) {
        updateSymbolPrice(data.symbol, data.kline.close);
      }
      // 不在这里更新信号，信号只通过 'signal' 事件接收
    });

    // 新的 update 事件 (双周期) - 只更新行情数据
    socket.on('update', (payload: any) => {
      // 获取当前选择的时间周期
      const currentTf = useMarketStore.getState().timeframe || '5m';
      const tfData = payload.data?.[currentTf];
      
      if (tfData) {
        if (tfData.kline) {
          updateKline(tfData.kline);
          // 更新当前 symbol 的实时价格
          const sym = payload.symbol || useMarketStore.getState().symbol;
          if (sym && tfData.kline.close) {
            updateSymbolPrice(sym, tfData.kline.close);
          }
        }
        if (tfData.cvd) updateCvd(tfData.cvd);
        if (tfData.indicators) updateIndicators(tfData.indicators);
        // 不在这里更新信号，信号只通过 'signal' 事件接收
      }
    });

    // 新信号
    socket.on('signal', (signal: Signal) => {
      console.log('🚨 New signal:', signal.type, signal.aiApproved ? '✅' : '❌');
      addSignal(signal);
    });

    // 信号结果更新
    socket.on('signalResult', (data: {
      signalTime: number;
      result: 'win' | 'loss' | 'expired';
      exitPrice: number;
      exitTime: number;
      pnl: number;
      tradeId?: string;
    }) => {
      console.log('🎯 Signal result:', data.result, data.pnl.toFixed(2) + '%');
      const { updateSignalResult } = useMarketStore.getState();
      updateSignalResult(data.signalTime, data.result, data.exitPrice, data.pnl);
    });
    
    // AI 复盘结果
    socket.on('signalReview', (data: {
      signalTime: number;
      tradeId: string;
      aiReview: string;
      lessons?: string;
    }) => {
      console.log('📝 AI Review:', data.aiReview);
      const { updateSignalReview } = useMarketStore.getState();
      updateSignalReview(data.signalTime, data.aiReview);
    });

    // 不在 cleanup 中断开，保持全局连接
    // React Strict Mode 会双重挂载，但我们不断开连接
  }, [setConnected, initialize, updateKline, updateCvd, updateIndicators, addSignal, setCurrentSignal, updateSymbolPrice]);

  // 监听 symbol 变化，发送 subscribe 事件
  useEffect(() => {
    if (globalSocket?.connected && symbol) {
      console.log('📡 Subscribing to symbol:', symbol);
      globalSocket.emit('subscribe', { symbol, timeframe });
    }
  }, [symbol, timeframe]);

  return socketRef.current;
}
