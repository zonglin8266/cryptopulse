'use client';

import { useState, useEffect, useCallback } from 'react';
import { cn, formatTime } from '@/lib/utils';
import { Header, RegimeBar } from '@/components/layout';
import {
  Activity,
  TrendingUp,
  TrendingDown,
  Minus,
  Zap,
  RefreshCw,
  AlertCircle,
  BarChart3,
  Gauge,
} from 'lucide-react';
import { useMarketData } from '@/hooks';

// API 基础地址
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// v4.0 简化行情类型
type RegimeType = 
  | 'BULLISH'
  | 'BEARISH'
  | 'SIDEWAYS';

// 行情响应
interface RegimeResponse {
  regime: RegimeType;
  regime_cn: string;
  confidence: number;
  direction: RegimeType;
  timestamp: number;
  color: string;
  features: {
    hurst: number;
    ofi: number;
    parkinson_vol: number;
    er_10: number;
    mom_6: number;
    adx: number;
    atr_norm: number;
  };
}

interface RegimeHistoryItem {
  timestamp: number;
  regime: RegimeType;
  regime_cn: string;
  direction: string;
  confidence: number;
}

// v4.0 行情颜色映射 (3 色)
const regimeColors: Record<string, string> = {
  'BULLISH': 'bg-green-600',   // 绿色
  'BEARISH': 'bg-red-600',     // 红色
  'SIDEWAYS': 'bg-slate-500',  // 灰色
};

// 行情图标映射
const regimeIcons: Record<string, typeof Activity> = {
  'BULLISH': TrendingUp,
  'BEARISH': TrendingDown,
  'SIDEWAYS': Minus,
};

// 行情描述
const regimeDescriptions: Record<string, string> = {
  'BULLISH': '上涨行情，动量上升且资金流入，适合做多',
  'BEARISH': '下跌行情，动量下降且资金流出，适合做空',
  'SIDEWAYS': '震荡行情，缺乏明确方向，建议观望',
};

export default function RegimeAnalysisPage() {
  // 连接后端 WebSocket
  useMarketData();
  
  const [regime, setRegime] = useState<RegimeResponse | null>(null);
  const [history, setHistory] = useState<RegimeHistoryItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isAvailable, setIsAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState('BTC-USDT-SWAP');

  // 获取当前行情
  const fetchRegime = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/regime/current?symbol=${selectedSymbol}`);
      const data = await res.json();
      
      // 注意：后端现在直接返回 RegimeResponse，不再包裹在 data.regime 中
      // 或者根据 API 定义：/api/regime/current 返回直接对象
      // 我们之前的 main.py: return RegimeResponse(**result)
      // 所以 data 就是 result
      
      if (data && data.regime) {
        setRegime(data);
        setIsAvailable(true);
        setError(null);
      } else {
        // 如果出错
        if (data.detail) setError(data.detail);
        else setError('服务不可用');
      }
    } catch (e) {
      setError('无法连接到服务器');
      setIsAvailable(false);
    } finally {
      setIsLoading(false);
    }
  }, [selectedSymbol]);

  // 获取行情历史
  const fetchHistory = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/regime/history?symbol=${selectedSymbol}&limit=50`);
      const data = await res.json();
      // 后端返回的是 List[RegimeHistoryItem]
      if (Array.isArray(data)) {
        setHistory(data);
      }
    } catch (e) {
      // ignore
    }
  }, [selectedSymbol]);

  // 初始加载和定时刷新
  useEffect(() => {
    fetchRegime();
    fetchHistory();
    
    const interval = setInterval(() => {
      fetchRegime();
      fetchHistory();
    }, 60000); // 每分钟刷新
    
    return () => clearInterval(interval);
  }, [fetchRegime, fetchHistory]);

  // 手动刷新
  const handleRefresh = () => {
    setIsLoading(true);
    fetchRegime();
    fetchHistory();
  };

  const Icon = regime ? (regimeIcons[regime.regime] || Activity) : Activity;

  return (
    <div className="min-h-screen bg-background">
      {/* 统一 Header */}
      <div className="sticky top-0 z-50">
        <Header />
        <RegimeBar />
      </div>

      <main className="container mx-auto px-4 py-4 max-w-[1920px]">
        {/* 工具栏 */}
        <div className="flex items-center justify-between mb-4">
          <h1 className="text-xl font-semibold">行情分析</h1>
          <div className="flex items-center gap-3">
            {/* 币种选择 */}
            <select
              value={selectedSymbol}
              onChange={(e) => setSelectedSymbol(e.target.value)}
              className="bg-muted text-foreground px-3 py-1.5 rounded-md text-sm border border-border"
            >
              <option value="BTC-USDT-SWAP">BTC</option>
              <option value="ETH-USDT-SWAP">ETH</option>
            </select>
            
            {/* 刷新按钮 */}
            <button
              onClick={handleRefresh}
              disabled={isLoading}
              className={cn(
                'flex items-center gap-2 px-3 py-1.5 rounded-md text-sm',
                'bg-accent text-accent-foreground',
                'hover:opacity-90 transition-opacity',
                isLoading && 'opacity-50'
              )}
            >
              <RefreshCw className={cn('h-4 w-4', isLoading && 'animate-spin')} />
              刷新
            </button>
          </div>
        </div>

        {/* 状态提示 */}
        {error && (
          <div className="mb-6 p-4 bg-red-500/10 border border-red-500/20 rounded-lg flex items-center gap-3">
            <AlertCircle className="h-5 w-5 text-red-500" />
            <div>
              <p className="font-medium text-red-500">{error}</p>
              <p className="text-sm text-muted-foreground">
                HMM 服务可能正在初始化，请稍后刷新
              </p>
            </div>
          </div>
        )}

        {/* 当前行情卡片 */}
        {regime && (
          <div className="mb-6">
            <div
              className={cn(
                'rounded-xl p-6 text-white',
                regimeColors[regime.regime]
              )}
            >
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <Icon className="h-8 w-8" />
                  <div>
                    <h2 className="text-2xl font-bold">{regime.regime_cn}</h2>
                    <p className="text-white/80">{regime.regime}</p>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-3xl font-bold font-mono">
                    {(regime.confidence * 100).toFixed(1)}%
                  </div>
                  <p className="text-white/80">置信度</p>
                </div>
              </div>
              
              <p className="text-white/90 mb-4">
                {regimeDescriptions[regime.regime]}
              </p>
              
              {/* 方向指示 */}
              <div className="flex items-center gap-4">
                <span className={cn(
                  'px-3 py-1 rounded-full text-sm font-medium',
                  regime.direction === 'BULLISH' && 'bg-green-300/30',
                  regime.direction === 'BEARISH' && 'bg-red-300/30',
                  regime.direction === 'SIDEWAYS' && 'bg-white/20'
                )}>
                  方向: {regime.direction === 'BULLISH' ? '看涨' : regime.direction === 'BEARISH' ? '看跌' : '震荡'}
                </span>
                <span className="text-white/70 text-sm">
                  更新: {formatTime(regime.timestamp)}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* 关键指标 (Sniper v3.0) */}
        {regime?.features && (
          <div className="mb-6">
            <h3 className="text-lg font-semibold mb-3 flex items-center gap-2">
              <Gauge className="h-5 w-5" />
              Sniper 核心指标
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {/* Hurst 指数 */}
              <div className="bg-card border border-border rounded-lg p-4">
                <p className="text-sm text-muted-foreground mb-1">Hurst 指数 (趋势)</p>
                <p className={cn(
                  "text-xl font-mono font-semibold",
                  regime.features.hurst > 0.55 ? "text-green-500" :
                  regime.features.hurst < 0.45 ? "text-blue-500" : "text-gray-400"
                )}>
                  {regime.features.hurst.toFixed(2)}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {regime.features.hurst > 0.5 ? "趋势" : "均值回归"} (&gt;0.5)
                </p>
              </div>
              
              {/* OFI 资金流 */}
              <div className="bg-card border border-border rounded-lg p-4">
                <p className="text-sm text-muted-foreground mb-1">OFI/CMF 资金流</p>
                <p className={cn(
                  "text-xl font-mono font-semibold",
                  regime.features.ofi > 0 ? "text-green-500" : "text-red-500"
                )}>
                  {regime.features.ofi.toFixed(3)}
                </p>
                <div className="mt-2 h-1.5 bg-muted rounded-full overflow-hidden">
                  <div
                    className={cn(
                      'h-full',
                      regime.features.ofi > 0 ? 'bg-green-500' : 'bg-red-500'
                    )}
                    style={{ width: `${Math.min(Math.abs(regime.features.ofi) * 200, 100)}%` }}
                  />
                </div>
              </div>
              
              {/* 波动率 (Parkinson) */}
              <div className="bg-card border border-border rounded-lg p-4">
                <p className="text-sm text-muted-foreground mb-1">波动率 (Vol)</p>
                <p className="text-xl font-mono font-semibold">
                  {(regime.features.parkinson_vol * 100).toFixed(2)}%
                </p>
                <div className="mt-2 h-1.5 bg-muted rounded-full overflow-hidden">
                  <div
                    className="h-full bg-purple-500"
                    style={{ width: `${Math.min(regime.features.parkinson_vol * 5000, 100)}%` }}
                  />
                </div>
              </div>
              
              {/* 效率系数 (ER) */}
              <div className="bg-card border border-border rounded-lg p-4">
                <p className="text-sm text-muted-foreground mb-1">效率系数 (ER)</p>
                <p className="text-xl font-mono font-semibold">
                  {regime.features.er_10?.toFixed(2) || "0.00"}
                </p>
                <div className="mt-2 h-1.5 bg-muted rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-500"
                    style={{ width: `${Math.min((regime.features.er_10 || 0) * 100, 100)}%` }}
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 行情历史 */}
        {history.length > 0 && (
          <div>
            <h3 className="text-lg font-semibold mb-3 flex items-center gap-2">
              <BarChart3 className="h-5 w-5" />
              行情历史
            </h3>
            <div className="bg-card border border-border rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/50">
                      <th className="px-4 py-3 text-left font-medium">时间</th>
                      <th className="px-4 py-3 text-left font-medium">行情</th>
                      <th className="px-4 py-3 text-left font-medium">方向</th>
                      <th className="px-4 py-3 text-right font-medium">置信度</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.slice(0, 20).map((item, index) => (
                      <tr
                        key={index}
                        className="border-b border-border/50 hover:bg-muted/30"
                      >
                        <td className="px-4 py-2.5 font-mono text-muted-foreground">
                          {formatTime(item.timestamp)}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={cn(
                            'px-2 py-0.5 rounded text-xs font-medium text-white',
                            regimeColors[item.regime]
                          )}>
                            {item.regime_cn}
                          </span>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={cn(
                            item.direction === 'BULLISH' && 'text-green-500',
                            item.direction === 'BEARISH' && 'text-red-500',
                            item.direction === 'SIDEWAYS' && 'text-muted-foreground'
                          )}>
                            {item.direction === 'BULLISH' ? '做多' :
                             item.direction === 'BEARISH' ? '做空' : '观望'}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono">
                          {(item.confidence * 100).toFixed(1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* 3 种行情类型说明 */}
        <div className="mt-6">
          <h3 className="text-lg font-semibold mb-3">行情类型说明</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {Object.entries(regimeDescriptions).map(([key, desc]) => {
              const IconComp = regimeIcons[key] || Activity;
              const cnLabels: Record<string, string> = {
                'BULLISH': '上涨',
                'BEARISH': '下跌',
                'SIDEWAYS': '震荡',
              };
              return (
                <div
                  key={key}
                  className="bg-card border border-border rounded-lg p-4 flex items-start gap-3"
                >
                  <div className={cn(
                    'w-10 h-10 rounded-lg flex items-center justify-center text-white',
                    regimeColors[key] || 'bg-slate-500'
                  )}>
                    <IconComp className="h-5 w-5" />
                  </div>
                  <div>
                    <h4 className="font-medium">{cnLabels[key] || key}</h4>
                    <p className="text-sm text-muted-foreground">{desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </main>
    </div>
  );
}
