'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Header } from '@/components/layout';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { 
  runFactorMining, 
  MiningResult, 
  TradeDetail,
  // 深度模拟 API
  runDeepSim,
  getAIDecision,
  getAIReview,
  saveToLance,
  analyzeLossPattern,
  DeepSimStrategy,
  DeepSimTrade,
  DeepSimResult,
  LossPattern,
  // AI 配置 API
  getAIConfig,
  setAIConfig,
  type AIConfig,
  type AIProvider,
} from '@/lib/api';
import { clsx } from 'clsx';
import { 
  getAllItems, 
  saveItems, 
  deleteItem as deleteFromDB, 
  deleteItems as deleteFromDBBatch,
  STORES 
} from '@/lib/indexedDB';

// ============================================================
// 主组件
// ============================================================
// 深度模拟存储 key
const DEEP_SIM_STORAGE_KEY = 'cryptopulse_deep_sim_strategies';
// 策略库存储 key
const STRATEGY_LIB_KEY = 'cryptopulse_strategy_library';
// API 基础地址
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';

// 运行中策略类型 (实时信号策略分析表中的策略)
interface RunningStrategy {
  id: string;
  name: string;
  description: string;
  direction: 'long' | 'short';
  enabled: boolean;
  sessions: string[];
  regimes: string[];
  historicalWinRate: number;
  historicalTrades: number;
  holdingPeriod?: '5m' | '10m' | '30m'; // 持仓周期
  stats: {
    totalTrades: number;
    wins: number;
    losses: number;
    winRate: number;
    lastUpdated: number;
  };
  _symbol?: string; // 前端添加的 symbol 标记
  // 策略因子参数 (与实时触发一致)
  structuredFactors?: { id: string; value: number }[];
  params?: Record<string, number>;
}

/**
 * 获取当前交易时段 (基于 UTC 时间)
 * asia: UTC 00:00-08:00 (北京 08:00-16:00)
 * europe: UTC 08:00-13:00 (北京 16:00-21:00)
 * us: UTC 13:00-21:00 (北京 21:00-05:00)
 * late: UTC 21:00-00:00 (北京 05:00-08:00)
 */
function getCurrentSession(): string {
  const utcHour = new Date().getUTCHours();
  if (utcHour >= 0 && utcHour < 8) return 'asia';
  if (utcHour >= 8 && utcHour < 13) return 'europe';
  if (utcHour >= 13 && utcHour < 21) return 'us';
  return 'late';
}

/**
 * 判断策略是否在当前运行（匹配 session + regime）
 */
function isStrategyActiveNow(s: RunningStrategy, currentSession: string, currentRegime: string): boolean {
  const sessionOk = s.sessions?.includes(currentSession);
  const regimeOk = s.regimes?.includes(currentRegime);
  return Boolean(s.enabled && sessionOk && regimeOk);
}

export default function FactorLabPage() {
  const [mode, setMode] = useState<'smart' | 'deepSim' | 'library'>('smart');
  const [loading, setLoading] = useState(false);
  const [miningResults, setMiningResults] = useState<MiningResult[]>([]);
  
  // ============ 深度模拟状态 ============
  const [deepSimStrategies, setDeepSimStrategies] = useState<DeepSimStrategy[]>([]);
  // ============ 策略库状态 ============
  const [strategyLibrary, setStrategyLibrary] = useState<DeepSimStrategy[]>([]);
  const [librarySymbolFilter, setLibrarySymbolFilter] = useState<'ALL' | 'BTCUSDT' | 'ETHUSDT'>('ALL');
  const [selectedDeepSimStrategy, setSelectedDeepSimStrategy] = useState<DeepSimStrategy | null>(null);
  const [deepSimStartDate, setDeepSimStartDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().split('T')[0];
  });
  const [deepSimEndDate, setDeepSimEndDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [deepSimResult, setDeepSimResult] = useState<DeepSimResult | null>(null);
  const [deepSimLoading, setDeepSimLoading] = useState(false);
  const [selectedDeepSimTrades, setSelectedDeepSimTrades] = useState<Set<string>>(new Set());
  const [deepSimAiLoading, setDeepSimAiLoading] = useState<string | null>(null);
  const [deepSimAiResults, setDeepSimAiResults] = useState<Record<string, { decision?: any; review?: any }>>({});
  const [deepSimSaveLoading, setDeepSimSaveLoading] = useState(false);
  // 深度模拟策略列表选中状态
  const [selectedDeepSimStrategies, setSelectedDeepSimStrategies] = useState<Set<string>>(new Set());
  // 深度模拟策略列表排序
  const [deepSimSortField, setDeepSimSortField] = useState<'signals' | 'winRate' | 'pnl'>('winRate');
  const [deepSimSortOrder, setDeepSimSortOrder] = useState<'asc' | 'desc'>('desc');
  // 深度模拟币种筛选
  const [deepSimSymbolFilter, setDeepSimSymbolFilter] = useState<'ALL' | 'BTCUSDT' | 'ETHUSDT'>('ALL');
  // 失败特征分析结果 - AI决策的前置条件
  const [lossPattern, setLossPattern] = useState<LossPattern | null>(null);
  const [lossPatternLoading, setLossPatternLoading] = useState(false);
  // AI 指令弹窗状态
  const [instructionModalStrategy, setInstructionModalStrategy] = useState<DeepSimStrategy | null>(null);
  const [editingInstruction, setEditingInstruction] = useState<string>('');
  // AI 分析结果 JSON 编辑器状态
  const [showAiJsonEditor, setShowAiJsonEditor] = useState(false);
  const [editingAiJson, setEditingAiJson] = useState<string>('');
  
  // AI 模型配置状态 (分离决策/分析模型)
  const [showAIConfigModal, setShowAIConfigModal] = useState(false);
  const [aiConfig, setAiConfigState] = useState<AIConfig | null>(null);
  const [aiConfigLoading, setAiConfigLoading] = useState(false);
  // 决策模型配置
  const [decisionProvider, setDecisionProvider] = useState<AIProvider>('deepseek');
  const [decisionModel, setDecisionModel] = useState<string>('deepseek-chat');
  // 分析模型配置
  const [analysisProvider, setAnalysisProvider] = useState<AIProvider>('deepseek');
  const [analysisModel, setAnalysisModel] = useState<string>('deepseek-chat');
  
  // Toast 通知状态
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  
  // 显示 Toast 通知
  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 2500);
  };
  
  // ============ 运行中策略状态 ============
  const [deepSimListTab, setDeepSimListTab] = useState<'mining' | 'running'>('mining');
  const [runningStrategies, setRunningStrategies] = useState<RunningStrategy[]>([]);
  const [runningStrategiesLoading, setRunningStrategiesLoading] = useState(false);
  const [currentRegime, setCurrentRegime] = useState<string>('SIDEWAYS'); // 当前行情
  const [currentSession, setCurrentSession] = useState<string>(() => getCurrentSession()); // 当前时段
  const [selectedRunningStrategies, setSelectedRunningStrategies] = useState<Set<string>>(new Set()); // 批量选中
  const [selectedRunningStrategy, setSelectedRunningStrategy] = useState<RunningStrategy | null>(null); // 点击查看详情的策略
  const [runningStrategyTrades, setRunningStrategyTrades] = useState<any[]>([]); // 该策略的交易记录
  const [runningStrategyTradesLoading, setRunningStrategyTradesLoading] = useState(false); // 加载交易记录
  
  // 基础配置
  const [config, setConfig] = useState({
    symbol: 'BTCUSDT',
    days: 60,
    duration: 10,
  });
  
  // 智能挖掘配置
  const [smartConfig, setSmartConfig] = useState({
    minWinRate: 60,
    minSignals: 20,
  });
  
  // 智能挖掘日期范围 - 与深度模拟使用相同的状态
  const [smartMiningStartDate, setSmartMiningStartDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().split('T')[0];
  });
  const [smartMiningEndDate, setSmartMiningEndDate] = useState(() => new Date().toISOString().split('T')[0]);
  
  // 筛选和选中
  const [factorCountFilter, setFactorCountFilter] = useState<number | null>(null); // null = 全部
  const [selectedStrategies, setSelectedStrategies] = useState<Set<string>>(new Set());
  
  // 排序
  const [sortField, setSortField] = useState<'winRate' | 'signals' | 'pnl' | 'quality'>('winRate');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  
  // 行情/时段筛选
  const [regimeFilter, setRegimeFilter] = useState<string | null>(null);
  const [sessionFilter, setSessionFilter] = useState<string | null>(null);
  
  // 展开的策略 (查看交易详情)
  const [expandedStrategy, setExpandedStrategy] = useState<string | null>(null);

  const hasResults = miningResults.length > 0;
  
  // 深度模拟策略列表筛选+排序 (需要在 useEffect 之前定义，因为 useEffect 中用到)
  const sortedDeepSimStrategies = useMemo(() => {
    // 先筛选币种
    let filtered = deepSimStrategies;
    if (deepSimSymbolFilter !== 'ALL') {
      filtered = deepSimStrategies.filter(s => s.symbol === deepSimSymbolFilter);
    }
    // 再排序
    return [...filtered].sort((a, b) => {
      // 使用回测结果的数据，如果没有回测则用 metrics
      const getSignals = (s: typeof a) => s.backtestResult?.metrics?.total ?? s.metrics?.signals ?? 0;
      const getWinRate = (s: typeof a) => s.backtestResult?.metrics?.winRate ?? s.metrics?.winRate ?? 0;
      const getPnl = (s: typeof a) => s.backtestResult?.metrics?.pnl ?? s.metrics?.pnl ?? 0;
      
      let aVal = 0, bVal = 0;
      if (deepSimSortField === 'signals') {
        aVal = getSignals(a);
        bVal = getSignals(b);
      } else if (deepSimSortField === 'winRate') {
        aVal = getWinRate(a);
        bVal = getWinRate(b);
      } else if (deepSimSortField === 'pnl') {
        aVal = getPnl(a);
        bVal = getPnl(b);
      }
      return deepSimSortOrder === 'desc' ? bVal - aVal : aVal - bVal;
    });
  }, [deepSimStrategies, deepSimSortField, deepSimSortOrder, deepSimSymbolFilter]);
  
  // ============ 深度模拟 useEffect 和函数 ============
  
  // 保存策略到 IndexedDB
  const saveStrategiesToDB = useCallback(async (strategies: DeepSimStrategy[]) => {
    try {
      await saveItems(STORES.DEEP_SIM_STRATEGIES, strategies);
    } catch (e) {
      console.error('保存策略到 IndexedDB 失败:', e);
      showToast('IndexedDB 保存失败', 'error');
    }
  }, []);
  
  // 加载深度模拟策略列表
  useEffect(() => {
    if (mode === 'deepSim') {
      // 优先从 IndexedDB 加载
      getAllItems<DeepSimStrategy>(STORES.DEEP_SIM_STRATEGIES)
        .then(items => {
          if (items.length > 0) {
            setDeepSimStrategies(items);
            console.log(`[IndexedDB] 加载了 ${items.length} 个策略`);
          } else {
            // 如果 IndexedDB 为空，尝试从 localStorage 迁移
            const saved = localStorage.getItem(DEEP_SIM_STORAGE_KEY);
            if (saved) {
              try {
                const parsed = JSON.parse(saved);
                setDeepSimStrategies(parsed);
                // 迁移到 IndexedDB
                saveItems(STORES.DEEP_SIM_STRATEGIES, parsed).then(() => {
                  // 迁移成功后清空 localStorage
                  localStorage.removeItem(DEEP_SIM_STORAGE_KEY);
                  console.log('[IndexedDB] 从 localStorage 迁移完成');
                });
              } catch (e) {
                console.error('加载策略列表失败:', e);
              }
            }
          }
        })
        .catch(e => {
          console.error('IndexedDB 加载失败:', e);
          // 回退到 localStorage
          const saved = localStorage.getItem(DEEP_SIM_STORAGE_KEY);
          if (saved) {
            try {
              setDeepSimStrategies(JSON.parse(saved));
            } catch {
              // 忽略
            }
          }
        });
    }
    // 策略库模式 - 从后端 API 加载运行中的策略
    if (mode === 'library') {
      const loadLibraryFromAPI = async () => {
        try {
          const allStrategies: DeepSimStrategy[] = [];
          
          // 时段映射
          const sessionMap: Record<string, string> = {
            'asia': '亚盘', 'europe': '欧盘', 'us': '美盘', 'late': '晚盘',
          };
          
          // 转换后端策略为策略库格式
          const convertStrategy = (s: any, symbol: string): DeepSimStrategy => {
            // 将 sessions 数组转换为中文时段列表
            const sessions = (s.sessions || ['asia', 'europe', 'us', 'late']).map((sess: string) => sessionMap[sess] || sess);
            // 如果是全时段，显示"全时段"
            const sessionLabel = sessions.length >= 4 ? '全时段' : sessions.join('+');
            
            return {
              id: s.id || `${symbol}_${s.name}`,
              composition: `${s.name} | ${s.regimes?.[0] || 'SIDEWAYS'} | ${sessionLabel}`,
              symbol,
              // 保存原始 sessions 和 regimes 数据，用于矩阵显示
              _sessions: s.sessions || ['asia', 'europe', 'us', 'late'],
              _regimes: s.regimes || ['SIDEWAYS'],
              metrics: {
                winRate: s.historicalWinRate || 0,
                signals: s.historicalTrades || 0,
                pnl: 0,
              },
              aiInstruction: s.aiInstruction,
              direction: s.direction,
            } as DeepSimStrategy;
          };
          
          // 加载 BTC 策略
          const btcRes = await fetch(`${API_BASE}/api/strategies?symbol=BTCUSDT`);
          if (btcRes.ok) {
            const btcData = await btcRes.json();
            if (btcData.success && btcData.data?.strategies) {
              allStrategies.push(...btcData.data.strategies.map((s: any) => convertStrategy(s, 'BTCUSDT')));
            }
          }
          
          // 加载 ETH 策略
          const ethRes = await fetch(`${API_BASE}/api/strategies?symbol=ETHUSDT`);
          if (ethRes.ok) {
            const ethData = await ethRes.json();
            if (ethData.success && ethData.data?.strategies) {
              allStrategies.push(...ethData.data.strategies.map((s: any) => convertStrategy(s, 'ETHUSDT')));
            }
          }
          
          console.log('[DEBUG] 策略库从 API 加载:', allStrategies.length, '个策略');
          setStrategyLibrary(allStrategies);
        } catch (e) {
          console.error('加载策略库失败:', e);
          setStrategyLibrary([]);
        }
      };
      loadLibraryFromAPI();
    }
  }, [mode]);
  
  // ============ 运行中策略函数 ============
  // 加载运行中的策略 (同时加载 BTC 和 ETH)
  const loadRunningStrategies = async () => {
    setRunningStrategiesLoading(true);
    // 加载时清空选中状态，避免旧 key 格式导致问题
    setSelectedRunningStrategies(new Set());
    try {
      const allStrategies: RunningStrategy[] = [];
      
      // 加载 BTC 策略
      const btcRes = await fetch(`${API_BASE}/api/strategies?symbol=BTCUSDT`);
      if (btcRes.ok) {
        const btcData = await btcRes.json();
        if (btcData.success && btcData.data?.strategies) {
          // 添加 symbol 标记，为没有 id 的策略生成临时 id
          allStrategies.push(...btcData.data.strategies.map((s: any, idx: number) => ({ 
            ...s, 
            id: s.id || `btc_legacy_${idx}_${s.name?.replace(/[^a-zA-Z0-9]/g, '_')}`,
            _symbol: 'BTCUSDT' 
          })));
        }
      }
      
      // 加载 ETH 策略
      const ethRes = await fetch(`${API_BASE}/api/strategies?symbol=ETHUSDT`);
      if (ethRes.ok) {
        const ethData = await ethRes.json();
        if (ethData.success && ethData.data?.strategies) {
          // 添加 symbol 标记，为没有 id 的策略生成临时 id
          allStrategies.push(...ethData.data.strategies.map((s: any, idx: number) => ({ 
            ...s, 
            id: s.id || `eth_legacy_${idx}_${s.name?.replace(/[^a-zA-Z0-9]/g, '_')}`,
            _symbol: 'ETHUSDT' 
          })));
        }
      }
      
      setRunningStrategies(allStrategies);
      
      // 同时获取当前行情
      try {
        const regimeRes = await fetch(`${API_BASE}/api/regime/status`);
        if (regimeRes.ok) {
          const regimeData = await regimeRes.json();
          if (regimeData.current) {
            setCurrentRegime(regimeData.current);
          }
        }
      } catch {
        // 忽略行情获取失败
      }
      
      // 更新当前时段
      setCurrentSession(getCurrentSession());
    } catch (e) {
      console.error('加载运行中策略失败:', e);
    } finally {
      setRunningStrategiesLoading(false);
    }
  };
  
  // deepSim 模式下加载 runningStrategies (用于显示"运行中"标记)
  useEffect(() => {
    if (mode === 'deepSim') {
      loadRunningStrategies();
    }
  }, [mode]);
  
  // 键盘上下方向键切换策略列表
  useEffect(() => {
    if (mode !== 'deepSim') return;
    
    const handleKeyDown = (e: KeyboardEvent) => {
      // 只在深度模拟模式且没有输入框聚焦时响应
      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) return;
      
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      
      e.preventDefault();
      
      if (deepSimListTab === 'mining') {
        // 智能挖掘策略列表 - 使用排序后的列表
        if (sortedDeepSimStrategies.length === 0) return;
        
        const currentIndex = selectedDeepSimStrategy 
          ? sortedDeepSimStrategies.findIndex(s => s.id === selectedDeepSimStrategy.id)
          : -1;
        
        let newIndex = currentIndex;
        if (e.key === 'ArrowUp') {
          newIndex = currentIndex <= 0 ? sortedDeepSimStrategies.length - 1 : currentIndex - 1;
        } else {
          newIndex = currentIndex >= sortedDeepSimStrategies.length - 1 ? 0 : currentIndex + 1;
        }
        
        const newStrategy = sortedDeepSimStrategies[newIndex];
        if (newStrategy) {
          handleSelectDeepSimStrategy(newStrategy);
          // 滚动到可见区域
          setTimeout(() => {
            document.querySelector(`[data-strategy-id="${newStrategy.id}"]`)?.scrollIntoView({ 
              behavior: 'smooth', 
              block: 'nearest' 
            });
          }, 0);
        }
      } else if (deepSimListTab === 'running') {
        // 运行中策略列表
        if (runningStrategies.length === 0) return;
        
        const currentIndex = selectedRunningStrategy 
          ? runningStrategies.findIndex(s => s.id === selectedRunningStrategy.id)
          : -1;
        
        let newIndex = currentIndex;
        if (e.key === 'ArrowUp') {
          newIndex = currentIndex <= 0 ? runningStrategies.length - 1 : currentIndex - 1;
        } else {
          newIndex = currentIndex >= runningStrategies.length - 1 ? 0 : currentIndex + 1;
        }
        
        const newStrategy = runningStrategies[newIndex];
        if (newStrategy) {
          handleSelectRunningStrategy(newStrategy);
          // 滚动到可见区域
          setTimeout(() => {
            document.querySelector(`[data-running-strategy-id="${newStrategy.id}"]`)?.scrollIntoView({ 
              behavior: 'smooth', 
              block: 'nearest' 
            });
          }, 0);
        }
      }
    };
    
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mode, deepSimListTab, sortedDeepSimStrategies, selectedDeepSimStrategy, runningStrategies, selectedRunningStrategy]);
  
  // DEBUG: 监控运行中策略选中状态变化
  useEffect(() => {
    console.log('[DEBUG] State changed:', {
      deepSimListTab,
      selectedRunningStrategy: selectedRunningStrategy?.name || null,
      shouldShowRunningDetail: deepSimListTab === 'running' && !!selectedRunningStrategy
    });
  }, [deepSimListTab, selectedRunningStrategy]);
  
  // 删除运行中的策略 (从后端完全删除)
  const deleteRunningStrategy = async (id: string, symbol: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/strategies/${id}?symbol=${symbol}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        // 从本地状态中移除
        setRunningStrategies(prev => prev.filter(s => s.id !== id));
        // 从选中列表中移除
        setSelectedRunningStrategies(prev => {
          const next = new Set(prev);
          next.delete(`${symbol}::${id}`);
          return next;
        });
      } else {
        alert('删除失败');
      }
    } catch (e) {
      console.error('删除运行中策略失败:', e);
      alert('删除失败');
    }
  };
  
  // 批量删除运行中的策略
  const deleteSelectedRunningStrategies = async () => {
    if (selectedRunningStrategies.size === 0) return;
    
    const toDelete = Array.from(selectedRunningStrategies);
    const failedIds: string[] = [];
    let successCount = 0;
    
    for (const key of toDelete) {
      // key 格式: "BTCUSDT::strategyId" 或 "ETHUSDT::strategyId" (使用 :: 作为分隔符)
      const sepIndex = key.indexOf('::');
      if (sepIndex === -1) {
        failedIds.push(key);
        continue;
      }
      const symbol = key.substring(0, sepIndex);
      const id = key.substring(sepIndex + 2);
      
      if (!id) {
        failedIds.push(key);
        continue;
      }
      
      try {
        const res = await fetch(`${API_BASE}/api/strategies/${id}?symbol=${symbol}`, { method: 'DELETE' });
        if (res.ok) {
          successCount++;
        } else {
          failedIds.push(id);
        }
      } catch {
        failedIds.push(id);
      }
    }
    
    // 先清空选中状态
    setSelectedRunningStrategies(new Set());
    // 刷新列表
    await loadRunningStrategies();
    
    if (failedIds.length > 0) {
      alert(`删除完成\n成功: ${successCount} 个\n失败: ${failedIds.length} 个`);
    }
  };
  
  // 切换运行中策略选中状态
  const toggleRunningStrategySelect = (symbol: string, id: string) => {
    const key = `${symbol}::${id}`;
    setSelectedRunningStrategies(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  
  // 全选/取消全选运行中策略
  const toggleSelectAllRunningStrategies = () => {
    if (selectedRunningStrategies.size === runningStrategies.length) {
      setSelectedRunningStrategies(new Set());
    } else {
      setSelectedRunningStrategies(new Set(
        runningStrategies.map(s => `${s._symbol || 'BTCUSDT'}::${s.id}`)
      ));
    }
  };
  
  // 点击运行中策略查看详情
  const handleSelectRunningStrategy = async (strategy: RunningStrategy) => {
    console.log('[DEBUG] handleSelectRunningStrategy called:', strategy.name, strategy.id);
    console.log('[DEBUG] Current deepSimListTab:', deepSimListTab);
    setSelectedRunningStrategy(strategy);
    setRunningStrategyTrades([]);
    setRunningStrategyTradesLoading(true);
    
    try {
      // 加载该策略的交易记录
      const res = await fetch(`${API_BASE}/api/trades/history?limit=1000&strategyId=${encodeURIComponent(strategy.id)}`);
      const data = await res.json();
      if (data.success && data.trades) {
        setRunningStrategyTrades(data.trades);
      }
    } catch (err) {
      console.error('加载交易记录失败:', err);
    } finally {
      setRunningStrategyTradesLoading(false);
    }
  };
  
  // 删除深度模拟策略
  const removeDeepSimStrategy = async (id: string) => {
    const newList = deepSimStrategies.filter(s => s.id !== id);
    setDeepSimStrategies(newList);
    // 从 IndexedDB 删除
    await deleteFromDB(STORES.DEEP_SIM_STRATEGIES, id);
    if (selectedDeepSimStrategy?.id === id) {
      setSelectedDeepSimStrategy(null);
      setDeepSimResult(null);
    }
    // 同时从选中列表中移除
    setSelectedDeepSimStrategies(prev => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };
  
  // 批量删除深度模拟策略
  const removeSelectedDeepSimStrategies = async () => {
    const idsToRemove = Array.from(selectedDeepSimStrategies);
    const newList = deepSimStrategies.filter(s => !selectedDeepSimStrategies.has(s.id));
    setDeepSimStrategies(newList);
    // 从 IndexedDB 批量删除
    await deleteFromDBBatch(STORES.DEEP_SIM_STRATEGIES, idsToRemove);
    // 如果当前选中的策略被删除，清空选中状态
    if (selectedDeepSimStrategy && selectedDeepSimStrategies.has(selectedDeepSimStrategy.id)) {
      setSelectedDeepSimStrategy(null);
      setDeepSimResult(null);
    }
    setSelectedDeepSimStrategies(new Set());
  };
  
  // 切换深度模拟策略选中状态
  const toggleDeepSimStrategySelect = (id: string) => {
    setSelectedDeepSimStrategies(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  
  // 全选/取消全选深度模拟策略
  const toggleSelectAllDeepSimStrategies = () => {
    if (selectedDeepSimStrategies.size === sortedDeepSimStrategies.length) {
      setSelectedDeepSimStrategies(new Set());
    } else {
      setSelectedDeepSimStrategies(new Set(sortedDeepSimStrategies.map(s => s.id)));
    }
  };
  
  // 深度模拟策略排序切换
  const handleDeepSimSort = (field: 'signals' | 'winRate' | 'pnl') => {
    if (deepSimSortField === field) {
      setDeepSimSortOrder(deepSimSortOrder === 'desc' ? 'asc' : 'desc');
    } else {
      setDeepSimSortField(field);
      setDeepSimSortOrder('desc');
    }
  };
  
  // 深度模拟排序图标
  const DeepSimSortIcon = ({ field }: { field: 'signals' | 'winRate' | 'pnl' }) => {
    if (deepSimSortField !== field) return <span className="text-muted-foreground/30 ml-0.5">↕</span>;
    return <span className="text-accent ml-0.5">{deepSimSortOrder === 'desc' ? '↓' : '↑'}</span>;
  };
  
  // 批量回测进度状态
  const [batchBacktestProgress, setBatchBacktestProgress] = useState<{
    running: boolean;
    total: number;
    current: number;
    currentName: string;
  } | null>(null);
  
  // 批量回测选中的策略
  const handleBatchBacktest = async () => {
    const selected = deepSimStrategies.filter(s => selectedDeepSimStrategies.has(s.id));
    if (selected.length === 0) return;
    
    setBatchBacktestProgress({
      running: true,
      total: selected.length,
      current: 0,
      currentName: '',
    });
    
    const updatedStrategies = [...deepSimStrategies];
    
    for (let i = 0; i < selected.length; i++) {
      const strategy = selected[i];
      setBatchBacktestProgress({
        running: true,
        total: selected.length,
        current: i + 1,
        currentName: strategy.composition.slice(0, 30) + (strategy.composition.length > 30 ? '...' : ''),
      });
      
      try {
        // 运行回测 (不分析AI特征，用户可以单独批量调用)
        // 使用策略自身的 symbol，如果没有则回退到全局配置
        const res = await runDeepSim({
          symbol: strategy.symbol || config.symbol,
          startDate: deepSimStartDate,
          endDate: deepSimEndDate,
          strategy: strategy,
          holdBars: config.duration,
        });
        
        if (res.success && res.data) {
          // 更新策略数据
          const idx = updatedStrategies.findIndex(s => s.id === strategy.id);
          if (idx !== -1) {
            updatedStrategies[idx] = {
              ...updatedStrategies[idx],
              backtestResult: res.data,
              backtestAt: Date.now(),
            };
          }
        }
      } catch (e) {
        console.error(`回测策略失败: ${strategy.id}`, e);
      }
      
      // 每个策略之间稍微延迟，避免 API 过载
      await new Promise(r => setTimeout(r, 300));
    }
    
    // 更新状态和 IndexedDB
    setDeepSimStrategies(updatedStrategies);
    await saveStrategiesToDB(updatedStrategies);
    
    // 如果当前选中的策略在批量回测中，更新显示
    if (selectedDeepSimStrategy && selectedDeepSimStrategies.has(selectedDeepSimStrategy.id)) {
      const updated = updatedStrategies.find(s => s.id === selectedDeepSimStrategy.id);
      if (updated) {
        setSelectedDeepSimStrategy(updated);
        if (updated.backtestResult) {
          setDeepSimResult(updated.backtestResult);
        }
      }
    }
    
    setBatchBacktestProgress(null);
    setSelectedDeepSimStrategies(new Set());
    showToast(`批量回测完成: ${selected.length} 个策略`);
  };
  
  // 批量 AI 特征分析
  const handleBatchAIAnalysis = async () => {
    const selected = deepSimStrategies.filter(s => selectedDeepSimStrategies.has(s.id) && s.backtestResult);
    if (selected.length === 0) {
      showToast('请先选择已回测的策略', 'error');
      return;
    }
    
    setBatchBacktestProgress({
      running: true,
      total: selected.length,
      current: 0,
      currentName: 'AI分析中...',
    });
    
    const updatedStrategies = [...deepSimStrategies];
    
    for (let i = 0; i < selected.length; i++) {
      const strategy = selected[i];
      setBatchBacktestProgress({
        running: true,
        total: selected.length,
        current: i + 1,
        currentName: strategy.composition.slice(0, 30) + '...',
      });
      
      try {
        if (strategy.backtestResult) {
          const lossRes = await analyzeLossPattern(strategy.backtestResult.trades, strategy.composition);
          const idx = updatedStrategies.findIndex(s => s.id === strategy.id);
          if (idx !== -1 && lossRes.success) {
            updatedStrategies[idx] = {
              ...updatedStrategies[idx],
              lossPatternResult: lossRes.data,
            };
          }
        }
      } catch (e) {
        console.error(`AI分析失败: ${strategy.id}`, e);
      }
      
      await new Promise(r => setTimeout(r, 500));
    }
    
    setDeepSimStrategies(updatedStrategies);
    await saveStrategiesToDB(updatedStrategies);
    setBatchBacktestProgress(null);
    setSelectedDeepSimStrategies(new Set());
    showToast(`AI分析完成: ${selected.length} 个策略`);
  };
  
  // 批量将运行中策略添加到深度模拟
  const handleAddRunningToDeepSim = async () => {
    if (selectedRunningStrategies.size === 0) return;
    
    // 获取选中的策略
    const selectedList = runningStrategies.filter(s => 
      selectedRunningStrategies.has(`${s._symbol || 'BTCUSDT'}::${s.id}`)
    );
    
    if (selectedList.length === 0) return;
    
    // 转换为 DeepSimStrategy 格式
    const newStrategies: DeepSimStrategy[] = selectedList.map(s => {
      // 构建 composition 字符串
      const regimeLabel = s.regimes?.map(r => {
        if (r === 'BULLISH') return '上涨行情';
        if (r === 'BEARISH') return '下跌行情';
        if (r === 'SIDEWAYS') return '震荡行情';
        return r;
      }).join('/') || '全行情';
      
      const sessionLabel = s.sessions?.map(ss => {
        if (ss === 'asia') return '亚盘';
        if (ss === 'europe') return '欧盘';
        if (ss === 'us') return '美盘';
        if (ss === 'late') return '晚盘';
        return ss;
      }).join('/') || '全时段';
      
      // composition 格式: "策略名 | 行情 | 时段" (不包含方向，方向单独存储)
      const composition = `${s.name} | ${regimeLabel} | ${sessionLabel}`;
      
      return {
        id: `running_${s.id}_${Date.now()}`,
        composition,
        symbol: s._symbol || 'BTCUSDT',
        direction: s.direction as 'long' | 'short',
        regimes: s.regimes || [],      // 传递 regimes 用于回测过滤
        sessions: s.sessions || [],    // 传递 sessions 用于回测过滤
        metrics: {
          winRate: s.historicalWinRate || 0,
          signals: s.historicalTrades || 0,
          pnl: 0,
        },
        params: s.params || {},
        structuredFactors: s.structuredFactors || [],
        addedAt: Date.now(),
      };
    });
    
    // 检查重复
    const existingCompositions = new Set(deepSimStrategies.map(s => s.composition));
    const uniqueStrategies = newStrategies.filter(s => !existingCompositions.has(s.composition));
    
    if (uniqueStrategies.length === 0) {
      showToast('所有策略已存在于深度模拟列表', 'info');
      return;
    }
    
    // 添加到列表
    const updatedList = [...deepSimStrategies, ...uniqueStrategies];
    setDeepSimStrategies(updatedList);
    await saveStrategiesToDB(updatedList);
    
    // 清空选中状态
    setSelectedRunningStrategies(new Set());
    
    // 切换到智能挖掘 tab 显示添加的策略
    setDeepSimListTab('mining');
    
    showToast(`已添加 ${uniqueStrategies.length} 个策略到深度模拟`);
  };
  
  // 批量添加到运行中
  const handleBatchAddToRunning = async () => {
    const selected = deepSimStrategies.filter(s => selectedDeepSimStrategies.has(s.id));
    if (selected.length === 0) return;
    
    let successCount = 0;
    let failedCount = 0;
    
    for (const strategy of selected) {
      try {
        const parsed = parseComposition(strategy.composition);
        
        // 解析时段
        const sessionMap: Record<string, string> = {
          '亚盘': 'asia', '欧盘': 'europe', '美盘': 'us', '晚盘': 'late',
        };
        const sessions = sessionMap[parsed.session] ? [sessionMap[parsed.session]] : ['asia', 'europe', 'us', 'late'];
        
        // 解析行情
        const regimeMap: Record<string, string> = {
          '上涨行情': 'BULLISH', '看涨': 'BULLISH',
          '下跌行情': 'BEARISH', '看跌': 'BEARISH',
          '震荡行情': 'SIDEWAYS', '震荡': 'SIDEWAYS',
          'BULLISH': 'BULLISH', 'BEARISH': 'BEARISH', 'SIDEWAYS': 'SIDEWAYS',
        };
        const regimes = regimeMap[parsed.regime] ? [regimeMap[parsed.regime]] : ['SIDEWAYS'];
        
        // 判断方向
        const isLong = parsed.strategy.includes('超卖') || parsed.strategy.includes('下轨') || parsed.strategy.includes('急跌');
        
        // 使用策略自身的 symbol，如果没有则回退到全局配置
        const strategySymbol = strategy.symbol || config.symbol;
        
        // 从策略获取结构化因子，如果没有则从 params 构建
        let structuredFactors = strategy.structuredFactors || [];
        if (structuredFactors.length === 0 && strategy.params) {
          structuredFactors = Object.entries(strategy.params).map(([id, value]) => ({ id, value }));
        }
        
        // 从策略获取持仓周期，默认 10 分钟
        const holdBars = strategy.holdBars || 10;
        const holdingPeriodMap: Record<number, '5m' | '10m' | '30m'> = { 5: '5m', 10: '10m', 30: '30m' };
        const holdingPeriod = holdingPeriodMap[holdBars] || '10m';
        
        const res = await fetch(`${API_BASE}/api/strategies`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: strategySymbol,
            strategies: [{
              id: `mining_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
              name: parsed.strategy,
              description: strategy.composition,
              direction: isLong ? 'long' : 'short',
              holdingPeriod,  // 添加持仓周期
              sessions,
              regimes,
              historicalWinRate: Math.round(strategy.metrics.winRate),
              historicalTrades: strategy.metrics.signals,
              aiInstruction: strategy.lossPatternResult?.aiAnalysis,
              params: strategy.params,
              structuredFactors,
            }],
          }),
        });
        
        if (res.ok) successCount++;
        else failedCount++;
      } catch {
        failedCount++;
      }
    }
    
    setSelectedDeepSimStrategies(new Set());
    await loadRunningStrategies();
    showToast(`添加完成: 成功 ${successCount} 个${failedCount > 0 ? `, 失败 ${failedCount} 个` : ''}`);
  };
  
  // 点击策略时加载其回测结果
  const handleSelectDeepSimStrategy = (strategy: DeepSimStrategy) => {
    setSelectedDeepSimStrategy(strategy);
    // 如果策略已有回测结果，直接显示
    if (strategy.backtestResult) {
      setDeepSimResult(strategy.backtestResult);
      setSelectedDeepSimTrades(new Set());
      setDeepSimAiResults({});
    } else {
      setDeepSimResult(null);
    }
    // 加载失败特征分析
    if (strategy.lossPatternResult) {
      setLossPattern(strategy.lossPatternResult);
    } else {
      setLossPattern(null);
    }
  };
  
  // 运行深度模拟
  const handleDeepSimRun = async () => {
    if (!selectedDeepSimStrategy) return;
    
    setDeepSimLoading(true);
    setDeepSimResult(null);
    setSelectedDeepSimTrades(new Set());
    setDeepSimAiResults({});
    setLossPattern(null);  // 清空失败特征分析
    
    try {
      // 使用策略自身的 symbol 和 holdBars，如果没有则回退到默认值
      const res = await runDeepSim({
        symbol: selectedDeepSimStrategy.symbol || config.symbol,
        startDate: deepSimStartDate,
        endDate: deepSimEndDate,
        strategy: selectedDeepSimStrategy,
        holdBars: selectedDeepSimStrategy.holdBars || 10,  // 使用策略自身的持仓周期，默认10分钟
      });
      
      if (res.success && res.data) {
        setDeepSimResult(res.data);
        
        // 保存回测结果到策略
        const updatedStrategies = deepSimStrategies.map(s => 
          s.id === selectedDeepSimStrategy.id 
            ? { ...s, backtestResult: res.data, backtestAt: Date.now() }
            : s
        );
        setDeepSimStrategies(updatedStrategies);
        saveStrategiesToDB(updatedStrategies);
        
        // 更新当前选中的策略
        setSelectedDeepSimStrategy({
          ...selectedDeepSimStrategy,
          backtestResult: res.data,
          backtestAt: Date.now(),
        });
      } else {
        alert('回测失败: ' + (res.error || '未知错误'));
      }
    } catch (e) {
      console.error(e);
      alert('回测异常');
    } finally {
      setDeepSimLoading(false);
    }
  };
  
  // 切换深度模拟交易选中
  const toggleDeepSimTrade = (id: string) => {
    setSelectedDeepSimTrades(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  
  // 深度模拟全选/取消全选
  const toggleDeepSimSelectAll = () => {
    if (!deepSimResult) return;
    if (selectedDeepSimTrades.size === deepSimResult.trades.length) {
      setSelectedDeepSimTrades(new Set());
    } else {
      setSelectedDeepSimTrades(new Set(deepSimResult.trades.map(t => t.id)));
    }
  };
  
  // 深度模拟 AI 决策 - 需要先分析失败特征
  const handleDeepSimAIDecision = async (trade: DeepSimTrade) => {
    if (!selectedDeepSimStrategy || !deepSimResult) return;
    
    if (!lossPattern) {
      alert('请先点击"分析特征"按钮');
      return;
    }
    
    setDeepSimAiLoading(trade.id + '-decision');
    try {
      const res = await getAIDecision({
        trade,
        strategyId: selectedDeepSimStrategy.composition,
        strategyWinRate: deepSimResult.metrics.winRate,
        totalTrades: deepSimResult.metrics.total,
        lossPattern,
      });
      
      if (res.success && res.data) {
        setDeepSimAiResults(prev => ({
          ...prev,
          [trade.id]: { ...prev[trade.id], decision: res.data },
        }));
      }
    } catch (e) {
      console.error(e);
    } finally {
      setDeepSimAiLoading(null);
    }
  };
  
  // 深度模拟 AI 复盘
  const handleDeepSimAIReview = async (trade: DeepSimTrade) => {
    if (!selectedDeepSimStrategy || !deepSimResult) return;
    
    setDeepSimAiLoading(trade.id + '-review');
    try {
      const res = await getAIReview({
        trade,
        strategyId: selectedDeepSimStrategy.composition,
        strategyWinRate: deepSimResult.metrics.winRate,
      });
      
      if (res.success && res.data) {
        setDeepSimAiResults(prev => ({
          ...prev,
          [trade.id]: { ...prev[trade.id], review: res.data },
        }));
      }
    } catch (e) {
      console.error(e);
    } finally {
      setDeepSimAiLoading(null);
    }
  };
  
  // 分析失败特征 - AI决策的前置条件
  const handleAnalyzeLossPattern = async () => {
    if (!deepSimResult || deepSimResult.trades.length === 0) {
      alert('请先运行回测');
      return;
    }
    
    setLossPatternLoading(true);
    console.log('[handleAnalyzeLossPattern] 开始分析, trades:', deepSimResult.trades.length);
    try {
      const res = await analyzeLossPattern(
        deepSimResult.trades, 
        selectedDeepSimStrategy?.composition
      );
      console.log('[handleAnalyzeLossPattern] API 响应:', res);
      console.log('[handleAnalyzeLossPattern] res.data?.aiAnalysis:', res.data?.aiAnalysis);
      if (res.success && res.data) {
        console.log('[handleAnalyzeLossPattern] 调用 setLossPattern');
        setLossPattern(res.data);
        
        // 保存失败特征分析到策略
        if (selectedDeepSimStrategy) {
          const updatedStrategies = deepSimStrategies.map(s => 
            s.id === selectedDeepSimStrategy.id 
              ? { ...s, lossPatternResult: res.data }
              : s
          );
          setDeepSimStrategies(updatedStrategies);
          saveStrategiesToDB(updatedStrategies);
          
          // 更新当前选中的策略
          setSelectedDeepSimStrategy({
            ...selectedDeepSimStrategy,
            lossPatternResult: res.data,
          });
        }
      } else {
        alert('分析失败: ' + (res.error || '未知错误'));
      }
    } catch (e) {
      console.error(e);
      alert('分析异常');
    } finally {
      setLossPatternLoading(false);
    }
  };

  // 深度模拟批量 AI 决策 - 需要先分析失败特征
  const handleDeepSimBatchAIDecision = async () => {
    if (!selectedDeepSimStrategy || !deepSimResult) return;
    
    // 检查是否已分析失败特征
    if (!lossPattern) {
      alert('请先点击"分析特征"按钮分析失败特征');
      return;
    }
    
    const selected = deepSimResult.trades.filter(t => selectedDeepSimTrades.has(t.id));
    if (selected.length === 0) return;
    
    setDeepSimAiLoading('batch-decision');
    
    for (const trade of selected) {
      try {
        const res = await getAIDecision({
          trade,
          strategyId: selectedDeepSimStrategy.composition,
          strategyWinRate: deepSimResult.metrics.winRate,
          totalTrades: deepSimResult.metrics.total,
          lossPattern,  // 传入失败特征
        });
        
        if (res.success && res.data) {
          setDeepSimAiResults(prev => ({
            ...prev,
            [trade.id]: { ...prev[trade.id], decision: res.data },
          }));
        }
      } catch (e) {
        console.error(e);
      }
      await new Promise(r => setTimeout(r, 500));
    }
    
    setDeepSimAiLoading(null);
  };
  
  // 深度模拟批量 AI 复盘
  const handleDeepSimBatchAIReview = async () => {
    if (!selectedDeepSimStrategy || !deepSimResult) return;
    
    const selected = deepSimResult.trades.filter(t => selectedDeepSimTrades.has(t.id));
    if (selected.length === 0) return;
    
    setDeepSimAiLoading('batch-review');
    
    for (const trade of selected) {
      try {
        const res = await getAIReview({
          trade,
          strategyId: selectedDeepSimStrategy.composition,
          strategyWinRate: deepSimResult.metrics.winRate,
        });
        
        if (res.success && res.data) {
          setDeepSimAiResults(prev => ({
            ...prev,
            [trade.id]: { ...prev[trade.id], review: res.data },
          }));
        }
      } catch (e) {
        console.error(e);
      }
      await new Promise(r => setTimeout(r, 500));
    }
    
    setDeepSimAiLoading(null);
  };
  
  // 深度模拟保存到 LanceDB
  const handleDeepSimSaveToLance = async () => {
    if (!selectedDeepSimStrategy || !deepSimResult) return;
    
    const selected = deepSimResult.trades.filter(t => selectedDeepSimTrades.has(t.id));
    if (selected.length === 0) {
      alert('请先选择要保存的交易');
      return;
    }
    
    // 合并 AI 决策结果到交易数据中
    const tradesWithAI = selected.map(trade => {
      const aiResult = deepSimAiResults[trade.id];
      return {
        ...trade,
        aiDecision: aiResult?.decision,  // 包含 approved, confidence, reason
        aiReview: aiResult?.review,
      };
    });
    
    setDeepSimSaveLoading(true);
    try {
      const res = await saveToLance({
        trades: tradesWithAI,
        strategyId: selectedDeepSimStrategy.composition,
        duration: `${config.duration}m`,
      });
      
      if (res.success && res.data) {
        alert(`成功保存 ${res.data.saved} 笔交易到 LanceDB`);
      } else {
        alert('保存失败: ' + (res.error || '未知错误'));
      }
    } catch (e) {
      console.error(e);
      alert('保存异常');
    } finally {
      setDeepSimSaveLoading(false);
    }
  };
  
  // 保存当前策略+AI指令到策略库 + 后端运行中策略
  const handleSaveStrategyWithAI = async () => {
    if (!selectedDeepSimStrategy || !deepSimResult || !lossPattern?.aiAnalysis) {
      alert('请先运行回测并完成「分析特征」');
      return;
    }
    
    // 1. 保存到本地策略库
    let lib: DeepSimStrategy[] = [];
    try {
      const saved = localStorage.getItem(STRATEGY_LIB_KEY);
      if (saved) lib = JSON.parse(saved);
    } catch (e) {
      console.error('读取策略库失败:', e);
    }

    const existingIdx = lib.findIndex(s => s.composition === selectedDeepSimStrategy.composition && s.symbol === config.symbol);
    const item: DeepSimStrategy = {
      ...selectedDeepSimStrategy,
      symbol: config.symbol,  // 添加币种标记
      metrics: {
        winRate: deepSimResult.metrics.winRate,
        signals: deepSimResult.metrics.total,
        pnl: deepSimResult.metrics.pnl,
      },
      aiInstruction: {
        ...lossPattern.aiAnalysis,
        analyzedAt: Date.now(),
      },
    };

    if (existingIdx >= 0) lib[existingIdx] = { ...lib[existingIdx], ...item };
    else lib.push({ ...item, id: `${selectedDeepSimStrategy.composition}-${Date.now()}` });
    localStorage.setItem(STRATEGY_LIB_KEY, JSON.stringify(lib));
    
    // 2. 同时保存到后端运行中策略
    const parsed = parseComposition(selectedDeepSimStrategy.composition);
    
    // 解析时段
    const sessionMap: Record<string, string> = {
      '亚盘': 'asia', '欧盘': 'europe', '美盘': 'us', '晚盘': 'late',
    };
    const sessions = sessionMap[parsed.session] 
      ? [sessionMap[parsed.session]] 
      : ['asia', 'europe', 'us', 'late'];
    
    // 解析行情 - v4.0 只有3种 (支持中英文名称)
    const regimeMap: Record<string, string> = {
      '上涨行情': 'BULLISH',
      '看涨': 'BULLISH',
      '下跌行情': 'BEARISH',
      '看跌': 'BEARISH',
      '震荡行情': 'SIDEWAYS',
      '震荡': 'SIDEWAYS',
      'BULLISH': 'BULLISH',
      'BEARISH': 'BEARISH',
      'SIDEWAYS': 'SIDEWAYS',
    };
    const mappedRegime = regimeMap[parsed.regime];
    const regimes = mappedRegime ? [mappedRegime] : ['SIDEWAYS'];
    
    // 从回测结果中获取方向 (CALL -> long, PUT -> short)
    let direction: 'long' | 'short' = 'long';
    if (deepSimResult && deepSimResult.trades.length > 0) {
      const callCount = deepSimResult.trades.filter(t => t.direction === 'CALL').length;
      const putCount = deepSimResult.trades.filter(t => t.direction === 'PUT').length;
      direction = callCount >= putCount ? 'long' : 'short';
      console.log('[DEBUG] 保存策略方向:', { callCount, putCount, direction, trades: deepSimResult.trades.slice(0, 3) });
    } else {
      console.log('[DEBUG] 没有回测结果，默认方向: long');
    }
    
    try {
      // 构建 AI 指令
      const aiInstruction = lossPattern?.aiAnalysis ? {
        lossFeatures: lossPattern.aiAnalysis.lossFeatures || [],
        winFeatures: lossPattern.aiAnalysis.winFeatures || [],
        rejectConditions: lossPattern.aiAnalysis.rejectConditions || [],
        approveConditions: lossPattern.aiAnalysis.approveConditions || [],
        summary: lossPattern.aiAnalysis.summary || '',
        analyzedAt: Date.now(),
      } : null;
      
      // 从 selectedDeepSimStrategy 获取结构化因子
      // 如果没有 structuredFactors，从 params 构建
      let structuredFactors = (selectedDeepSimStrategy as any).structuredFactors || [];
      if (structuredFactors.length === 0 && selectedDeepSimStrategy.params) {
        structuredFactors = Object.entries(selectedDeepSimStrategy.params).map(([id, value]) => ({ id, value }));
      }
      
      const res = await fetch(`${API_BASE}/api/strategies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: config.symbol,
          strategies: [{
            id: `deepSim_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
            name: parsed.strategy,
            description: `${parsed.strategy} | ${parsed.regime} | ${parsed.session}`,
            direction,
            sessions,
            regimes,
            historicalWinRate: Math.round(deepSimResult.metrics.winRate),
            historicalTrades: deepSimResult.metrics.total,
            aiInstruction, // 传递 AI 指令
            params: selectedDeepSimStrategy.params, // 传递参数
            structuredFactors, // 传递结构化因子
          }],
        }),
      });
      
      const data = await res.json();
      if (data.success) {
        alert(`已保存到策略库 + 后端运行中\n\n切换到「运行中」标签查看`);
        // 刷新运行中策略列表
        if (deepSimListTab === 'running') {
          loadRunningStrategies();
        }
      } else {
        alert(`已保存到本地策略库\n\n后端保存失败: ${data.error}`);
      }
    } catch (e) {
      console.error('保存到后端失败:', e);
      alert('已保存到本地策略库\n\n后端保存失败，请检查网络');
    }
  };

  // 从策略库删除
  const removeFromStrategyLibrary = (id: string) => {
    const newList = strategyLibrary.filter(s => s.id !== id);
    setStrategyLibrary(newList);
    localStorage.setItem(STRATEGY_LIB_KEY, JSON.stringify(newList));
  };

  // 策略库：加入到深度模拟
  const addLibraryItemToDeepSim = async (item: DeepSimStrategy) => {
    // 从 IndexedDB 读取现有深度模拟列表
    let list: DeepSimStrategy[] = [];
    try {
      list = await getAllItems<DeepSimStrategy>(STORES.DEEP_SIM_STRATEGIES);
    } catch {}
    // 去重（按 composition）
    const exists = list.some(s => s.composition === item.composition);
    if (!exists) {
      const newItem = { ...item, id: `${item.composition}-${Date.now()}` };
      list.push(newItem);
      await saveStrategiesToDB(list);
      setDeepSimStrategies(list);
      showToast('已加入深度模拟');
    } else {
      showToast('深度模拟中已存在该策略', 'info');
    }
  };

  // 打开/保存 AI 指令编辑
  const openInstructionEditor = (s: DeepSimStrategy) => {
    setInstructionModalStrategy(s);
    setEditingInstruction(JSON.stringify(s.aiInstruction || { lossFeatures: [], winFeatures: [], rejectConditions: [], approveConditions: [], summary: '' }, null, 2));
  };
  const saveInstructionEditor = () => {
    if (!instructionModalStrategy) return;
    try {
      const obj = JSON.parse(editingInstruction);
      const newList = strategyLibrary.map(s => s.id === instructionModalStrategy.id ? { ...s, aiInstruction: { ...obj, analyzedAt: s.aiInstruction?.analyzedAt || Date.now() } } : s);
      setStrategyLibrary(newList);
      localStorage.setItem(STRATEGY_LIB_KEY, JSON.stringify(newList));
      setInstructionModalStrategy(null);
    } catch (e) {
      alert('JSON 格式有误，请检查');
    }
  };

  // ============ AI 模型配置函数 ============
  
  // 加载 AI 配置
  const loadAIConfig = async () => {
    setAiConfigLoading(true);
    try {
      const res = await getAIConfig();
      if (res.success && res.data) {
        setAiConfigState(res.data);
        // 设置决策模型
        setDecisionProvider(res.data.decision.provider);
        setDecisionModel(res.data.decision.model);
        // 设置分析模型
        setAnalysisProvider(res.data.analysis.provider);
        setAnalysisModel(res.data.analysis.model);
      }
    } catch (e) {
      console.error('加载AI配置失败:', e);
    } finally {
      setAiConfigLoading(false);
    }
  };
  
  // 保存 AI 配置
  const handleSaveAIConfig = async () => {
    setAiConfigLoading(true);
    try {
      const res = await setAIConfig({
        decision: { provider: decisionProvider, model: decisionModel },
        analysis: { provider: analysisProvider, model: analysisModel },
      });
      if (res.success) {
        showToast(`AI 配置已保存`);
        setShowAIConfigModal(false);
        // 重新加载配置
        loadAIConfig();
      } else {
        showToast(res.error || '保存失败', 'error');
      }
    } catch (e: any) {
      showToast(e.message || '保存失败', 'error');
    } finally {
      setAiConfigLoading(false);
    }
  };
  
  // 打开 AI 配置弹窗时加载配置
  useEffect(() => {
    if (showAIConfigModal) {
      loadAIConfig();
    }
  }, [showAIConfigModal]);
  
  // 切换决策提供商时重置模型
  useEffect(() => {
    if (aiConfig?.availableModels) {
      const models = aiConfig.availableModels[decisionProvider];
      if (models && models.length > 0 && !models.includes(decisionModel)) {
        setDecisionModel(models[0]);
      }
    }
  }, [decisionProvider, aiConfig]);
  
  // 切换分析提供商时重置模型
  useEffect(() => {
    if (aiConfig?.availableModels) {
      const models = aiConfig.availableModels[analysisProvider];
      if (models && models.length > 0 && !models.includes(analysisModel)) {
        setAnalysisModel(models[0]);
      }
    }
  }, [analysisProvider, aiConfig]);

  // 深度模拟统计
  const deepSimStats = useMemo(() => {
    if (!deepSimResult) return null;
    return {
      total: deepSimResult.metrics.total,
      wins: deepSimResult.metrics.wins,
      losses: deepSimResult.metrics.losses,
      winRate: deepSimResult.metrics.winRate,
      pnl: deepSimResult.metrics.pnl,
    };
  }, [deepSimResult]);
  // ============ 深度模拟函数结束 ============
  
  // 统计数据 - 仅用于智能挖掘结果
  const stats = useMemo(() => {
    if (mode === 'smart' && miningResults.length > 0) {
      return {
        bestWinRate: miningResults[0]?.metrics.winRate || 0,
        totalCombos: miningResults.length,
        above60: miningResults.filter(r => r.metrics.winRate >= 60).length,
      };
    }
    return null;
  }, [miningResults, mode]);

  // 运行智能挖掘
  const handleRun = async () => {
    setLoading(true);
    setMiningResults([]);
    
    try {
      // 智能挖掘模式 - 自动遍历所有因子 (v4.2 精细粒度)
      // v5.0 最佳实践: 只使用"企稳"和"回升/回落"版本的因子
      // 每个因子都同时满足: 1.达到阈值 2.开始反向 (比纯超买卖更可靠)
      const allFactors = [
        // ========== RSI类 - 只用企稳版本 ==========
        // RSI企稳 (达到阈值 + 开始回升/回落)
        { id: 'RSI_OVERSOLD_STABLE', params: { start: 25, end: 35, step: 1 } },
        { id: 'RSI_OVERBOUGHT_STABLE', params: { start: 65, end: 75, step: 1 } },
        // RSI回升/回落确认 (逆势: 从极端区穿越阈值)
        { id: 'RSI_REVERSAL_UP', params: { start: 25, end: 35, step: 1 } },
        { id: 'RSI_REVERSAL_DOWN', params: { start: 65, end: 75, step: 1 } },
        // RSI顺势 (顺势: RSI在中位上/下方且继续移动)
        { id: 'RSI_TREND_LONG', params: { start: 60, end: 70, step: 1 } },
        { id: 'RSI_TREND_SHORT', params: { start: 30, end: 40, step: 1 } },
        // ========== 动量类 ==========
        // 动量减缓 (逆势: 极端动量 + 开始减弱)
        { id: 'MOM_DUMP_SLOWING', params: { start: 0.2, end: 0.5, step: 0.05 } },
        { id: 'MOM_PUMP_SLOWING', params: { start: 0.2, end: 0.5, step: 0.05 } },
        // 动量顺势 (顺势: 动量加速 + 继续跟随)
        { id: 'MOM_TREND_LONG', params: { start: 0.1, end: 0.3, step: 0.02 } },
        { id: 'MOM_TREND_SHORT', params: { start: 0.1, end: 0.3, step: 0.02 } },
        // ========== 布林带类 ==========
        // BB企稳 (逆势: 突破轨道 + 开始回归)
        { id: 'BB_LOWER_STABLE', params: { start: 0, end: 0, step: 1 } },
        { id: 'BB_UPPER_STABLE', params: { start: 0, end: 0, step: 1 } },
        // BB回升/回落确认 (逆势: 从轨道外穿越回轨道内)
        { id: 'BB_LOWER_REVERSAL', params: { start: 0, end: 0, step: 1 } },
        { id: 'BB_UPPER_REVERSAL', params: { start: 0, end: 0, step: 1 } },
        // BB中轨反弹 (顺势: 回踌中轨后继续原方向)
        { id: 'BB_MID_BOUNCE_LONG', params: { start: 0, end: 0, step: 1 } },
        { id: 'BB_MID_BOUNCE_SHORT', params: { start: 0, end: 0, step: 1 } },
        // ========== 插针类 (step=0.1) ==========
        { id: 'PIN_LONG', params: { start: 1.5, end: 3.0, step: 0.1 } },
        { id: 'PIN_SHORT', params: { start: 1.5, end: 3.0, step: 0.1 } },
        // ========== K线形态类 ==========
        { id: 'DOJI', params: { start: 0.05, end: 0.15, step: 0.02 } },
        { id: 'HAMMER', params: { start: 1.5, end: 3.0, step: 0.1 } },
        // ========== 连续涨跌类 ==========
        { id: 'CONSECUTIVE_UP', params: { start: 3, end: 5, step: 1 } },
        { id: 'CONSECUTIVE_DOWN', params: { start: 3, end: 5, step: 1 } },
        // ========== RSI背离类 ==========
        { id: 'RSI_BULL_DIV', params: { start: 8, end: 14, step: 1 } },
        { id: 'RSI_BEAR_DIV', params: { start: 8, end: 14, step: 1 } },
        // ========== 支撑压力类 ==========
        { id: 'NEAR_HIGH', params: { start: 0.2, end: 0.5, step: 0.05 } },
        { id: 'NEAR_LOW', params: { start: 0.2, end: 0.5, step: 0.05 } },
        // ========== Stochastic类 ==========
        // Stoch企稳 (逆势: 超买卖 + 开始反向)
        { id: 'STOCH_OVERSOLD_STABLE', params: { start: 15, end: 25, step: 1 } },
        { id: 'STOCH_OVERBOUGHT_STABLE', params: { start: 75, end: 85, step: 1 } },
        // Stoch回升/回落确认 (逆势: 从极端区穿越阈值)
        { id: 'STOCH_REVERSAL_UP', params: { start: 15, end: 25, step: 1 } },
        { id: 'STOCH_REVERSAL_DOWN', params: { start: 75, end: 85, step: 1 } },
        // Stoch顺势 (顺势: 中位以上/以下且金叉/死叉)
        { id: 'STOCH_TREND_LONG', params: { start: 55, end: 70, step: 1 } },
        { id: 'STOCH_TREND_SHORT', params: { start: 30, end: 45, step: 1 } },
        // ========== MACD背离类 ==========
        { id: 'MACD_BULL_DIV', params: { start: 8, end: 14, step: 1 } },
        { id: 'MACD_BEAR_DIV', params: { start: 8, end: 14, step: 1 } },
        // ========== MA/EMA交叉类 ==========
        { id: 'MA_CROSS_UP', params: { start: 0, end: 0, step: 1 } },
        { id: 'MA_CROSS_DOWN', params: { start: 0, end: 0, step: 1 } },
        // EMA突破 (顺势: 价格突破EMA)
        { id: 'EMA_BREAKOUT_LONG', params: { start: 0, end: 0, step: 1 } },
        { id: 'EMA_BREAKOUT_SHORT', params: { start: 0, end: 0, step: 1 } },
        // ========== Z-Score均值回归类 - 只用企稳版本 ==========
        // Z-Score企稳 (过高/过低 + 开始回归)
        { id: 'ZSCORE_LOW_STABLE', params: { start: 1.5, end: 2.5, step: 0.1 } },
        { id: 'ZSCORE_HIGH_STABLE', params: { start: 1.5, end: 2.5, step: 0.1 } },
        // Z-Score回升/回落确认 (从极端区穿越阈值)
        { id: 'ZSCORE_REVERSAL_UP', params: { start: 1.5, end: 2.5, step: 0.1 } },
        { id: 'ZSCORE_REVERSAL_DOWN', params: { start: 1.5, end: 2.5, step: 0.1 } },
        // ========== 可选过滤因子 ==========
        { id: 'ATR_HIGH', params: { start: 1.2, end: 1.8, step: 0.1 } },
        { id: 'ATR_LOW', params: { start: 0.5, end: 0.8, step: 0.05 } },
        { id: 'EMA_ABOVE', params: { start: 0, end: 0, step: 1 } },
        { id: 'EMA_BELOW', params: { start: 0, end: 0, step: 1 } },
        { id: 'VOL_SPIKE', params: { start: 1.5, end: 2.5, step: 0.1 } },
        { id: 'VOL_SHRINK', params: { start: 0.4, end: 0.6, step: 0.05 } },
        { id: 'BB_SQUEEZE', params: { start: 1.5, end: 2.5, step: 0.1 } },
        // 极端行情过滤
        { id: 'NOT_IN_DUMP', params: { start: 0.3, end: 0.6, step: 0.05 } },
        { id: 'NOT_IN_PUMP', params: { start: 0.3, end: 0.6, step: 0.05 } },
        // ========== CCI类 - 只用企稳版本 ==========
        // CCI企稳 (超买卖 + 开始反向)
        { id: 'CCI_OVERSOLD_STABLE', params: { start: 100, end: 150, step: 5 } },
        { id: 'CCI_OVERBOUGHT_STABLE', params: { start: 100, end: 150, step: 5 } },
        // CCI回升/回落确认 (从极端区穿越阈值)
        { id: 'CCI_REVERSAL_UP', params: { start: 100, end: 150, step: 5 } },
        { id: 'CCI_REVERSAL_DOWN', params: { start: 100, end: 150, step: 5 } },
        // ========== ADX类 (step=1) ==========
        { id: 'ADX_STRONG_TREND', params: { start: 20, end: 30, step: 1 } },
        { id: 'ADX_WEAK_TREND', params: { start: 15, end: 25, step: 1 } },
        // ========== 突破类 (顺势) ==========
        { id: 'BREAKOUT_HIGH', params: { start: 10, end: 30, step: 5 } },
        { id: 'BREAKOUT_LOW', params: { start: 10, end: 30, step: 5 } },
        // ========== Parabolic SAR类 ==========
        { id: 'PSAR_FLIP_BULL', params: { start: 0, end: 0, step: 1 } },
        { id: 'PSAR_FLIP_BEAR', params: { start: 0, end: 0, step: 1 } },
        { id: 'PSAR_BULLISH', params: { start: 0, end: 0, step: 1 } },
        { id: 'PSAR_BEARISH', params: { start: 0, end: 0, step: 1 } },
        // ========== Williams %R类 - 只用企稳版本 ==========
        // Williams %R企稳 (超买卖 + 开始反向)
        { id: 'WILLR_OVERSOLD_STABLE', params: { start: 10, end: 25, step: 1 } },
        { id: 'WILLR_OVERBOUGHT_STABLE', params: { start: 10, end: 25, step: 1 } },
        // Williams %R回升/回落确认 (从极端区穿越阈值)
        { id: 'WILLR_REVERSAL_UP', params: { start: 10, end: 25, step: 1 } },
        { id: 'WILLR_REVERSAL_DOWN', params: { start: 10, end: 25, step: 1 } },
        // ========== OBV背离类 ==========
        { id: 'OBV_BULL_DIV', params: { start: 8, end: 14, step: 1 } },
        { id: 'OBV_BEAR_DIV', params: { start: 8, end: 14, step: 1 } },
        // ========== VWAP类 ==========
        { id: 'VWAP_CROSS_UP', params: { start: 0, end: 0, step: 1 } },
        { id: 'VWAP_CROSS_DOWN', params: { start: 0, end: 0, step: 1 } },
        { id: 'VWAP_ABOVE', params: { start: 0, end: 0, step: 1 } },
        { id: 'VWAP_BELOW', params: { start: 0, end: 0, step: 1 } },
        // ========== 吞没形态类 ==========
        { id: 'ENGULF_BULL', params: { start: 0, end: 0, step: 1 } },
        { id: 'ENGULF_BEAR', params: { start: 0, end: 0, step: 1 } },
        // ========== Fibonacci类 (step=5) ==========
        { id: 'FIB_382_SUPPORT', params: { start: 30, end: 60, step: 5 } },
        { id: 'FIB_618_SUPPORT', params: { start: 30, end: 60, step: 5 } },
        { id: 'FIB_382_RESIST', params: { start: 30, end: 60, step: 5 } },
        { id: 'FIB_618_RESIST', params: { start: 30, end: 60, step: 5 } },
      ];
      
      const res = await runFactorMining({
        symbol: config.symbol,
        days: config.days,
        startDate: smartMiningStartDate,
        endDate: smartMiningEndDate,
        holdBars: config.duration,  // 传递当前选择的持仓周期
        factors: allFactors,
        target: {
          minWinRate: smartConfig.minWinRate,
          minSignals: smartConfig.minSignals,
        },
      });
      
      if (res.success && res.data) {
        // DEBUG: 检查后端返回的 holdBars
        console.log('[handleRun] 挖掘结果第一条:', {
          holdBars: res.data[0]?.holdBars,
          composition: res.data[0]?.composition?.slice(0, 40),
          requestHoldBars: config.duration,
        });
        setMiningResults(res.data);
      } else {
        alert('挖掘失败: ' + (res.error || '未知错误'));
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  // 获取因子数量 - 优先使用后端返回的 factorCount
  // 如果后端没有返回，则回退到解析策略名称
  const getFactorCount = (result: MiningResult): number => {
    // 后端返回了 factorCount，直接使用
    if (result.factorCount !== undefined) {
      return result.factorCount;
    }
    // 回退逻辑 - 基于策略名称解析
    const parts = result.composition.split(' | ');
    const strategyPart = parts[0] || '';
    return strategyPart.split(' + ').length;
  };
  
  // 解析策略组合字符串
  const parseComposition = (composition: string) => {
    const parts = composition.split(' | ');
    return {
      strategy: parts[0] || '',
      regime: parts[1] || '',
      session: parts[2] || '',
    };
  };
  
  // 计算已添加到深度模拟的策略集合
  const addedToDeepSimSet = useMemo(() => {
    return new Set(deepSimStrategies.map(s => s.composition));
  }, [deepSimStrategies]);
  
  // 计算策略相似度 (Jaccard + 参数距离)
  const calculateSimilarity = (comp1: string, comp2: string): number => {
    const parse1 = parseComposition(comp1);
    const parse2 = parseComposition(comp2);
    
    // 不同行情/时段的策略相似度低
    if (parse1.regime !== parse2.regime || parse1.session !== parse2.session) {
      return 0.3; // 基础相似度，不算重复
    }
    
    // 提取因子
    const factors1 = parse1.strategy.split(' + ').map(f => f.trim().toLowerCase());
    const factors2 = parse2.strategy.split(' + ').map(f => f.trim().toLowerCase());
    
    // Jaccard 相似度
    const set1 = new Set(factors1);
    const set2 = new Set(factors2);
    const intersection = [...set1].filter(f => set2.has(f)).length;
    const union = new Set([...set1, ...set2]).size;
    const jaccard = union > 0 ? intersection / union : 0;
    
    // 如果因子完全相同，相似度 100%
    if (jaccard === 1) return 1;
    
    // 返回加权相似度 (同行情时段贡献 30%，因子重叠贡献 70%)
    return 0.3 + jaccard * 0.7;
  };
  
  // 检查策略是否与已有策略过于相似
  const checkSimilarity = (composition: string): { isSimilar: boolean; similarTo?: string; similarity: number } => {
    let maxSimilarity = 0;
    let mostSimilarTo = '';
    
    for (const existing of deepSimStrategies) {
      if (existing.composition === composition) continue; // 完全相同跳过
      const sim = calculateSimilarity(composition, existing.composition);
      if (sim > maxSimilarity) {
        maxSimilarity = sim;
        mostSimilarTo = existing.composition;
      }
    }
    
    return {
      isSimilar: maxSimilarity >= 0.8,
      similarTo: mostSimilarTo,
      similarity: maxSimilarity,
    };
  };

  // 筛选后的结果
  const filteredMiningResults = useMemo(() => {
    let results = miningResults;
    
    // 默认过滤掉单因子策略，只显示双因子和三因子
    results = results.filter(r => {
      const count = getFactorCount(r);
      return count >= 2;  // 只显示2因子及以上
    });
    
    // 因子数量筛选 - 使用后端返回的 factorCount
    if (factorCountFilter !== null) {
      results = results.filter(r => getFactorCount(r) === factorCountFilter);
    }
    
    // 行情筛选 - 优先使用后端返回的 regime 字段（英文）
    if (regimeFilter) {
      results = results.filter(r => {
        // 后端返回的 regime 是英文 (BULLISH/BEARISH/SIDEWAYS)
        if (r.regime) {
          return r.regime === regimeFilter;
        }
        // 回退逻辑 - 从 composition 解析中文行情名称，转换为英文
        const regimeFromComp = parseComposition(r.composition).regime;
        const regimeMap: Record<string, string> = {
          '上涨行情': 'BULLISH', '看涨': 'BULLISH', 'BULLISH': 'BULLISH',
          '下跌行情': 'BEARISH', '看跌': 'BEARISH', 'BEARISH': 'BEARISH',
          '震荡行情': 'SIDEWAYS', '震荡': 'SIDEWAYS', 'SIDEWAYS': 'SIDEWAYS',
        };
        return regimeMap[regimeFromComp] === regimeFilter;
      });
    }
    
    // 时段筛选
    if (sessionFilter) {
      results = results.filter(r => parseComposition(r.composition).session === sessionFilter);
    }
    
    // 排序
    results = [...results].sort((a, b) => {
      let aVal = 0, bVal = 0;
      if (sortField === 'winRate') {
        aVal = a.metrics.winRate;
        bVal = b.metrics.winRate;
      } else if (sortField === 'signals') {
        aVal = a.metrics.signals;
        bVal = b.metrics.signals;
      } else if (sortField === 'pnl') {
        aVal = a.metrics.pnl;
        bVal = b.metrics.pnl;
      } else if (sortField === 'quality') {
        aVal = a.quality?.qualityScore || 0;
        bVal = b.quality?.qualityScore || 0;
      }
      return sortOrder === 'desc' ? bVal - aVal : aVal - bVal;
    });
    
    return results;
  }, [miningResults, factorCountFilter, regimeFilter, sessionFilter, sortField, sortOrder]);
  
  // 切换策略选中
  const toggleSelectStrategy = (composition: string) => {
    setSelectedStrategies(prev => {
      const next = new Set(prev);
      if (next.has(composition)) next.delete(composition);
      else next.add(composition);
      return next;
    });
  };
  
  // 全选/取消全选
  const toggleSelectAll = () => {
    if (selectedStrategies.size === filteredMiningResults.length) {
      setSelectedStrategies(new Set());
    } else {
      setSelectedStrategies(new Set(filteredMiningResults.map(r => r.composition)));
    }
  };
  
  // 排序切换
  const handleSort = (field: 'winRate' | 'signals' | 'pnl' | 'quality') => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'desc' ? 'asc' : 'desc');
    } else {
      setSortField(field);
      setSortOrder('desc');
    }
  };
  
  // 添加到策略 (保存到后端，显示在运行中 tab)
  const handleAddToStrategy = async () => {
    const selected = Array.from(selectedStrategies);
    if (selected.length === 0) return;
    
    // 获取选中的策略详情
    const strategiesToAdd = filteredMiningResults
      .filter(r => selectedStrategies.has(r.composition))
      .map(r => {
        const parsed = parseComposition(r.composition);
        // 生成唯一ID
        const id = `mining_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
        
        // 从交易记录中获取方向 (CALL -> long, PUT -> short)
        let direction: 'long' | 'short' = 'long';
        if (r.trades && r.trades.length > 0) {
          const callCount = r.trades.filter(t => t.direction === 'CALL').length;
          const putCount = r.trades.filter(t => t.direction === 'PUT').length;
          direction = callCount >= putCount ? 'long' : 'short';
        }
        
        // 解析时段
        const sessionMap: Record<string, string> = {
          '亚盘': 'asia',
          '欧盘': 'europe', 
          '美盘': 'us',
          '晚盘': 'late',
        };
        const sessions = sessionMap[parsed.session] 
          ? [sessionMap[parsed.session]] 
          : ['asia', 'europe', 'us', 'late'];
        
        // 解析行情 - v4.0 只有3种 (支持中英文名称)
        const regimeMap: Record<string, string> = {
          '上涨行情': 'BULLISH',
          '看涨': 'BULLISH',
          '下跌行情': 'BEARISH',
          '看跌': 'BEARISH',
          '震荡行情': 'SIDEWAYS',
          '震荡': 'SIDEWAYS',
          'BULLISH': 'BULLISH',
          'BEARISH': 'BEARISH',
          'SIDEWAYS': 'SIDEWAYS',
        };
        const mappedRegime = regimeMap[parsed.regime];
        const regimes = mappedRegime ? [mappedRegime] : ['SIDEWAYS'];
        
        // 根据 holdBars 计算 holdingPeriod
        const holdBars = r.holdBars || config.duration;
        const holdingPeriodMap: Record<number, '5m' | '10m' | '30m'> = {
          5: '5m',
          10: '10m',
          30: '30m',
        };
        const holdingPeriod = holdingPeriodMap[holdBars] || '10m';
        
        // DEBUG: 打印 holdBars 来源
        console.log('[handleAddToStrategy] holdBars来源:', {
          'r.holdBars': r.holdBars,
          'config.duration': config.duration,
          '最终holdBars': holdBars,
          'holdingPeriod': holdingPeriod,
          'name': parsed.strategy.slice(0, 30),
        });
        
        return {
          id,
          name: parsed.strategy,
          description: `${parsed.strategy} | ${parsed.regime} | ${parsed.session}`,
          direction,
          holdingPeriod,  // 传递持仓周期
          sessions,
          regimes,
          historicalWinRate: Math.round(r.metrics.winRate),
          historicalTrades: r.metrics.signals,
          factors: r.composition.split(' + '),
          params: r.params,
          structuredFactors: r.structuredFactors || [],  // 传递结构化因子
        };
      });
    
    try {
      // 调用后端 API
      const res = await fetch(`${API_BASE}/api/strategies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: config.symbol,
          strategies: strategiesToAdd,
        }),
      });
      
      const data = await res.json();
      
      if (data.success) {
        alert(`已添加 ${data.data.added} 个策略到运行中\n\n切换到「运行中」标签查看`);
        setSelectedStrategies(new Set());
        
        // 如果当前在深度模拟模式，刷新运行中策略列表
        if (mode === 'deepSim' && deepSimListTab === 'running') {
          loadRunningStrategies();
        }
      } else {
        alert(`添加失败: ${data.error}`);
      }
    } catch (e) {
      console.error('添加策略失败:', e);
      alert('添加策略失败，请检查网络连接');
    }
  };
  
  // 添加到深度模拟 (使用 IndexedDB)
  const handleAddToDeepSim = async () => {
    // 解析行情和时段的映射
    const regimeMap: Record<string, string> = {
      '上涨行情': 'BULLISH', '看涨': 'BULLISH',
      '下跌行情': 'BEARISH', '看跌': 'BEARISH',
      '震荡行情': 'SIDEWAYS', '震荡': 'SIDEWAYS',
      'BULLISH': 'BULLISH', 'BEARISH': 'BEARISH', 'SIDEWAYS': 'SIDEWAYS',
    };
    const sessionMap: Record<string, string> = {
      '亚盘': 'asia', '欧盘': 'europe', '美盘': 'us', '晚盘': 'late',
    };
    
    // 获取选中的策略详情
    const strategiesToAdd = filteredMiningResults
      .filter(r => selectedStrategies.has(r.composition))
      .map(r => {
        const parsed = parseComposition(r.composition);
        // 解析行情为数组
        const mappedRegime = regimeMap[parsed.regime];
        const regimes = mappedRegime ? [mappedRegime] : ['SIDEWAYS'];
        // 解析时段为数组
        const mappedSession = sessionMap[parsed.session];
        const sessions = mappedSession ? [mappedSession] : ['asia', 'europe', 'us', 'late'];
        // 判断方向
        let direction: 'long' | 'short' = 'long';
        if (r.trades && r.trades.length > 0) {
          const callCount = r.trades.filter(t => t.direction === 'CALL').length;
          const putCount = r.trades.filter(t => t.direction === 'PUT').length;
          direction = callCount >= putCount ? 'long' : 'short';
        }
        
        return {
          id: `${r.composition}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
          composition: r.composition,
          symbol: config.symbol,
          direction,
          holdBars: r.holdBars || config.duration,  // 优先用挖掘结果的持仓周期，否则用当前配置
          params: r.params,
          paramsDesc: r.paramsDesc,
          factorCount: r.factorCount,
          structuredFactors: r.structuredFactors || [],
          regime: r.regime,     // 保留旧版字段兼容
          session: r.session,   // 保留旧版字段兼容
          regimes,              // 新版复数字段 - 用于回测过滤
          sessions,             // 新版复数字段 - 用于回测过滤
          metrics: {
            winRate: r.metrics.winRate,
            signals: r.metrics.signals,
            pnl: r.metrics.pnl,
          },
        };
      });
    
    // 从 IndexedDB 或当前状态读取现有列表
    const existingList = deepSimStrategies;
    
    // 去重 (根据 composition)
    const existingCompositions = new Set(existingList.map(s => s.composition));
    const newStrategies = strategiesToAdd.filter(s => !existingCompositions.has(s.composition));
    
    if (newStrategies.length === 0) {
      showToast('所有选中的策略已存在于深度模拟列表中', 'info');
      return;
    }
    
    // 检查相似度
    const similarWarnings: string[] = [];
    for (const strategy of newStrategies) {
      // 检查与现有策略的相似度
      for (const existing of existingList) {
        const sim = calculateSimilarity(strategy.composition, existing.composition);
        if (sim >= 0.8) {
          const { strategy: newName } = parseComposition(strategy.composition);
          const { strategy: existName } = parseComposition(existing.composition);
          similarWarnings.push(`「${newName.slice(0, 20)}」与已有「${existName.slice(0, 20)}」相似度 ${Math.round(sim * 100)}%`);
          break; // 每个新策略只警告一次
        }
      }
    }
    
    // 如果有相似策略，确认是否继续
    if (similarWarnings.length > 0) {
      const shouldContinue = confirm(
        `发现 ${similarWarnings.length} 个相似策略:\n\n${similarWarnings.slice(0, 5).join('\n')}${similarWarnings.length > 5 ? `\n...等${similarWarnings.length}个` : ''}\n\n相似策略可能导致重复风险暂露。\n确定要添加吗？`
      );
      if (!shouldContinue) return;
    }
    
    // 添加新策略到列表
    const updatedList = [...existingList, ...newStrategies];
    
    // DEBUG: 打印保存的策略
    console.log('[handleAddToDeepSim] 保存策略:', {
      currentSymbol: config.symbol,
      configDuration: config.duration,
      newStrategies: newStrategies.map(s => ({ 
        id: s.id.slice(0, 30), 
        symbol: s.symbol, 
        holdBars: s.holdBars,
        composition: s.composition.slice(0, 40) 
      })),
    });
    
    // 保存到 IndexedDB
    await saveStrategiesToDB(updatedList);
    
    // 更新本地状态
    setDeepSimStrategies(updatedList);
    
    showToast(`已添加 ${newStrategies.length} 个策略到深度模拟 (${config.symbol})`);
    setSelectedStrategies(new Set());
  };

  // v4.0 行情配置 - 只有3种
  const regimeConfig: Record<string, { label: string; color: string; bg: string }> = {
    'BULLISH': { label: '上涨', color: 'text-bull', bg: 'bg-bull/10' },
    'BEARISH': { label: '下跌', color: 'text-bear', bg: 'bg-bear/10' },
    'SIDEWAYS': { label: '震荡', color: 'text-neutral', bg: 'bg-neutral/10' },
  };
  
  // 时段配置 (参考 SignalHistoryTable)
  const sessionConfig: Record<string, { label: string; color: string; bg: string }> = {
    '亚盘': { label: '亚盘', color: 'text-yellow-500', bg: 'bg-yellow-500/10' },
    '欧盘': { label: '欧盘', color: 'text-blue-400', bg: 'bg-blue-400/10' },
    '美盘': { label: '美盘', color: 'text-purple-400', bg: 'bg-purple-400/10' },
    '晚盘': { label: '晚盘', color: 'text-emerald-400', bg: 'bg-emerald-400/10' },
  };
  
  // 排序图标
  const SortIcon = ({ field }: { field: 'winRate' | 'signals' | 'pnl' | 'quality' }) => {
    if (sortField !== field) return <span className="text-muted-foreground/30 ml-1">⇕</span>;
    return <span className="text-accent ml-1">{sortOrder === 'desc' ? '↓' : '↑'}</span>;
  };

  // 渲染结果表格 (智能挖掘模式)
  const renderMiningResults = () => {
    if (miningResults.length === 0) {
      return (
        <div className="flex-1 flex items-center justify-center text-muted-foreground">
          <div className="text-center">
            <p className="mb-2">设置目标胜率和信号数后，点击「智能挖掘」</p>
            <p className="text-xs text-muted-foreground/70">系统将自动测试所有 行情×时段 组合，保留最佳</p>
          </div>
        </div>
      );
    }
    
    // 统计各因子数量 - 基于默认过滤后的数据（已排除单因子）
    // 先获取默认过滤后的结果（count >= 2）
    const defaultFilteredResults = miningResults.filter(r => getFactorCount(r) >= 2);
    const countByFactors: Record<number, number> = {};
    defaultFilteredResults.forEach(r => {
      const n = getFactorCount(r); // 传入整个 result 对象
      countByFactors[n] = (countByFactors[n] || 0) + 1;
    });
    
    // 统计行情分布
    const regimeOptions = Array.from(new Set(miningResults.map(r => parseComposition(r.composition).regime)));
    // 统计时段分布
    const sessionOptions = Array.from(new Set(miningResults.map(r => parseComposition(r.composition).session)));
    
    const allSelected = selectedStrategies.size === filteredMiningResults.length && filteredMiningResults.length > 0;
    
    return (
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* 操作栏 - 选中后显示 */}
        {selectedStrategies.size > 0 && (
          <div className="px-4 py-2 bg-accent/10 border-b border-accent/30 flex items-center gap-3">
            <span className="text-sm text-accent font-medium">
              已选中 {selectedStrategies.size} 个策略
            </span>
            <button
              onClick={handleAddToDeepSim}
              className="px-3 py-1 bg-bull text-white text-sm rounded-md hover:bg-bull/90 transition-colors"
            >
添加到深度模拟
            </button>
            <button
              onClick={handleAddToStrategy}
              className="px-3 py-1 bg-accent text-white text-sm rounded-md hover:bg-accent/90 transition-colors"
            >
添加到策略
            </button>
            <button
              onClick={() => setSelectedStrategies(new Set())}
              className="px-3 py-1 bg-muted text-muted-foreground text-sm rounded-md hover:bg-muted/80 transition-colors"
            >
              取消选择
            </button>
          </div>
        )}
        
        {/* 筛选栏 */}
        <div className="px-4 py-2 border-b border-border/50 flex flex-wrap items-center gap-3 text-sm">
          {/* 因子数筛选 */}
          <span className="text-muted-foreground">因子:</span>
          <button
            onClick={() => setFactorCountFilter(null)}
            className={clsx(
              "px-2 py-0.5 rounded transition-all",
              factorCountFilter === null ? "bg-accent text-white" : "bg-muted hover:bg-muted/80"
            )}
          >
            全部 ({defaultFilteredResults.length})
          </button>
          {/* 只显示2因子和3因子，不显示单因子 */}
          {[2, 3].map(n => countByFactors[n] ? (
            <button
              key={n}
              onClick={() => setFactorCountFilter(n)}
              className={clsx(
                "px-2 py-0.5 rounded transition-all",
                factorCountFilter === n ? "bg-accent text-white" : "bg-muted hover:bg-muted/80"
              )}
            >
                {n === 2 ? '双' : '三'}因子 ({countByFactors[n]})
            </button>
          ) : null)}
          
          <div className="h-4 w-px bg-border" />
          
          {/* 行情筛选 */}
          <span className="text-muted-foreground">行情:</span>
          <button
            onClick={() => setRegimeFilter(null)}
            className={clsx(
              "px-2 py-0.5 rounded transition-all",
              regimeFilter === null ? "bg-accent text-white" : "bg-muted hover:bg-muted/80"
            )}
          >
            全部
          </button>
          {regimeOptions.map(regime => {
            const conf = regimeConfig[regime] || { label: regime, color: 'text-muted-foreground', bg: 'bg-muted' };
            return (
              <button
                key={regime}
                onClick={() => setRegimeFilter(regimeFilter === regime ? null : regime)}
                className={clsx(
                  "px-2 py-0.5 rounded transition-all",
                  conf.bg, conf.color,
                  regimeFilter === regime && "ring-1 ring-current"
                )}
              >
                {conf.label}
              </button>
            );
          })}
          
          <div className="h-4 w-px bg-border" />
          
          {/* 时段筛选 */}
          <span className="text-muted-foreground">时段:</span>
          <button
            onClick={() => setSessionFilter(null)}
            className={clsx(
              "px-2 py-0.5 rounded transition-all",
              sessionFilter === null ? "bg-accent text-white" : "bg-muted hover:bg-muted/80"
            )}
          >
            全部
          </button>
          {sessionOptions.map(session => {
            const conf = sessionConfig[session] || { label: session, color: 'text-muted-foreground', bg: 'bg-muted' };
            return (
              <button
                key={session}
                onClick={() => setSessionFilter(sessionFilter === session ? null : session)}
                className={clsx(
                  "px-2 py-0.5 rounded transition-all",
                  sessionFilter === session ? clsx(conf.bg, conf.color, "ring-1 ring-current") : "bg-muted hover:bg-muted/80"
                )}
              >
                {conf.label}
              </button>
            );
          })}
        </div>
        
        {/* 表格 */}
        <div className="flex-1 overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-card border-b border-border z-10">
              <tr>
                <th className="w-10 p-2">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleSelectAll}
                    className="accent-accent cursor-pointer"
                  />
                </th>
                <th className="text-left p-2 font-medium">策略</th>
                <th className="text-left p-2 font-medium">行情</th>
                <th className="text-left p-2 font-medium">时段</th>
                <th className="text-center p-2 font-medium">周期</th>
                <th 
                  className="text-right p-2 font-medium cursor-pointer hover:text-accent transition-colors select-none"
                  onClick={() => handleSort('winRate')}
                >
                  胜率 <SortIcon field="winRate" />
                </th>
                <th 
                  className="text-right p-2 font-medium cursor-pointer hover:text-accent transition-colors select-none"
                  onClick={() => handleSort('signals')}
                >
                  信号数 <SortIcon field="signals" />
                </th>
                <th 
                  className="text-right p-2 font-medium cursor-pointer hover:text-accent transition-colors select-none"
                  onClick={() => handleSort('pnl')}
                  title="二元期权模拟盈亏，赢+0.8单位，输-1单位"
                >
                  模拟盈亏 <SortIcon field="pnl" />
                </th>
                <th 
                  className="text-center p-2 font-medium cursor-pointer hover:text-accent transition-colors select-none"
                  title="策略质量评分: 考量时间分布、稳定性、样本量。越高越好，>70优质，<50可疑"
                  onClick={() => handleSort('quality')}
                >
                  质量 <SortIcon field="quality" />
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredMiningResults.map((r, i) => {
                const isSelected = selectedStrategies.has(r.composition);
                const isExpanded = expandedStrategy === r.composition;
                const isAdded = addedToDeepSimSet.has(r.composition);
                const { strategy, regime, session } = parseComposition(r.composition);
                const regimeConf = regimeConfig[regime] || { label: regime, color: 'text-muted-foreground', bg: 'bg-muted' };
                const sessionConf = sessionConfig[session] || { label: session, color: 'text-muted-foreground', bg: 'bg-muted' };
                
                return (
                  <React.Fragment key={`row-${i}`}>
                    <tr className={clsx(
                      "border-b border-border/50 hover:bg-muted/30 transition-colors",
                      isSelected && "bg-accent/10",
                      isExpanded && "bg-accent/5",
                      isAdded && "bg-bull/5"
                    )}>
                      <td className="p-2 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectStrategy(r.composition)}
                          className="accent-accent cursor-pointer"
                        />
                      </td>
                      <td className="p-2">
                        <div className="flex items-center gap-1.5">
                          {isAdded && (
                            <span 
                              className="text-bull shrink-0" 
                              title="已添加到深度模拟"
                            >
                              ✓
                            </span>
                          )}
                          <div className="min-w-0">
                            <div className="font-mono text-xs">{strategy}</div>
                            {r.paramsDesc && r.paramsDesc !== strategy && (
                              <div className="text-[10px] text-muted-foreground mt-0.5">{r.paramsDesc}</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="p-2">
                        <span className={clsx('text-xs px-1.5 py-0.5 rounded', regimeConf.bg, regimeConf.color)}>
                          {regimeConf.label}
                        </span>
                      </td>
                      <td className="p-2">
                        <span className={clsx('text-xs px-1.5 py-0.5 rounded', sessionConf.bg, sessionConf.color)}>
                          {sessionConf.label}
                        </span>
                      </td>
                      <td className="p-2 text-center">
                        <span className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded">
                          {r.holdBars || config.duration}分钟
                        </span>
                      </td>
                      <td className={clsx("p-2 text-right font-mono", r.metrics.winRate >= 60 ? 'text-bull' : 'text-muted-foreground')}>
                        {r.metrics.winRate.toFixed(1)}%
                      </td>
                      <td className="p-2 text-right">
                        <button
                          onClick={() => setExpandedStrategy(isExpanded ? null : r.composition)}
                          className={clsx(
                            "font-mono px-2 py-0.5 rounded transition-colors",
                            isExpanded ? "bg-accent text-white" : "hover:bg-muted",
                            r.trades?.length > 0 ? "cursor-pointer" : "cursor-default"
                          )}
                          disabled={!r.trades?.length}
                          title={r.trades?.length ? "点击查看交易详情" : "无交易详情"}
                        >
                          {r.metrics.signals}
                          {r.trades?.length > 0 && <span className="ml-1 text-[10px]">{isExpanded ? '▲' : '▼'}</span>}
                        </button>
                      </td>
                      <td className={clsx("p-2 text-right font-mono", r.metrics.pnl >= 0 ? 'text-bull' : 'text-bear')}>
                        {r.metrics.pnl >= 0 ? '+' : ''}{r.metrics.pnl.toFixed(1)}
                      </td>
                      <td className="p-2 text-center">
                        {r.quality ? (
                          <div className="flex flex-col items-center gap-0.5">
                            <span 
                              className={clsx(
                                "font-mono text-xs font-medium px-1.5 py-0.5 rounded",
                                r.quality.qualityScore >= 70 ? "bg-bull/20 text-bull" :
                                r.quality.qualityScore >= 50 ? "bg-orange-500/20 text-orange-400" :
                                "bg-muted text-muted-foreground"
                              )}
                              title={`覆盖${r.quality.uniqueDays}天 | 连败${r.quality.maxConsecutiveLoss} | 回撤${r.quality.maxDrawdown}%`}
                            >
                              {r.quality.qualityScore}
                            </span>
                            {r.quality.flags.length > 0 && (
                              <span className="text-[9px] text-orange-400" title={r.quality.flags.join(', ')}>
                                {r.quality.flags[0]}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">-</span>
                        )}
                      </td>
                    </tr>
                    {/* 展开的交易详情行 */}
                    {isExpanded && r.trades?.length > 0 && (
                      <tr key={`${i}-details`} className="bg-muted/20">
                        <td colSpan={9} className="p-0">
                          {/* 辅助因子统计 */}
                          {r.filterStats && r.filterStats.length > 0 && (
                            <div className="px-4 py-2 border-b border-border/30 bg-accent/5">
                              <div className="flex items-center gap-2 flex-wrap text-xs">
                                <span className="text-muted-foreground">辅助因子胜率:</span>
                                {r.filterStats.slice(0, 6).map((fs, idx) => (
                                  <span 
                                    key={idx}
                                    className={clsx(
                                      'px-2 py-0.5 rounded font-mono',
                                      fs.isCommon ? 'bg-accent/20 text-accent ring-1 ring-accent/30' : 'bg-muted',
                                      fs.winRate >= 65 ? 'text-bull' : 'text-muted-foreground'
                                    )}
                                    title={`${fs.name}(${fs.value}) - ${fs.signals}次信号${fs.isCommon ? ' [交集]' : ''}`}
                                  >
                                    {fs.name.slice(0, 10)}: {fs.winRate}%
                                    {fs.isCommon && <span className="ml-1 text-accent">★</span>}
                                  </span>
                                ))}
                                {r.filterStats.length > 6 && (
                                  <span className="text-muted-foreground">+{r.filterStats.length - 6}个</span>
                                )}
                              </div>
                            </div>
                          )}
                          <div className="max-h-60 overflow-auto">
                            <table className="w-full text-xs">
                              <thead className="bg-muted/50 sticky top-0">
                                <tr>
                                  <th className="p-2 text-left font-medium">开仓时间</th>
                                  <th className="p-2 text-right font-medium">开仓价</th>
                                  <th className="p-2 text-left font-medium">平仓时间</th>
                                  <th className="p-2 text-right font-medium">平仓价</th>
                                  <th className="p-2 text-center font-medium">方向</th>
                                  <th className="p-2 text-center font-medium">结果</th>
                                  <th className="p-2 text-right font-medium">盈亏</th>
                                </tr>
                              </thead>
                              <tbody>
                                {r.trades.map((trade, ti) => (
                                  <tr key={ti} className="border-t border-border/30 hover:bg-muted/30">
                                    <td className="p-2 font-mono">
                                      {trade.entryTime ? new Date(trade.entryTime).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-'}
                                    </td>
                                    <td className="p-2 text-right font-mono">
                                      {trade.entryPrice?.toFixed(2) || '-'}
                                    </td>
                                    <td className="p-2 font-mono">
                                      {trade.exitTime ? new Date(trade.exitTime).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-'}
                                    </td>
                                    <td className="p-2 text-right font-mono">
                                      {trade.exitPrice?.toFixed(2) || '-'}
                                    </td>
                                    <td className="p-2 text-center">
                                      <span className={clsx(
                                        'px-1.5 py-0.5 rounded text-[10px]',
                                        trade.direction === 'CALL' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                      )}>
                                        {trade.direction}
                                      </span>
                                    </td>
                                    <td className="p-2 text-center">
                                      <span className={clsx(
                                        'px-1.5 py-0.5 rounded text-[10px] font-medium',
                                        trade.result === 'WIN' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                      )}>
                                        {trade.result === 'WIN' ? '胜' : '负'}
                                      </span>
                                    </td>
                                    <td className={clsx("p-2 text-right font-mono", trade.pnl >= 0 ? 'text-bull' : 'text-bear')}>
                                      {trade.pnl >= 0 ? '+' : ''}{trade.pnl.toFixed(1)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        
        {/* 底部统计 */}
        <div className="px-4 py-2 border-t border-border/50 text-xs text-muted-foreground flex items-center justify-between">
          <span>共 {filteredMiningResults.length} 条结果</span>
          <span>胜率 ≥60%: {filteredMiningResults.filter(r => r.metrics.winRate >= 60).length} 条</span>
        </div>
      </div>
    );
  };

  // ============================================================
  // 页面渲染
  // ============================================================
  return (
    <div className="min-h-screen bg-background flex flex-col">
      <Header />

      <main className="flex-1 flex flex-col">
        {/* 顶部配置栏 */}
        <div className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-20">
          <div className="container mx-auto px-4 py-3 max-w-[1600px]">
            <div className="flex items-center gap-4 flex-wrap">
              {/* 模式切换 */}
              <div className="flex bg-muted rounded-lg p-1">
                <button
                  onClick={() => setMode('smart')}
                  className={clsx(
                    "px-4 py-1.5 rounded-md text-sm transition-all",
                    mode === 'smart' ? "bg-background shadow-sm font-medium" : "text-muted-foreground"
                  )}
                >
                  智能挖掘
                </button>
                <button
                  onClick={() => setMode('deepSim')}
                  className={clsx(
                    "px-4 py-1.5 rounded-md text-sm transition-all",
                    mode === 'deepSim' ? "bg-background shadow-sm font-medium" : "text-muted-foreground"
                  )}
                >
                  深度模拟
                </button>
                <button
                  onClick={() => setMode('library')}
                  className={clsx(
                    "px-4 py-1.5 rounded-md text-sm transition-all",
                    mode === 'library' ? "bg-background shadow-sm font-medium" : "text-muted-foreground"
                  )}
                >
                  策略库
                </button>
              </div>

              <div className="h-6 w-px bg-border" />

              {/* 智能挖掘模式配置 */}
              {mode === 'smart' && (
                <>
                  {/* 交易对 */}
                  <select
                    className="bg-muted text-sm rounded-lg px-3 py-1.5 outline-none"
                    value={config.symbol}
                    onChange={e => setConfig({ ...config, symbol: e.target.value })}
                  >
                    <option value="BTCUSDT">BTC/USDT</option>
                    <option value="ETHUSDT">ETH/USDT</option>
                  </select>

                  {/* 日期范围 */}
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      className="bg-muted text-sm rounded-lg px-2 py-1.5 outline-none"
                      value={smartMiningStartDate}
                      onChange={e => setSmartMiningStartDate(e.target.value)}
                    />
                    <span className="text-sm text-muted-foreground">~</span>
                    <input
                      type="date"
                      className="bg-muted text-sm rounded-lg px-2 py-1.5 outline-none"
                      value={smartMiningEndDate}
                      onChange={e => setSmartMiningEndDate(e.target.value)}
                    />
                  </div>

                  {/* 持仓周期 */}
                  <div className="flex bg-muted rounded-lg p-0.5">
                    {[5, 10, 30, 60].map(d => (
                      <button
                        key={d}
                        onClick={() => setConfig({ ...config, duration: d })}
                        className={clsx(
                          "px-2.5 py-1 rounded-md text-xs transition-all",
                          config.duration === d ? "bg-background shadow-sm font-medium" : "text-muted-foreground"
                        )}
                      >
                        {d}分钟
                      </button>
                    ))}
                  </div>

                  <div className="h-6 w-px bg-border" />
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-muted-foreground">目标胜率 ≥</span>
                    <input
                      type="number"
                      className="bg-muted text-sm rounded-lg px-2 py-1 w-14 outline-none font-mono"
                      value={smartConfig.minWinRate}
                      onChange={e => setSmartConfig({ ...smartConfig, minWinRate: Number(e.target.value) })}
                    />
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-muted-foreground">信号数 ≥</span>
                    <input
                      type="number"
                      className="bg-muted text-sm rounded-lg px-2 py-1 w-14 outline-none font-mono"
                      value={smartConfig.minSignals}
                      onChange={e => setSmartConfig({ ...smartConfig, minSignals: Number(e.target.value) })}
                    />
                  </div>

                  <div className="h-6 w-px bg-border" />

                  {/* 行情筛选 - v4.0 简化为3种 */}
                  <select
                    className="bg-muted text-sm rounded-lg px-3 py-1.5 outline-none"
                    value={regimeFilter || ''}
                    onChange={e => setRegimeFilter(e.target.value || null)}
                  >
                    <option value="">全部行情</option>
                    <option value="BULLISH">上涨行情</option>
                    <option value="BEARISH">下跌行情</option>
                    <option value="SIDEWAYS">震荡行情</option>
                  </select>

                  {/* 时段筛选 */}
                  <select
                    className="bg-muted text-sm rounded-lg px-3 py-1.5 outline-none"
                    value={sessionFilter || ''}
                    onChange={e => setSessionFilter(e.target.value || null)}
                  >
                    <option value="">全部时段</option>
                    <option value="亚盘">亚盘</option>
                    <option value="欧盘">欧盘</option>
                    <option value="美盘">美盘</option>
                    <option value="晚盘">晚盘</option>
                  </select>
                </>
              )}

              {/* 深度模拟模式配置 */}
              {mode === 'deepSim' && (
                <>
                  {/* 日期范围 */}
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-muted-foreground">从</span>
                    <input
                      type="date"
                      className="bg-muted text-sm rounded-lg px-3 py-1.5 outline-none"
                      value={deepSimStartDate}
                      onChange={e => setDeepSimStartDate(e.target.value)}
                    />
                    <span className="text-sm text-muted-foreground">到</span>
                    <input
                      type="date"
                      className="bg-muted text-sm rounded-lg px-3 py-1.5 outline-none"
                      value={deepSimEndDate}
                      onChange={e => setDeepSimEndDate(e.target.value)}
                    />
                  </div>
                  
                  {/* AI 设置按钮 */}
                  <div className="h-6 w-px bg-border" />
                  <button
                    onClick={() => setShowAIConfigModal(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-muted rounded-lg text-sm hover:bg-muted/80 transition-colors"
                  >
                    <span className="text-purple-400">✨</span>
                    <span className="text-muted-foreground">AI</span>
                    {aiConfig && (
                      <span className="text-xs text-purple-400">{aiConfig.analysis?.model || aiConfig.decision?.model}</span>
                    )}
                  </button>
                </>
              )}

              <div className="flex-1" />

              {/* 操作按钮 */}
              {mode === 'deepSim' ? (
                <Button
                  variant="primary"
                  size="md"
                  onClick={handleDeepSimRun}
                  isLoading={deepSimLoading}
                  disabled={!selectedDeepSimStrategy}
                  className="px-6"
                >
                  {deepSimLoading ? '回测中...' : '运行回测'}
                </Button>
              ) : mode === 'smart' ? (
                <Button
                  variant="primary"
                  size="md"
                  onClick={handleRun}
                  isLoading={loading}
                  className="px-6"
                >
                  {loading ? '计算中...' : '智能挖掘'}
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        {/* 主内容区 */}
        <div className="flex-1 container mx-auto px-4 py-2 max-w-[1600px] overflow-hidden">
          <div className="flex gap-4 h-full" style={{ height: 'calc(100vh - 60px)' }}>
            {/* 深度模拟模式 - 左侧策略列表 */}
            {mode === 'deepSim' && (
              <div className="w-80 shrink-0 flex flex-col h-full">
                <Card className="flex-1 flex flex-col overflow-hidden">
                  {/* 策略列表头部 + 子 Tab */}
                  <div className="px-4 py-3 border-b border-border">
                    <div className="flex items-center justify-between mb-2">
                      <h3 className="font-semibold">策略列表</h3>
                      <span className="text-xs text-muted-foreground">
                        {deepSimListTab === 'mining' ? sortedDeepSimStrategies.length : runningStrategies.length} 个策略
                      </span>
                    </div>
                    {/* 子 Tab 切换 */}
                    <div className="flex bg-muted rounded-lg p-0.5 mb-2">
                      <button
                        onClick={() => setDeepSimListTab('mining')}
                        className={clsx(
                          "flex-1 px-2 py-1 rounded-md text-xs transition-all",
                          deepSimListTab === 'mining' ? "bg-background shadow-sm font-medium" : "text-muted-foreground"
                        )}
                      >
                        智能挖掘
                      </button>
                      <button
                        onClick={() => setDeepSimListTab('running')}
                        className={clsx(
                          "flex-1 px-2 py-1 rounded-md text-xs transition-all",
                          deepSimListTab === 'running' ? "bg-background shadow-sm font-medium" : "text-muted-foreground"
                        )}
                      >
                        运行中
                      </button>
                    </div>
                    {/* 币种筛选 - 仅在智能挖掘 Tab 显示 */}
                    {deepSimListTab === 'mining' && (
                      <div className="flex bg-muted rounded-lg p-0.5">
                        <button
                          onClick={() => setDeepSimSymbolFilter('ALL')}
                          className={clsx(
                            "flex-1 px-2 py-1 rounded-md text-xs transition-all",
                            deepSimSymbolFilter === 'ALL' ? "bg-background shadow-sm font-medium" : "text-muted-foreground"
                          )}
                        >
                          全部
                        </button>
                        <button
                          onClick={() => setDeepSimSymbolFilter('BTCUSDT')}
                          className={clsx(
                            "flex-1 px-2 py-1 rounded-md text-xs transition-all",
                            deepSimSymbolFilter === 'BTCUSDT' ? "bg-orange-500/20 text-orange-400 shadow-sm font-medium" : "text-muted-foreground"
                          )}
                        >
                          BTC
                        </button>
                        <button
                          onClick={() => setDeepSimSymbolFilter('ETHUSDT')}
                          className={clsx(
                            "flex-1 px-2 py-1 rounded-md text-xs transition-all",
                            deepSimSymbolFilter === 'ETHUSDT' ? "bg-purple-500/20 text-purple-400 shadow-sm font-medium" : "text-muted-foreground"
                          )}
                        >
                          ETH
                        </button>
                      </div>
                    )}
                  </div>
                  
                  {/* 智能挖掘策略列表 */}
                  {deepSimListTab === 'mining' && (
                    <>
                      {/* 批量操作栏 */}
                      {selectedDeepSimStrategies.size > 0 && (
                        <div className="px-3 py-2 bg-accent/10 border-b border-accent/30 flex items-center gap-2 flex-wrap">
                          <span className="text-xs text-accent font-medium">
                            已选 {selectedDeepSimStrategies.size} 个
                          </span>
                          <button
                            onClick={handleBatchBacktest}
                            disabled={batchBacktestProgress?.running}
                            className="px-2 py-0.5 bg-accent text-white text-xs rounded hover:bg-accent/90 transition-colors disabled:opacity-50"
                          >
回测
                          </button>
                          <button
                            onClick={handleBatchAIAnalysis}
                            disabled={batchBacktestProgress?.running}
                            className="px-2 py-0.5 bg-purple-600 text-white text-xs rounded hover:bg-purple-600/90 transition-colors disabled:opacity-50"
                          >
AI特征
                          </button>
                          <button
                            onClick={handleBatchAddToRunning}
                            disabled={batchBacktestProgress?.running}
                            className="px-2 py-0.5 bg-bull text-white text-xs rounded hover:bg-bull/90 transition-colors disabled:opacity-50"
                          >
运行中
                          </button>
                          <button
                            onClick={removeSelectedDeepSimStrategies}
                            disabled={batchBacktestProgress?.running}
                            className="px-2 py-0.5 bg-bear text-white text-xs rounded hover:bg-bear/90 transition-colors disabled:opacity-50"
                          >
删除
                          </button>
                          <button
                            onClick={() => setSelectedDeepSimStrategies(new Set())}
                            disabled={batchBacktestProgress?.running}
                            className="px-2 py-0.5 bg-muted text-muted-foreground text-xs rounded hover:bg-muted/80 transition-colors disabled:opacity-50"
                          >
                            取消
                          </button>
                        </div>
                      )}
                      
                      {/* 批量回测进度条 */}
                      {batchBacktestProgress?.running && (
                        <div className="px-3 py-2 bg-muted/50 border-b border-border/50">
                          <div className="flex items-center justify-between text-xs mb-1">
                            <span className="text-muted-foreground">
                              回测中... ({batchBacktestProgress.current}/{batchBacktestProgress.total})
                            </span>
                            <span className="text-accent font-mono">
                              {Math.round((batchBacktestProgress.current / batchBacktestProgress.total) * 100)}%
                            </span>
                          </div>
                          <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                            <div 
                              className="h-full bg-accent transition-all duration-300"
                              style={{ width: `${(batchBacktestProgress.current / batchBacktestProgress.total) * 100}%` }}
                            />
                          </div>
                          <p className="text-[10px] text-muted-foreground mt-1 truncate">
                            {batchBacktestProgress.currentName}
                          </p>
                        </div>
                      )}
                      
                      {/* 表头 - 全选 + 排序 */}
                      {deepSimStrategies.length > 0 && (
                        <div className="px-2 py-1.5 border-b border-border/50 flex items-center bg-muted/30 text-[10px]">
                          <div className="flex items-center gap-1 w-10">
                            <input
                              type="checkbox"
                              checked={selectedDeepSimStrategies.size === sortedDeepSimStrategies.length && sortedDeepSimStrategies.length > 0}
                              onChange={toggleSelectAllDeepSimStrategies}
                              className="accent-accent cursor-pointer"
                            />
                          </div>
                          <span className="flex-1 text-muted-foreground">策略</span>
                          <button 
                            onClick={() => handleDeepSimSort('signals')}
                            className="w-12 text-right text-muted-foreground hover:text-foreground cursor-pointer select-none"
                          >
                            回测<DeepSimSortIcon field="signals" />
                          </button>
                          <button 
                            onClick={() => handleDeepSimSort('winRate')}
                            className="w-12 text-right text-muted-foreground hover:text-foreground cursor-pointer select-none"
                          >
                            胜率<DeepSimSortIcon field="winRate" />
                          </button>
                          <button 
                            onClick={() => handleDeepSimSort('pnl')}
                            className="w-12 text-right text-muted-foreground hover:text-foreground cursor-pointer select-none"
                          >
                            盈亏<DeepSimSortIcon field="pnl" />
                          </button>
                          <div className="w-6" />
                        </div>
                      )}
                      
                      <div className="flex-1 overflow-auto">
                        {deepSimStrategies.length === 0 ? (
                          <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm p-4">
                            <p>暂无策略</p>
                            <p className="text-xs mt-1">请先在智能挖掘模式中添加策略</p>
                          </div>
                        ) : (
                          <div className="divide-y divide-border/30">
                            {sortedDeepSimStrategies.map((s, index) => {
                              // 使用回测结果的数据，如果没有回测则用 metrics
                              const signals = s.backtestResult?.metrics?.total ?? s.metrics?.signals ?? 0;
                              const winRate = s.backtestResult?.metrics?.winRate ?? s.metrics?.winRate ?? 0;
                              const pnl = s.backtestResult?.metrics?.pnl ?? s.metrics?.pnl ?? 0;
                              
                              return (
                              <div
                                key={s.id}
                                data-strategy-id={s.id}
                                className={clsx(
                                  "px-2 py-1.5 transition-all cursor-pointer border-l-2",
                                  selectedDeepSimStrategy?.id === s.id
                                    ? "bg-accent/20 border-l-accent"
                                    : selectedDeepSimStrategies.has(s.id)
                                      ? "bg-accent/10 border-l-accent/50"
                                      : "hover:bg-muted/50 border-l-transparent"
                                )}
                                onClick={() => handleSelectDeepSimStrategy(s)}
                              >
                                <div className="flex items-center gap-1">
                                  {/* 复选框 */}
                                  <div className="w-10 flex items-center gap-1">
                                    <input
                                      type="checkbox"
                                      checked={selectedDeepSimStrategies.has(s.id)}
                                      onChange={(e) => {
                                        e.stopPropagation();
                                        toggleDeepSimStrategySelect(s.id);
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                      className="accent-accent cursor-pointer"
                                    />
                                    <span className="text-[10px] text-muted-foreground font-mono">
                                      {index + 1}
                                    </span>
                                  </div>
                                  {/* 策略名 */}
                                  <div className="flex-1 min-w-0">
                                    <p className="font-mono text-xs truncate" title={s.composition}>
                                      {s.composition.split('|')[0]?.trim()}
                                    </p>
                                    <div className="flex items-center gap-1 mt-0.5">
                                      {/* 币种标签 */}
                                      <span className={clsx(
                                        'text-[9px] px-1 rounded font-mono',
                                        s.symbol === 'ETHUSDT' || s.symbol === 'ETH-USDT-SWAP'
                                          ? 'bg-purple-500/20 text-purple-400' 
                                          : s.symbol 
                                            ? 'bg-orange-500/20 text-orange-400'
                                            : 'bg-gray-500/20 text-gray-400'
                                      )}>
                                        {s.symbol === 'ETHUSDT' || s.symbol === 'ETH-USDT-SWAP' 
                                          ? 'ETH' 
                                          : s.symbol === 'BTCUSDT' || s.symbol === 'BTC-USDT-SWAP'
                                            ? 'BTC'
                                            : s.symbol || '?'}
                                      </span>
                                      {runningStrategies.some(rs => rs.name === s.composition.split('|')[0]?.trim()) && (
                                        <span className="text-[9px] px-1 rounded bg-purple-500/10 text-purple-400">运行</span>
                                      )}
                                      {s.lossPatternResult?.aiAnalysis && (
                                        <span className="text-[9px] px-1 rounded bg-accent/10 text-accent">AI</span>
                                      )}
                                    </div>
                                  </div>
                                  {/* 回测数 */}
                                  <span className="w-12 text-right text-xs font-mono text-muted-foreground">
                                    {signals}
                                  </span>
                                  {/* 胜率 */}
                                  <span className={clsx(
                                    "w-12 text-right text-xs font-mono font-medium",
                                    winRate >= 60 ? "text-bull" : winRate < 50 ? "text-bear" : "text-muted-foreground"
                                  )}>
                                    {winRate.toFixed(1)}%
                                  </span>
                                  {/* 盈亏 */}
                                  <span className={clsx(
                                    "w-12 text-right text-xs font-mono",
                                    pnl > 0 ? "text-bull" : pnl < 0 ? "text-bear" : "text-muted-foreground"
                                  )}>
                                    {pnl > 0 ? '+' : ''}{pnl.toFixed(1)}
                                  </span>
                                  {/* 删除按钮 */}
                                  <button
                                    onClick={e => {
                                      e.stopPropagation();
                                      removeDeepSimStrategy(s.id);
                                    }}
                                    className="w-6 text-center hover:bg-muted rounded text-muted-foreground hover:text-foreground"
                                  >
                                    ✕
                                  </button>
                                </div>
                              </div>
                            )})}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                  
                  {/* 运行中策略列表 (实时信号策略) */}
                  {deepSimListTab === 'running' && (
                    <>
                      {/* 操作栏 */}
                      <div className="px-3 py-2 border-b border-border/50 flex items-center justify-between bg-muted/30">
                        <div className="flex items-center gap-2">
                          {/* 全选复选框 */}
                          {runningStrategies.length > 0 && (
                            <input
                              type="checkbox"
                              checked={selectedRunningStrategies.size === runningStrategies.length && runningStrategies.length > 0}
                              onChange={toggleSelectAllRunningStrategies}
                              className="w-3.5 h-3.5 rounded border-border accent-accent cursor-pointer"
                              title="全选/取消全选"
                            />
                          )}
                          <span className="text-xs text-muted-foreground">
                            {selectedRunningStrategies.size > 0 
                              ? `已选 ${selectedRunningStrategies.size} 个` 
                              : '实时信号策略'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {/* 批量操作按钮 */}
                          {selectedRunningStrategies.size > 0 && (
                            <>
                              <button
                                onClick={handleAddRunningToDeepSim}
                                className="text-xs px-2 py-0.5 rounded bg-accent/20 text-accent hover:bg-accent/30"
                              >
                                深度模拟
                              </button>
                              <button
                                onClick={() => {
                                  if (confirm(`确定要删除选中的 ${selectedRunningStrategies.size} 个策略吗？\n此操作会从后端完全删除这些策略。`)) {
                                    deleteSelectedRunningStrategies();
                                  }
                                }}
                                className="text-xs px-2 py-0.5 rounded bg-bear/20 text-bear hover:bg-bear/30"
                              >
                                批量删除
                              </button>
                            </>
                          )}
                          {/* 刷新按钮 */}
                          <button
                            onClick={loadRunningStrategies}
                            disabled={runningStrategiesLoading}
                            className="text-xs text-accent hover:text-accent/80 disabled:opacity-50"
                          >
                            {runningStrategiesLoading ? '加载中...' : '刷新'}
                          </button>
                        </div>
                      </div>
                      
                      <div className="flex-1 overflow-auto p-2">
                        {runningStrategiesLoading ? (
                          <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                            加载中...
                          </div>
                        ) : runningStrategies.length === 0 ? (
                          <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm">
                            <p>暂无策略</p>
                            <p className="text-xs mt-1">服务器未返回策略数据</p>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {runningStrategies.map((s, index) => (
                              <div
                                key={`${s._symbol}-${s.id}`}
                                data-running-strategy-id={s.id}
                                className={clsx(
                                  "p-2 rounded-lg transition-all",
                                  selectedRunningStrategy?.id === s.id && "ring-2 ring-accent ring-inset",
                                  s.enabled 
                                    ? "border border-bull/30 bg-bull/5 hover:bg-bull/10" 
                                    : "border border-border bg-muted/30 hover:bg-muted/50 opacity-60"
                                )}
                              >
                                <div className="flex items-start gap-2">
                                  {/* 复选框 */}
                                  <input
                                    type="checkbox"
                                    checked={selectedRunningStrategies.has(`${s._symbol || 'BTCUSDT'}::${s.id}`)}
                                    onChange={() => toggleRunningStrategySelect(s._symbol || 'BTCUSDT', s.id)}
                                    onClick={e => e.stopPropagation()}
                                    className="mt-1 w-3.5 h-3.5 rounded border-border accent-accent cursor-pointer shrink-0"
                                  />
                                  {/* 活跃状态指示器 - 仅当匹配当前时段+行情时才显示绿点 */}
                                  {isStrategyActiveNow(s, currentSession, currentRegime) ? (
                                    <span 
                                      className="mt-1 inline-block w-2 h-2 rounded-full bg-bull shadow-[0_0_6px_rgba(34,197,94,0.6)] shrink-0" 
                                      title={`活跃中 (${currentSession} / ${currentRegime})`} 
                                    />
                                  ) : s.enabled ? (
                                    <span 
                                      className="mt-1 inline-block w-2 h-2 rounded-full bg-muted-foreground/30 shrink-0" 
                                      title={`已启用但不匹配当前条件 (需要: ${s.sessions?.join(',')||'any'}时段 + ${s.regimes?.join(',')||'any'}行情)`} 
                                    />
                                  ) : null}
                                  {/* 序号 */}
                                  <span className="text-xs text-muted-foreground font-mono w-4 shrink-0">
                                    {index + 1}
                                  </span>
                                  {/* 内容区域 - 可点击查看详情 */}
                                  <div 
                                    className="flex-1 min-w-0 cursor-pointer hover:opacity-80 transition-opacity"
                                    onClick={() => handleSelectRunningStrategy(s)}
                                  >
                                    <div className="flex items-center gap-1.5">
                                      {/* Symbol 标记 */}
                                      <span className={clsx(
                                        "text-[10px] px-1 py-0.5 rounded font-mono",
                                        s._symbol?.includes('ETH') 
                                          ? "bg-purple-500/20 text-purple-400" 
                                          : "bg-orange-500/20 text-orange-400"
                                      )}>
                                        {s._symbol?.includes('ETH') ? 'ETH' : 'BTC'}
                                      </span>
                                      <p className="text-xs font-medium truncate" title={s.name}>
                                        {s.name}
                                      </p>
                                    </div>
                                    <p className="text-[10px] text-muted-foreground truncate mt-0.5" title={s.description}>
                                      {s.description}
                                    </p>
                                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                                      {/* 方向 */}
                                      <span className={clsx(
                                        "text-[10px] px-1 py-0.5 rounded",
                                        s.direction === 'long' ? "bg-bull/20 text-bull" : "bg-bear/20 text-bear"
                                      )}>
                                        {s.direction === 'long' ? '做多' : '做空'}
                                      </span>
                                      {/* 持仓周期 */}
                                      {s.holdingPeriod && (
                                        <span className="text-[10px] px-1 py-0.5 rounded bg-accent/20 text-accent font-mono">
                                          {s.holdingPeriod}
                                        </span>
                                      )}
                                      {/* 胜率 */}
                                      <span className={clsx(
                                        "text-xs font-mono",
                                        s.historicalWinRate >= 65 ? "text-bull" : "text-muted-foreground"
                                      )}>
                                        {s.historicalWinRate}%
                                      </span>
                                      {/* 交易数 */}
                                      <span className="text-xs text-muted-foreground">
                                        {s.historicalTrades}笔
                                      </span>
                                    </div>
                                  </div>
                                  {/* 删除按钮 */}
                                  <button
                                    onClick={e => {
                                      e.stopPropagation();
                                      if (confirm(`确定要删除策略「${s.name}」吗？\n此操作会从后端完全删除该策略。`)) {
                                        deleteRunningStrategy(s.id, s._symbol || 'BTCUSDT');
                                      }
                                    }}
                                    className="px-2 py-0.5 text-[10px] rounded shrink-0 transition-colors bg-bear/20 text-bear hover:bg-bear/30"
                                    title="删除策略"
                                  >
                                    删除
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </Card>
              </div>
            )}

            {/* 策略库模式 */}
            {mode === 'library' && (
              <Card className="flex-1 flex flex-col overflow-hidden">
                <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <h2 className="font-semibold">策略库可视化分析</h2>
                    {/* 币种切换 tab */}
                    <div className="flex items-center gap-1 bg-muted rounded-lg p-0.5">
                      <button
                        onClick={() => setLibrarySymbolFilter('ALL')}
                        className={clsx(
                          'px-3 py-1 text-xs rounded-md transition-colors',
                          librarySymbolFilter === 'ALL' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        全部
                      </button>
                      <button
                        onClick={() => setLibrarySymbolFilter('BTCUSDT')}
                        className={clsx(
                          'px-3 py-1 text-xs rounded-md transition-colors',
                          librarySymbolFilter === 'BTCUSDT' ? 'bg-orange-500/20 text-orange-400 shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        BTC
                      </button>
                      <button
                        onClick={() => setLibrarySymbolFilter('ETHUSDT')}
                        className={clsx(
                          'px-3 py-1 text-xs rounded-md transition-colors',
                          librarySymbolFilter === 'ETHUSDT' ? 'bg-purple-500/20 text-purple-400 shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        ETH
                      </button>
                    </div>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {librarySymbolFilter === 'ALL' 
                      ? `${strategyLibrary.length} 个策略` 
                      : `${strategyLibrary.filter(s => s.symbol === librarySymbolFilter || (!s.symbol && librarySymbolFilter === 'BTCUSDT')).length} / ${strategyLibrary.length} 个策略`
                    }
                  </span>
                </div>
                <div className="flex-1 overflow-auto p-4 space-y-6">
                  {strategyLibrary.length === 0 ? (
                    <div className="flex items-center justify-center h-full text-muted-foreground">暂无策略，先在深度模拟中保存</div>
                  ) : (
                    <>
                      {/* ========== 策略覆盖矩阵 ========== */}
                      {(() => {
                        // 根据币种筛选策略
                        const filteredLibrary = librarySymbolFilter === 'ALL' 
                          ? strategyLibrary 
                          : strategyLibrary.filter(s => s.symbol === librarySymbolFilter || (!s.symbol && librarySymbolFilter === 'BTCUSDT'));
                        // 定义行情和时段 - v4.0 简化为3种
                        const REGIMES = [
                          { key: 'BULLISH', label: '上涨', color: 'text-bull', bg: 'bg-bull/10' },
                          { key: 'BEARISH', label: '下跌', color: 'text-bear', bg: 'bg-bear/10' },
                          { key: 'SIDEWAYS', label: '震荡', color: 'text-neutral', bg: 'bg-neutral/10' },
                        ];
                        const SESSIONS = [
                          { key: '亚盘', label: '亚盘', color: 'text-yellow-500', bg: 'bg-yellow-500/10' },
                          { key: '欧盘', label: '欧盘', color: 'text-blue-400', bg: 'bg-blue-400/10' },
                          { key: '美盘', label: '美盘', color: 'text-purple-400', bg: 'bg-purple-400/10' },
                          { key: '晚盘', label: '晚盘', color: 'text-emerald-400', bg: 'bg-emerald-400/10' },
                        ];
                        
                        // 时段映射：将策略的 session 字段映射到具体时段列表
                        const sessionEnToCn: Record<string, string> = {
                          'asia': '亚盘', 'europe': '欧盘', 'us': '美盘', 'late': '晚盘',
                        };
                        
                        // 从策略获取适用的时段列表
                        const getSessionsForStrategy = (s: any): string[] => {
                          // 优先使用 _sessions 数组（从 API 加载的原始数据）
                          if (s._sessions && Array.isArray(s._sessions)) {
                            return s._sessions.map((sess: string) => sessionEnToCn[sess] || sess);
                          }
                          // 回退逻辑 - 从 composition 解析
                          const parsed = parseComposition(s.composition);
                          const session = parsed.session;
                          if (session === '排除亚盘') {
                            return ['欧盘', '美盘', '晚盘'];
                          }
                          if (session === '全时段') {
                            return ['亚盘', '欧盘', '美盘', '晚盘'];
                          }
                          return [session];
                        };
                        
                        // 从策略获取适用的行情列表
                        const getRegimesForStrategy = (s: any): string[] => {
                          // 优先使用 _regimes 数组（从 API 加载的原始数据）
                          if (s._regimes && Array.isArray(s._regimes)) {
                            return s._regimes.map((r: string) => regimeMapping[r] || r);
                          }
                          // 回退逻辑 - 从 composition 解析
                          const parsed = parseComposition(s.composition);
                          const regime = regimeMapping[parsed.regime] || 'SIDEWAYS';
                          return [regime];
                        };
                        
                        // 构建矩阵数据
                        const matrixData: Record<string, Record<string, {
                          count: number;
                          strategies: { name: string; winRate: number; signals: number; direction: 'long' | 'short' }[];
                          avgWinRate: number;
                          totalSignals: number;
                        }>> = {};
                        
                        REGIMES.forEach(r => {
                          matrixData[r.key] = {};
                          SESSIONS.forEach(s => {
                            matrixData[r.key][s.key] = { count: 0, strategies: [], avgWinRate: 0, totalSignals: 0 };
                          });
                        });
                        
                        // 行情映射 - 将各种行情名称统一映射到 BULLISH/BEARISH/SIDEWAYS
                        const regimeMapping: Record<string, string> = {
                          // HMM 新类型
                          'Squeeze': 'SIDEWAYS', '挤压': 'SIDEWAYS', '挤压盘整': 'SIDEWAYS',
                          'Range': 'SIDEWAYS', '区间震荡': 'SIDEWAYS', '震荡': 'SIDEWAYS',
                          'Weak Trend': 'BEARISH', '弱势趋势': 'BEARISH', '弱趋势': 'BEARISH',
                          'Strong Trend': 'BULLISH', '强势趋势': 'BULLISH', '强趋势': 'BULLISH',
                          'Choppy High-Vol': 'SIDEWAYS', '高波震荡': 'SIDEWAYS',
                          'Volatility Spike': 'SIDEWAYS', '剧烈波动': 'SIDEWAYS',
                          // 旧类型
                          'BULLISH': 'BULLISH', '看涨': 'BULLISH', '牛市': 'BULLISH', '上涨行情': 'BULLISH',
                          'BEARISH': 'BEARISH', '看跌': 'BEARISH', '熊市': 'BEARISH', '下跌行情': 'BEARISH',
                          'SIDEWAYS': 'SIDEWAYS',
                        };
                        
                        // 填充数据 - 支持多时段多行情显示 (使用筛选后的策略)
                        filteredLibrary.forEach(s => {
                          const parsed = parseComposition(s.composition);
                          const strategyName = parsed.strategy;
                          // 优先使用策略的 direction 字段
                          const direction: 'long' | 'short' = (s as any).direction === 'short' ? 'short' : 
                            (strategyName.includes('超卖') || strategyName.includes('下轨') || strategyName.includes('急跌') || strategyName.includes('下插针') ? 'long' : 'short');
                          
                          // 获取该策略适用的所有时段和行情
                          const applicableSessions = getSessionsForStrategy(s);
                          const applicableRegimes = getRegimesForStrategy(s);
                          
                          // 在所有适用的 行情 × 时段 组合中显示
                          applicableRegimes.forEach(regime => {
                            applicableSessions.forEach(session => {
                              if (matrixData[regime] && matrixData[regime][session]) {
                                const cell = matrixData[regime][session];
                                cell.count++;
                                cell.strategies.push({
                                  name: strategyName,
                                  winRate: s.metrics?.winRate || 0,
                                  signals: s.metrics?.signals || 0,
                                  direction,
                                });
                                cell.totalSignals += s.metrics?.signals || 0;
                              }
                            });
                          });
                        });
                        
                        // 计算平均胜率
                        REGIMES.forEach(r => {
                          SESSIONS.forEach(s => {
                            const cell = matrixData[r.key][s.key];
                            if (cell.strategies.length > 0) {
                              cell.avgWinRate = cell.strategies.reduce((sum, st) => sum + st.winRate, 0) / cell.strategies.length;
                            }
                          });
                        });
                        
                        // 统计数据
                        const totalCells = REGIMES.length * SESSIONS.length;
                        let coveredCells = 0;
                        let emptyCells = 0;
                        REGIMES.forEach(r => {
                          SESSIONS.forEach(s => {
                            if (matrixData[r.key][s.key].count > 0) coveredCells++;
                            else emptyCells++;
                          });
                        });
                        const coverageRate = ((coveredCells / totalCells) * 100).toFixed(1);
                        
                        // 策略排名 - 从回测结果中获取方向 (使用筛选后的策略)
                        const rankedStrategies = [...filteredLibrary]
                          .map(s => {
                            const parsed = parseComposition(s.composition);
                            const strategyName = parsed.strategy;
                            
                            // 优先从回测结果中获取方向
                            let direction: 'long' | 'short' = 'long';
                            if (s.backtestResult?.trades && s.backtestResult.trades.length > 0) {
                              const callCount = s.backtestResult.trades.filter(t => t.direction === 'CALL').length;
                              const putCount = s.backtestResult.trades.filter(t => t.direction === 'PUT').length;
                              direction = callCount >= putCount ? 'long' : 'short';
                            } else {
                              // 回退逻辑 - 做多信号
                              const isLong = strategyName.includes('超卖') || strategyName.includes('下轨') || strategyName.includes('急跌') || strategyName.includes('下插针');
                              direction = isLong ? 'long' : 'short';
                            }
                            
                            return {
                              id: s.id,
                              name: strategyName,
                              regime: parsed.regime,
                              session: parsed.session,
                              winRate: s.metrics?.winRate || 0,
                              signals: s.metrics?.signals || 0,
                              direction,
                              composition: s.composition,
                              aiInstruction: s.aiInstruction,
                            };
                          })
                          .sort((a, b) => b.winRate - a.winRate);
                        
                        // 方向分布
                        const longCount = rankedStrategies.filter(s => s.direction === 'long').length;
                        const shortCount = rankedStrategies.filter(s => s.direction === 'short').length;
                        
                        return (
                          <>
                            {/* 统计卡片 */}
                            <div className="grid grid-cols-4 gap-4">
                              <div className="bg-muted/50 rounded-lg p-4">
                                <div className="text-xs text-muted-foreground mb-1">策略总数</div>
                                <div className="text-2xl font-bold font-mono">{filteredLibrary.length}</div>
                              </div>
                              <div className="bg-muted/50 rounded-lg p-4">
                                <div className="text-xs text-muted-foreground mb-1">覆盖率</div>
                                <div className="text-2xl font-bold font-mono">
                                  <span className={Number(coverageRate) >= 50 ? 'text-bull' : 'text-bear'}>{coverageRate}%</span>
                                </div>
                                <div className="text-xs text-muted-foreground">{coveredCells}/{totalCells} 格</div>
                              </div>
                              <div className="bg-muted/50 rounded-lg p-4">
                                <div className="text-xs text-muted-foreground mb-1">空白区域</div>
                                <div className="text-2xl font-bold font-mono">
                                  <span className={emptyCells === 0 ? 'text-bull' : 'text-orange-400'}>{emptyCells}</span>
                                </div>
                                <div className="text-xs text-muted-foreground">需补充策略</div>
                              </div>
                              <div className="bg-muted/50 rounded-lg p-4">
                                <div className="text-xs text-muted-foreground mb-1">方向分布</div>
                                <div className="flex items-center gap-2">
                                  <span className="text-bull font-mono font-bold">{longCount}</span>
                                  <span className="text-muted-foreground">多</span>
                                  <span className="text-muted-foreground">/</span>
                                  <span className="text-bear font-mono font-bold">{shortCount}</span>
                                  <span className="text-muted-foreground">空</span>
                                </div>
                              </div>
                            </div>
                            
                            {/* 覆盖矩阵 */}
                            <div>
                              <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                                <span className="w-2 h-2 rounded-full bg-accent"></span>
                                策略覆盖矩阵
                                <span className="text-xs text-muted-foreground font-normal">（横轴: 时段 | 纵轴: 行情）</span>
                              </h3>
                              <div className="overflow-x-auto">
                                <table className="w-full border-collapse">
                                  <thead>
                                    <tr>
                                      <th className="p-2 text-left text-xs text-muted-foreground w-28">行情 \ 时段</th>
                                      {SESSIONS.map(s => (
                                        <th key={s.key} className={clsx('p-2 text-center text-xs', s.color, s.bg, 'rounded-t')}>
                                          {s.label}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {REGIMES.map(r => (
                                      <tr key={r.key}>
                                        <td className={clsx('p-2 text-xs font-medium', r.color, r.bg, 'rounded-l')}>
                                          {r.label}
                                        </td>
                                        {SESSIONS.map(s => {
                                          const cell = matrixData[r.key][s.key];
                                          const isEmpty = cell.count === 0;
                                          return (
                                            <td 
                                              key={s.key} 
                                              className={clsx(
                                                'p-1.5 border border-border/30 align-top',
                                                isEmpty ? 'bg-bear/5' : 'bg-card',
                                              )}
                                            >
                                              {isEmpty ? (
                                                <div className="text-bear/50 text-[10px] text-center py-2">—</div>
                                              ) : (
                                                <div className="space-y-1">
                                                  {cell.strategies.map((st, idx) => (
                                                    <div 
                                                      key={idx} 
                                                      className="flex items-center gap-1 text-[10px] bg-muted/30 rounded px-1.5 py-1"
                                                    >
                                                      {/* 方向 */}
                                                      <span className={clsx(
                                                        'shrink-0',
                                                        st.direction === 'long' ? 'text-bull' : 'text-bear'
                                                      )}>
                                                        {st.direction === 'long' ? '↑' : '↓'}
                                                      </span>
                                                      {/* 策略 */}
                                                      <span className="font-mono truncate flex-1" title={st.name}>
                                                        {st.name}
                                                      </span>
                                                      {/* 胜率 */}
                                                      <span className={clsx(
                                                        'font-mono font-medium shrink-0',
                                                        st.winRate >= 65 ? 'text-bull' : st.winRate >= 55 ? 'text-foreground' : 'text-bear'
                                                      )}>
                                                        {st.winRate.toFixed(0)}%
                                                      </span>
                                                      {/* 触发次数 */}
                                                      <span className="text-muted-foreground shrink-0">
                                                        {st.signals}笔
                                                      </span>
                                                    </div>
                                                  ))}
                                                </div>
                                              )}
                                            </td>
                                          );
                                        })}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                            
                            {/* 策略胜率排名 */}
                            <div>
                              <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                                <span className="w-2 h-2 rounded-full bg-bull"></span>
                                策略胜率排名 TOP 10
                              </h3>
                              <div className="space-y-2">
                                {rankedStrategies.slice(0, 10).map((s, idx) => (
                                  <div 
                                    key={s.id} 
                                    className={clsx(
                                      'flex items-center gap-3 p-2 rounded-lg',
                                      idx < 3 ? 'bg-bull/10' : 'bg-muted/30',
                                    )}
                                  >
                                    <span className={clsx(
                                      'w-6 h-6 flex items-center justify-center rounded-full text-xs font-bold',
                                      idx === 0 ? 'bg-yellow-500 text-black' : 
                                      idx === 1 ? 'bg-gray-300 text-black' : 
                                      idx === 2 ? 'bg-orange-400 text-black' : 
                                      'bg-muted text-muted-foreground'
                                    )}>
                                      {idx + 1}
                                    </span>
                                    <div className="flex-1 min-w-0">
                                      <div className="font-mono text-xs truncate" title={s.name}>{s.name}</div>
                                      <div className="flex items-center gap-2 mt-0.5">
                                        <span className={clsx(
                                          'text-[10px] px-1.5 py-0.5 rounded',
                                          regimeConfig[s.regime]?.bg || 'bg-muted',
                                          regimeConfig[s.regime]?.color || 'text-muted-foreground'
                                        )}>
                                          {regimeConfig[s.regime]?.label || s.regime}
                                        </span>
                                        <span className={clsx(
                                          'text-[10px] px-1.5 py-0.5 rounded',
                                          sessionConfig[s.session]?.bg || 'bg-muted',
                                          sessionConfig[s.session]?.color || 'text-muted-foreground'
                                        )}>
                                          {sessionConfig[s.session]?.label || s.session}
                                        </span>
                                        <span className={clsx(
                                          'text-[10px] px-1.5 py-0.5 rounded',
                                          s.direction === 'long' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                        )}>
                                          {s.direction === 'long' ? '做多' : '做空'}
                                        </span>
                                      </div>
                                    </div>
                                    <div className="text-right">
                                      <div className={clsx(
                                        'font-mono font-bold',
                                        s.winRate >= 65 ? 'text-bull' : s.winRate >= 55 ? 'text-foreground' : 'text-bear'
                                      )}>
                                        {s.winRate.toFixed(1)}%
                                      </div>
                                      <div className="text-[10px] text-muted-foreground">{s.signals}笔</div>
                                    </div>
                                    <button 
                                      onClick={() => {
                                        const original = strategyLibrary.find(x => x.id === s.id);
                                        if (original) addLibraryItemToDeepSim(original);
                                      }}
                                      className="px-2 py-1 text-[10px] rounded bg-accent/20 text-accent hover:bg-accent/30 transition-colors"
                                    >
                                      模拟
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                            
                            {/* 需要补充策略的区域 */}
                            {emptyCells > 0 && (
                              <div>
                                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                                  <span className="w-2 h-2 rounded-full bg-orange-400"></span>
                                  待补充区域
                                  <span className="text-xs text-orange-400 font-normal">（共 {emptyCells} 个）</span>
                                </h3>
                                <div className="flex flex-wrap gap-2">
                                  {REGIMES.flatMap(r => 
                                    SESSIONS.filter(s => matrixData[r.key][s.key].count === 0).map(s => (
                                      <button 
                                        key={`${r.key}-${s.key}`}
                                        onClick={() => {
                                          // 跳转到智能挖掘模式并设置筛选条件
                                          setMode('smart');
                                          setRegimeFilter(r.key);
                                          setSessionFilter(s.key);
                                        }}
                                        className="px-3 py-2 rounded-lg border border-dashed border-orange-400/50 bg-orange-400/5 text-xs hover:bg-orange-400/20 hover:border-orange-400 transition-colors cursor-pointer"
                                      >
                                        <span className={r.color}>{r.label}</span>
                                        <span className="text-muted-foreground mx-1">×</span>
                                        <span className={s.color}>{s.label}</span>
                                      </button>
                                    ))
                                  )}
                                </div>
                              </div>
                            )}
                            
                            {/* 原始策略列表 */}
                            <div>
                              <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                                <span className="w-2 h-2 rounded-full bg-muted-foreground"></span>
                                全部策略列表
                              </h3>
                              <table className="w-full text-sm">
                                <thead className="bg-muted/50">
                                  <tr>
                                    <th className="text-left p-2 rounded-tl">策略</th>
                                    <th className="text-center p-2">币种</th>
                                    <th className="text-center p-2">行情</th>
                                    <th className="text-center p-2">时段</th>
                                    <th className="text-center p-2">胜率</th>
                                    <th className="text-center p-2">信号</th>
                                    <th className="text-left p-2">指令</th>
                                    <th className="text-right p-2 rounded-tr">操作</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {filteredLibrary.map(s => {
                                    const parsed = parseComposition(s.composition);
                                    const strategyName = parsed.strategy;
                                    const isLong = strategyName.includes('超卖') || strategyName.includes('下轨') || strategyName.includes('急跌');
                                    return (
                                      <tr key={s.id} className="border-b border-border/50 hover:bg-muted/30">
                                        <td className="p-2">
                                          <div className="flex items-center gap-2">
                                            <span className={clsx(
                                              'text-[10px] px-1 py-0.5 rounded',
                                              isLong ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                            )}>
                                              {isLong ? '多' : '空'}
                                            </span>
                                            <span className="font-mono text-xs">{strategyName}</span>
                                          </div>
                                        </td>
                                        <td className="p-2 text-center">
                                          <span className={clsx(
                                            'text-[10px] px-1.5 py-0.5 rounded font-mono',
                                            s.symbol === 'ETHUSDT' ? 'bg-purple-500/20 text-purple-400' : 'bg-orange-500/20 text-orange-400'
                                          )}>
                                            {s.symbol === 'ETHUSDT' ? 'ETH' : 'BTC'}
                                          </span>
                                        </td>
                                        <td className="p-2 text-center">
                                          <span className={clsx(
                                            'text-xs px-1.5 py-0.5 rounded',
                                            regimeConfig[parsed.regime]?.bg || 'bg-muted',
                                            regimeConfig[parsed.regime]?.color || 'text-muted-foreground'
                                          )}>
                                            {regimeConfig[parsed.regime]?.label || parsed.regime}
                                          </span>
                                        </td>
                                        <td className="p-2 text-center">
                                          <span className={clsx(
                                            'text-xs px-1.5 py-0.5 rounded',
                                            sessionConfig[parsed.session]?.bg || 'bg-muted',
                                            sessionConfig[parsed.session]?.color || 'text-muted-foreground'
                                          )}>
                                            {sessionConfig[parsed.session]?.label || parsed.session}
                                          </span>
                                        </td>
                                        <td className="p-2 text-center">
                                          <span className={clsx(
                                            'font-mono',
                                            (s.metrics?.winRate || 0) >= 60 ? 'text-bull' : 'text-muted-foreground'
                                          )}>
                                            {s.metrics?.winRate?.toFixed?.(1) || '-'}%
                                          </span>
                                        </td>
                                        <td className="p-2 text-center text-muted-foreground">{s.metrics?.signals ?? '-'}</td>
                                        <td className="p-2">
                                          <button
                                            onClick={() => openInstructionEditor(s)}
                                            className="px-2 py-0.5 text-xs rounded bg-muted hover:bg-muted/80"
                                          >
                                            {s.aiInstruction ? '查看/编辑' : '未设置'}
                                          </button>
                                        </td>
                                        <td className="p-2 text-right space-x-2">
                                          <button onClick={() => addLibraryItemToDeepSim(s)} className="px-2 py-0.5 text-xs rounded bg-accent text-white hover:bg-accent/90">模拟</button>
                                          <button onClick={() => removeFromStrategyLibrary(s.id)} className="px-2 py-0.5 text-xs rounded bg-bear text-white hover:bg-bear/90">删除</button>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </>
                        );
                      })()}
                    </>
                  )}
                </div>

                {/* 指令编辑弹窗 */}
                {instructionModalStrategy && (
                  <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
                    <div className="w-[720px] max-w-[95vw] bg-card border border-border rounded-lg shadow-xl">
                      <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                        <h3 className="font-semibold">编辑指令 - <span className="font-mono text-xs">{instructionModalStrategy.composition}</span></h3>
                        <button onClick={() => setInstructionModalStrategy(null)} className="text-muted-foreground hover:text-foreground">✕</button>
                      </div>
                      <div className="p-4">
                        <p className="text-xs text-muted-foreground mb-2">以 JSON 形式编辑（包含 lossFeatures/winFeatures/rejectConditions/approveConditions/summary）</p>
                        <textarea
                          value={editingInstruction}
                          onChange={e => setEditingInstruction(e.target.value)}
                          className="w-full h-72 bg-muted rounded p-2 font-mono text-xs outline-none"
                        />
                      </div>
                      <div className="px-4 py-3 border-t border-border flex items-center justify-end gap-2">
                        <button onClick={() => setInstructionModalStrategy(null)} className="px-3 py-1.5 bg-muted rounded">取消</button>
                        <button onClick={saveInstructionEditor} className="px-3 py-1.5 bg-bull text-white rounded">保存</button>
                      </div>
                    </div>
                  </div>
                )}
              </Card>
            )}

            {/* 深度模拟模式 - 右侧结果区 */}
            {mode === 'deepSim' && (
              <Card className="flex-1 flex flex-col overflow-hidden">
                {/* ====== 运行中策略的交易详情 ====== */}
                {deepSimListTab === 'running' && selectedRunningStrategy ? (
                  <>
                    {/* 策略信息头部 */}
                    <div className="px-4 py-3 border-b border-border bg-card">
                      <div className="flex items-center gap-3 flex-wrap">
                        <span className="text-sm text-muted-foreground">运行中策略:</span>
                        <span className="font-mono text-sm font-medium">
                          {selectedRunningStrategy.name}
                        </span>
                        <span className="h-4 w-px bg-border" />
                        <span className={clsx(
                          "text-xs px-1.5 py-0.5 rounded font-mono",
                          selectedRunningStrategy._symbol?.includes('ETH') 
                            ? "bg-purple-500/20 text-purple-400" 
                            : "bg-orange-500/20 text-orange-400"
                        )}>
                          {selectedRunningStrategy._symbol || 'BTC'}
                        </span>
                        <span className="h-4 w-px bg-border" />
                        <span className={clsx(
                          'text-xs px-1.5 py-0.5 rounded font-medium',
                          selectedRunningStrategy.direction === 'long' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                        )}>
                          {selectedRunningStrategy.direction === 'long' ? 'CALL 做多' : 'PUT 做空'}
                        </span>
                        <span className="h-4 w-px bg-border" />
                        <span className="text-xs text-muted-foreground">周期:</span>
                        <span className="text-xs px-1.5 py-0.5 rounded bg-accent/20 text-accent font-mono font-medium">
                          {selectedRunningStrategy.holdingPeriod || '10m'}
                        </span>
                        <span className="h-4 w-px bg-border" />
                        <span className="text-xs text-muted-foreground">胜率:</span>
                        <span className={clsx(
                          "text-sm font-mono font-medium",
                          selectedRunningStrategy.historicalWinRate >= 65 ? "text-bull" : "text-muted-foreground"
                        )}>
                          {selectedRunningStrategy.historicalWinRate}%
                        </span>
                      </div>
                      {selectedRunningStrategy.description && (
                        <p className="text-xs text-muted-foreground mt-2">
                          {selectedRunningStrategy.description}
                        </p>
                      )}
                    </div>
                    
                    {/* 表头 */}
                    <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                      <h2 className="font-semibold">交易详情</h2>
                      <div className="flex items-center gap-2">
                        {runningStrategyTrades.length > 0 && (
                          <span className="text-sm text-muted-foreground">
                            共 {runningStrategyTrades.length} 笔交易
                          </span>
                        )}
                        <button
                          onClick={() => setSelectedRunningStrategy(null)}
                          className="text-xs text-muted-foreground hover:text-foreground"
                        >
                          返回
                        </button>
                      </div>
                    </div>
                    
                    {/* 交易表格 */}
                    <div className="flex-1 overflow-auto">
                      {runningStrategyTradesLoading ? (
                        <div className="flex items-center justify-center h-full">
                          <div className="text-center">
                            <div className="animate-spin w-10 h-10 border-2 border-accent border-t-transparent rounded-full mx-auto mb-3" />
                            <p className="text-muted-foreground">加载交易记录...</p>
                          </div>
                        </div>
                      ) : runningStrategyTrades.length === 0 ? (
                        <div className="flex items-center justify-center h-full text-muted-foreground">
                          暂无交易记录
                        </div>
                      ) : (
                        <table className="w-full text-sm">
                          <thead className="sticky top-0 bg-card border-b border-border z-10">
                            <tr>
                              <th className="text-left p-2 font-medium">时间</th>
                              <th className="text-center p-2 font-medium">方向</th>
                              <th className="text-center p-2 font-medium">结果</th>
                              <th className="text-right p-2 font-medium">入场价</th>
                              <th className="text-right p-2 font-medium">出场价</th>
                              <th className="text-right p-2 font-medium">盈亏</th>
                              <th className="text-center p-2 font-medium">RSI</th>
                              <th className="text-center p-2 font-medium">行情</th>
                            </tr>
                          </thead>
                          <tbody>
                            {runningStrategyTrades.map(trade => (
                              <tr
                                key={trade.id}
                                className="border-b border-border/50 hover:bg-muted/30 transition-colors"
                              >
                                <td className="p-2 font-mono text-xs">
                                  {new Date(trade.entryTime).toLocaleString('zh-CN', {
                                    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
                                  })}
                                </td>
                                <td className="p-2 text-center">
                                  <span className={clsx(
                                    'px-1.5 py-0.5 rounded text-[10px]',
                                    trade.direction === 'CALL' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                  )}>
                                    {trade.direction}
                                  </span>
                                </td>
                                <td className="p-2 text-center">
                                  <span className={clsx(
                                    'px-1.5 py-0.5 rounded text-[10px] font-medium',
                                    trade.result === 'WIN' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                  )}>
                                    {trade.result === 'WIN' ? '胜' : '负'}
                                  </span>
                                </td>
                                <td className="p-2 text-right font-mono text-xs">
                                  {trade.entryPrice?.toFixed(2) || '-'}
                                </td>
                                <td className="p-2 text-right font-mono text-xs">
                                  {trade.exitPrice?.toFixed(2) || '-'}
                                </td>
                                <td className={clsx("p-2 text-right font-mono", trade.pnl >= 0 ? 'text-bull' : 'text-bear')}>
                                  {trade.pnl >= 0 ? '+' : ''}{trade.pnl?.toFixed(1) || '0'}
                                </td>
                                <td className="p-2 text-center font-mono text-xs">
                                  {trade.indicators?.rsi?.toFixed(0) || '-'}
                                </td>
                                <td className="p-2 text-center text-xs">
                                  <span className={clsx(
                                    'px-1.5 py-0.5 rounded',
                                    trade.indicators?.regime === 'BULLISH' ? 'bg-bull/20 text-bull' :
                                    trade.indicators?.regime === 'BEARISH' ? 'bg-bear/20 text-bear' :
                                    'bg-neutral/20 text-neutral'
                                  )}>
                                    {trade.indicators?.regime === 'BULLISH' ? '上涨' :
                                     trade.indicators?.regime === 'BEARISH' ? '下跌' : '震荡'}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </>
                ) : (
                  /* ====== 原有的深度模拟内容 ====== */
                  <>
                {/* ====== 固定区域: 策略信息 + 统计 + AI分析 ====== */}
                <div className="shrink-0">
                {/* 当前策略详情 */}
                {selectedDeepSimStrategy && (
                  <div className="px-4 py-2 border-b border-border bg-card">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className="text-sm text-muted-foreground">当前策略:</span>
                      <span className="font-mono text-sm font-medium">
                        {parseComposition(selectedDeepSimStrategy.composition).strategy}
                      </span>
                      <span className="h-4 w-px bg-border" />
                      <span className="text-sm text-muted-foreground">币种:</span>
                      <span className={clsx(
                        'text-xs px-1.5 py-0.5 rounded font-mono font-medium',
                        selectedDeepSimStrategy.symbol === 'ETHUSDT' ? 'bg-purple-500/20 text-purple-400' : 'bg-orange-500/20 text-orange-400'
                      )}>
                        {selectedDeepSimStrategy.symbol === 'ETHUSDT' ? 'ETH' : 'BTC'}
                      </span>
                      <span className="h-4 w-px bg-border" />
                      <span className="text-sm text-muted-foreground">行情:</span>
                      <span className={clsx(
                        'text-xs px-1.5 py-0.5 rounded',
                        regimeConfig[parseComposition(selectedDeepSimStrategy.composition).regime]?.bg || 'bg-muted',
                        regimeConfig[parseComposition(selectedDeepSimStrategy.composition).regime]?.color || 'text-muted-foreground'
                      )}>
                        {regimeConfig[parseComposition(selectedDeepSimStrategy.composition).regime]?.label || parseComposition(selectedDeepSimStrategy.composition).regime}
                      </span>
                      <span className="h-4 w-px bg-border" />
                      <span className="text-sm text-muted-foreground">时段:</span>
                      <span className={clsx(
                        'text-xs px-1.5 py-0.5 rounded',
                        sessionConfig[parseComposition(selectedDeepSimStrategy.composition).session]?.bg || 'bg-muted',
                        sessionConfig[parseComposition(selectedDeepSimStrategy.composition).session]?.color || 'text-muted-foreground'
                      )}>
                        {sessionConfig[parseComposition(selectedDeepSimStrategy.composition).session]?.label || parseComposition(selectedDeepSimStrategy.composition).session}
                      </span>
                      <span className="h-4 w-px bg-border" />
                      <span className="text-sm text-muted-foreground">方向:</span>
                      {(() => {
                        const strategy = parseComposition(selectedDeepSimStrategy.composition).strategy;
                        const isLong = strategy.includes('超卖') || strategy.includes('下轨') || strategy.includes('急跌');
                        return (
                          <span className={clsx(
                            'text-xs px-1.5 py-0.5 rounded font-medium',
                            isLong ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                          )}>
                            {isLong ? 'CALL 做多' : 'PUT 做空'}
                          </span>
                        );
                      })()}
                      <span className="h-4 w-px bg-border" />
                      <span className="text-sm text-muted-foreground">周期:</span>
                      <span className="text-xs px-1.5 py-0.5 rounded bg-muted font-mono font-medium">
                        {selectedDeepSimStrategy.holdBars || 10}分钟
                      </span>
                      {/* 因子参数 */}
                      {selectedDeepSimStrategy.paramsDesc && (
                        <>
                          <span className="h-4 w-px bg-border" />
                          <span className="text-sm text-muted-foreground">参数:</span>
                          <span className="text-xs px-1.5 py-0.5 rounded bg-muted font-mono">
                            {selectedDeepSimStrategy.paramsDesc}
                          </span>
                        </>
                      )}
                      {/* 如果没有 paramsDesc，尝试从 params 显示 */}
                      {!selectedDeepSimStrategy.paramsDesc && selectedDeepSimStrategy.params && Object.keys(selectedDeepSimStrategy.params).length > 0 && (
                        <>
                          <span className="h-4 w-px bg-border" />
                          <span className="text-sm text-muted-foreground">参数:</span>
                          {Object.entries(selectedDeepSimStrategy.params).map(([key, value]) => (
                            <span key={key} className="text-xs px-1.5 py-0.5 rounded bg-muted font-mono">
                              {key}={typeof value === 'number' ? (Number.isInteger(value) ? value : value.toFixed(2)) : value}
                            </span>
                          ))}
                        </>
                      )}
                    </div>
                  </div>
                )}
                
                {/* 回测统计 - 放在交易详情上方 */}
                {deepSimStats && (
                  <div className="px-4 py-2 border-b border-border bg-muted/30">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-6">
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-muted-foreground">总交易</span>
                          <span className="font-mono font-medium">{deepSimStats.total}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-muted-foreground">胜/负</span>
                          <span className="font-mono">
                            <span className="text-bull font-medium">{deepSimStats.wins}</span>
                            <span className="text-muted-foreground">/</span>
                            <span className="text-bear font-medium">{deepSimStats.losses}</span>
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-muted-foreground">胜率</span>
                          <span className={clsx("font-mono font-bold", deepSimStats.winRate >= 60 ? "text-bull" : "text-muted-foreground")}>
                            {deepSimStats.winRate.toFixed(1)}%
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-muted-foreground">模拟盈亏</span>
                          <span className={clsx("font-mono font-bold", deepSimStats.pnl >= 0 ? "text-bull" : "text-bear")}>
                            {deepSimStats.pnl >= 0 ? '+' : ''}{deepSimStats.pnl.toFixed(1)}
                          </span>
                        </div>
                      </div>
                      {/* 审核指令 + 分析特征按钮 */}
                      <div className="flex items-center gap-2">
                        {/* 审核指令按钮 - 可以直接编辑指令而不需要AI分析 */}
                        <button
                          onClick={() => {
                            // 如果已有分析结果，使用现有的；否则创建空模板
                            const currentAnalysis = lossPattern?.aiAnalysis || {
                              lossFeatures: [],
                              winFeatures: [],
                              rejectConditions: [],
                              approveConditions: [],
                              summary: ""
                            };
                            setEditingAiJson(JSON.stringify(currentAnalysis, null, 2));
                            setShowAiJsonEditor(true);
                          }}
                          className="px-3 py-1.5 text-sm rounded-md transition-colors bg-muted text-foreground hover:bg-muted/80 border border-border"
                        >
审核指令
                        </button>
                        <button
                          onClick={handleAnalyzeLossPattern}
                          disabled={lossPatternLoading}
                          className={clsx(
                            "px-3 py-1.5 text-sm rounded-md transition-colors",
                            lossPattern?.aiAnalysis 
                              ? "bg-bull/20 text-bull border border-bull/30" 
                              : "bg-accent text-white hover:bg-accent/90",
                            lossPatternLoading && "opacity-50"
                          )}
                        >
{lossPatternLoading ? '分析中...' : lossPattern?.aiAnalysis ? '已分析' : 'AI特征分析'}
                        </button>
                        {lossPattern?.aiAnalysis && (
                          <span className="text-xs text-muted-foreground max-w-[200px] truncate">
                            {lossPattern.aiAnalysis.rejectConditions.length > 0 
                              ? `${lossPattern.aiAnalysis.rejectConditions.length}条拒绝规则` 
                              : '无拒绝规则'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
                
                {/* AI 分析结果展示 - 支持编辑 */}
                {lossPattern?.aiAnalysis && (
                  <div className="mx-4 my-2 p-3 rounded-lg border border-accent/30 bg-accent/5 max-h-[180px] overflow-auto">
                    <div className="flex items-center justify-between mb-3">
<h3 className="font-semibold text-accent">
                        AI 策略分析结果
                      </h3>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => {
                            setEditingAiJson(JSON.stringify(lossPattern.aiAnalysis, null, 2));
                            setShowAiJsonEditor(true);
                          }}
                          className="text-xs text-accent hover:underline"
                        >
编辑JSON
                        </button>
                        <button
                          onClick={() => setLossPattern(null)}
                          className="text-xs text-muted-foreground hover:text-foreground"
                        >
                          清除
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4 text-sm">
                      {/* 失败特征 */}
                      <div className="space-y-2">
<h4 className="font-medium text-bear">
                          失败特征
                        </h4>
                        <ul className="space-y-1">
                          {lossPattern.aiAnalysis.lossFeatures.map((f, i) => (
                            <li key={i} className="text-muted-foreground text-xs pl-4 relative before:content-['•'] before:absolute before:left-1">
                              {f}
                            </li>
                          ))}
                        </ul>
                      </div>
                      {/* 成功特征 */}
                      <div className="space-y-2">
<h4 className="font-medium text-bull">
                          成功特征
                        </h4>
                        <ul className="space-y-1">
                          {lossPattern.aiAnalysis.winFeatures.map((f, i) => (
                            <li key={i} className="text-muted-foreground text-xs pl-4 relative before:content-['•'] before:absolute before:left-1">
                              {f}
                            </li>
                          ))}
                        </ul>
                      </div>
                      {/* 拒绝条件 */}
                      <div className="space-y-2">
<h4 className="font-medium text-bear">
                          拒绝条件
                        </h4>
                        <ul className="space-y-1">
                          {lossPattern.aiAnalysis.rejectConditions.map((c, i) => (
                            <li key={i} className="text-xs pl-4 relative before:content-['•'] before:absolute before:left-1 text-bear/80">
                              {c}
                            </li>
                          ))}
                        </ul>
                      </div>
                      {/* 批准条件 */}
                      <div className="space-y-2">
<h4 className="font-medium text-bull">
                          批准条件
                        </h4>
                        <ul className="space-y-1">
                          {lossPattern.aiAnalysis.approveConditions.map((c, i) => (
                            <li key={i} className="text-xs pl-4 relative before:content-['•'] before:absolute before:left-1 text-bull/80">
                              {c}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                    {/* 总结 + 按钮 */}
                    <div className="mt-3 pt-3 border-t border-accent/20 flex items-center justify-between">
                      <div className="flex-1 mr-4">
                        <span className="text-xs text-muted-foreground">总结: </span>
                        <span className="text-sm">{lossPattern.aiAnalysis.summary}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(JSON.stringify(lossPattern.aiAnalysis, null, 2));
                            showToast('已复制到剪贴板');
                          }}
                          className="px-3 py-1.5 bg-muted text-foreground text-sm rounded-md hover:bg-muted/80 transition-colors"
                        >
复制JSON
                        </button>
                        <button
                          onClick={handleSaveStrategyWithAI}
                          className="px-4 py-1.5 bg-bull text-white text-sm rounded-md hover:bg-bull/90 transition-colors flex items-center gap-1.5"
                        >
保存策略
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                </div>
                {/* ====== 结束固定区域 ====== */}
                
                {/* ====== 滚动区域: 操作栏 + 交易详情表格 ====== */}
                <div className="flex-1 flex flex-col overflow-hidden">
                {/* 操作栏 */}
                {selectedDeepSimTrades.size > 0 && (
                  <div className="px-4 py-2 bg-accent/10 border-b border-accent/30 flex items-center gap-3 flex-wrap">
                    <span className="text-sm text-accent font-medium">
                      已选中 {selectedDeepSimTrades.size} 笔交易
                    </span>
                    <button
                      onClick={handleDeepSimBatchAIDecision}
                      disabled={!!deepSimAiLoading}
                      className="px-3 py-1 bg-accent text-white text-sm rounded-md hover:bg-accent/90 transition-colors disabled:opacity-50"
                    >
                      {deepSimAiLoading === 'batch-decision' ? '处理中...' : 'AI决策'}
                    </button>
                    <button
                      onClick={handleDeepSimBatchAIReview}
                      disabled={!!deepSimAiLoading}
                      className="px-3 py-1 bg-accent text-white text-sm rounded-md hover:bg-accent/90 transition-colors disabled:opacity-50"
                    >
                      {deepSimAiLoading === 'batch-review' ? '处理中...' : 'AI总结'}
                    </button>
                    <button
                      onClick={handleDeepSimSaveToLance}
                      disabled={deepSimSaveLoading}
                      className="px-3 py-1 bg-bull text-white text-sm rounded-md hover:bg-bull/90 transition-colors disabled:opacity-50"
                    >
                      {deepSimSaveLoading ? '保存中...' : '保存到LanceDB'}
                    </button>
                    <button
                      onClick={() => {
                        if (!deepSimResult) return;
                        const selectedTrades = deepSimResult.trades.filter(t => selectedDeepSimTrades.has(t.id));
                        const f = (v: any, d = 1) => (v != null && typeof v === 'number') ? v.toFixed(d) : '-';
                        const copyText = selectedTrades.map(trade => {
                          const ai = deepSimAiResults[trade.id];
                          const i = trade.indicators;
                          const regime = i.regime === 'BULLISH' ? '涨' : i.regime === 'BEARISH' ? '跌' : '震';
                          const session = i.session === 'us' ? '美' : i.session === 'asia' ? '亚' : i.session === 'europe' ? '欧' : '晚';
                          const result = trade.result === 'WIN' ? '胜' : '负';
                          const aiDecision = ai?.decision?.approved ? '同意' : ai?.decision ? '拒绝' : '';
                          const aiReason = ai?.decision?.reason || '';
                          const aiReview = ai?.review?.summary || '';
                          // 紧凑格式: 时间|价格|行情|时段|方向|结果|盈亏|AI|RSI|RSIΔ|位置|M5|M10|BB宽|ATR|...
                          return [
                            new Date(trade.entryTime).toLocaleString('zh-CN', {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}),
                            trade.entryPrice.toFixed(0),
                            regime, session, trade.direction, result, trade.pnl.toFixed(1),
                            aiDecision, aiReason ? `"${aiReason}"` : '',
                            f(i.rsi,0), f(i.rsiChange,1), f(i.priceVsBBMid,2),
                            f(i.mom5,2), f(i.mom10,2), f(i.bbWidth,1), f(i.atrPercent,2),
                            f(i.volRatio,1), f(i.distToHigh,2), f(i.distToLow,2),
                            f(i.macdHist,0), f(i.willr,0), f(i.stochK,0),
                            f(i.adx,0), f(i.cci,0), f(i.priceVsEma20,2),
                            f(i.upperWick,0), f(i.lowerWick,0), f(i.bodyRatio,0),
                            aiReview ? `"${aiReview}"` : '',
                          ].join('\t');
                        });
                        // 表头
                        const header = '时间\t价格\t行情\t时段\t方向\t结果\t盈亏\tAI\t理由\tRSI\tRSIΔ\t位置\tM5\tM10\tBB宽\tATR\t量比\t距高\t距低\tMACD\tW%R\tStK\tADX\tCCI\tvsEMA\t上影\t下影\t实体\t总结';
                        navigator.clipboard.writeText(header + '\n' + copyText.join('\n'));
                        showToast(`已复制 ${selectedTrades.length} 笔交易`);
                      }}
                      className="px-3 py-1 bg-accent/80 text-white text-sm rounded-md hover:bg-accent/70 transition-colors"
                    >
                      复制
                    </button>
                    <button
                      onClick={() => setSelectedDeepSimTrades(new Set())}
                      className="px-3 py-1 bg-muted text-muted-foreground text-sm rounded-md hover:bg-muted/80 transition-colors"
                    >
                      取消选择
                    </button>
                  </div>
                )}
                
                {/* 表头 */}
                <div className="px-4 py-2 border-b border-border flex items-center justify-between shrink-0">
                  <h2 className="font-semibold">交易详情</h2>
                  {deepSimResult && (
                    <span className="text-sm text-muted-foreground">
                      共 {deepSimResult.trades.length} 笔交易
                    </span>
                  )}
                </div>
                
                {/* 表格 - 横向滚动 */}
                <div className="flex-1 overflow-auto">
                  {deepSimLoading ? (
                    <div className="flex items-center justify-center h-full">
                      <div className="text-center">
                        <div className="animate-spin w-10 h-10 border-2 border-accent border-t-transparent rounded-full mx-auto mb-3" />
                        <p className="text-muted-foreground">正在回测中...</p>
                      </div>
                    </div>
                  ) : !deepSimResult ? (
                    <div className="flex items-center justify-center h-full text-muted-foreground">
                      {selectedDeepSimStrategy ? '点击「运行回测」开始' : '请先选择一个策略'}
                    </div>
                  ) : deepSimResult.trades.length === 0 ? (
                    <div className="flex items-center justify-center h-full text-muted-foreground">
                      该时间范围内无交易信号
                    </div>
                  ) : (
                    <table className="text-sm min-w-[2400px]">
                      <thead className="sticky top-0 bg-card border-b border-border z-10">
                        <tr>
                          <th className="w-8 p-1.5 sticky left-0 bg-card z-20">
                            <input
                              type="checkbox"
                              checked={selectedDeepSimTrades.size === deepSimResult.trades.length && deepSimResult.trades.length > 0}
                              onChange={toggleDeepSimSelectAll}
                              className="accent-accent cursor-pointer"
                            />
                          </th>
                          <th className="text-left p-1.5 font-medium whitespace-nowrap sticky left-8 bg-card z-20">时间</th>
                          <th className="text-right p-1.5 font-medium" title="开仓价格">开仓价</th>
                          <th className="text-center p-1.5 font-medium">行情</th>
                          <th className="text-center p-1.5 font-medium">时段</th>
                          <th className="text-center p-1.5 font-medium">方向</th>
                          <th className="text-center p-1.5 font-medium">结果</th>
                          <th className="text-right p-1.5 font-medium">盈亏</th>
                          <th className="text-center p-1.5 font-medium">AI决策</th>
                          <th className="text-left p-1.5 font-medium min-w-[160px]">决策理由</th>
                          <th className="text-left p-1.5 font-medium min-w-[160px]">AI总结</th>
                          {/* 指标区 */}
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="14周期RSI">RSI</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="RSI变化">RSIΔ</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="价格距离BB中轨%">位置%</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="5期动量%">Mom5</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="10期动量%">Mom10</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="布林带宽度%">BB宽</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="ATR%">ATR%</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="成交量/20均量">量比</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="距离1小时高点%">距1h高</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="距离1小时低点%">距1h低</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="MACD柱">MACD</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="Williams%R (-100~0)">W%R</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="Stochastic %K">StochK</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="ADX趋势强度">ADX</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="CCI指标">CCI</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="价格距离EMA20%">vsEMA</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="上影线占比%">上影</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="下影线占比%">下影</th>
                          <th className="text-center p-1.5 font-medium text-muted-foreground" title="实体占比%">实体</th>
                        </tr>
                      </thead>
                      <tbody>
                        {deepSimResult.trades.map(trade => {
                          const isSelected = selectedDeepSimTrades.has(trade.id);
                          const aiData = deepSimAiResults[trade.id];
                          
                          return (
                            <tr
                              key={trade.id}
                              className={clsx(
                                "border-b border-border/50 hover:bg-muted/30 transition-colors",
                                isSelected && "bg-accent/10"
                              )}
                            >
                              {/* 固定列: 复选框 + 时间 */}
                              <td className="p-1.5 text-center sticky left-0 bg-card">
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => toggleDeepSimTrade(trade.id)}
                                  className="accent-accent cursor-pointer"
                                />
                              </td>
                              <td className="p-1.5 font-mono text-xs whitespace-nowrap sticky left-8 bg-card">
                                {new Date(trade.entryTime).toLocaleString('zh-CN', {
                                  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
                                })}
                              </td>
                              {/* 开仓价 */}
                              <td className="p-1.5 text-right font-mono text-xs">
                                {trade.entryPrice.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                              </td>
                              {/* 行情/时段/方向/结果/盈亏 */}
                              <td className="p-1.5 text-center text-xs">
                                <span className={clsx(
                                  'px-1 py-0.5 rounded text-[10px]',
                                  trade.indicators.regime === 'BULLISH' ? 'bg-bull/20 text-bull' :
                                  trade.indicators.regime === 'BEARISH' ? 'bg-bear/20 text-bear' :
                                  'bg-neutral/20 text-neutral'
                                )}>
                                  {trade.indicators.regime === 'BULLISH' ? '上涨' :
                                   trade.indicators.regime === 'BEARISH' ? '下跌' : '震荡'}
                                </span>
                              </td>
                              <td className="p-1.5 text-center text-xs">
                                <span className="px-1 py-0.5 rounded bg-muted text-muted-foreground text-[10px]">
                                  {trade.indicators.session === 'us' ? '美盘' :
                                   trade.indicators.session === 'asia' ? '亚盘' :
                                   trade.indicators.session === 'europe' ? '欧盘' : '晚盘'}
                                </span>
                              </td>
                              <td className="p-1.5 text-center">
                                <span className={clsx(
                                  'px-1 py-0.5 rounded text-[10px]',
                                  trade.direction === 'CALL' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                )}>
                                  {trade.direction}
                                </span>
                              </td>
                              <td className="p-1.5 text-center">
                                <span className={clsx(
                                  'px-1 py-0.5 rounded text-[10px] font-medium',
                                  trade.result === 'WIN' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                )}>
                                  {trade.result === 'WIN' ? '胜' : '负'}
                                </span>
                              </td>
                              <td className={clsx("p-1.5 text-right font-mono text-xs", trade.pnl >= 0 ? 'text-bull' : 'text-bear')}>
                                {trade.pnl >= 0 ? '+' : ''}{trade.pnl.toFixed(1)}
                              </td>
                              {/* AI 决策区 */}
                              <td className="p-1.5 text-center">
                                {aiData?.decision ? (
                                  <span className={clsx(
                                    'px-1.5 py-0.5 rounded text-[10px]',
                                    aiData.decision.approved ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                                  )}>
                                    {aiData.decision.approved ? '同意' : '拒绝'}
                                  </span>
                                ) : (
                                  <button
                                    onClick={() => handleDeepSimAIDecision(trade)}
                                    disabled={!!deepSimAiLoading}
                                    className="text-[10px] text-accent hover:underline disabled:opacity-50"
                                  >
                                    {deepSimAiLoading === trade.id + '-decision' ? '...' : '获取'}
                                  </button>
                                )}
                              </td>
                              <td className="p-1.5 text-left text-xs text-muted-foreground">
                                {aiData?.decision?.reason ? (
                                  <span className="line-clamp-1" title={aiData.decision.reason}>
                                    {aiData.decision.reason.length > 20 ? aiData.decision.reason.slice(0, 20) + '...' : aiData.decision.reason}
                                  </span>
                                ) : '-'}
                              </td>
                              <td className="p-1.5 text-left text-xs text-muted-foreground">
                                {aiData?.review ? (
                                  <span className="line-clamp-2" title={aiData.review.summary}>
                                    {aiData.review.summary}
                                  </span>
                                ) : (
                                  <button
                                    onClick={() => handleDeepSimAIReview(trade)}
                                    disabled={!!deepSimAiLoading}
                                    className="text-[10px] text-accent hover:underline disabled:opacity-50"
                                  >
                                    {deepSimAiLoading === trade.id + '-review' ? '...' : '获取'}
                                  </button>
                                )}
                              </td>
                              {/* 指标区 - 全部显示 */}
                              <td className="p-1.5 text-center font-mono text-xs">
                                {trade.indicators.rsi?.toFixed(0) || '-'}
                              </td>
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.rsiChange ?? 0) > 0 ? 'text-bull' : (trade.indicators.rsiChange ?? 0) < 0 ? 'text-bear' : ''
                              )}>
                                {trade.indicators.rsiChange != null ? (trade.indicators.rsiChange > 0 ? '+' : '') + trade.indicators.rsiChange.toFixed(1) : '-'}
                              </td>
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.priceVsBBMid ?? 0) > 0 ? 'text-bull' : (trade.indicators.priceVsBBMid ?? 0) < 0 ? 'text-bear' : ''
                              )}>
                                {trade.indicators.priceVsBBMid != null ? trade.indicators.priceVsBBMid.toFixed(2) : '-'}
                              </td>
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                trade.indicators.mom5 > 0 ? 'text-bull' : trade.indicators.mom5 < 0 ? 'text-bear' : ''
                              )}>
                                {trade.indicators.mom5 != null ? (trade.indicators.mom5 > 0 ? '+' : '') + trade.indicators.mom5.toFixed(2) : '-'}
                              </td>
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                trade.indicators.mom10 > 0 ? 'text-bull' : trade.indicators.mom10 < 0 ? 'text-bear' : ''
                              )}>
                                {trade.indicators.mom10 != null ? (trade.indicators.mom10 > 0 ? '+' : '') + trade.indicators.mom10.toFixed(2) : '-'}
                              </td>
                              <td className="p-1.5 text-center font-mono text-xs">
                                {trade.indicators.bbWidth?.toFixed(1) || '-'}
                              </td>
                              <td className="p-1.5 text-center font-mono text-xs">
                                {trade.indicators.atrPercent?.toFixed(2) || '-'}
                              </td>
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                trade.indicators.volRatio > 1.5 ? 'text-bull' : trade.indicators.volRatio < 0.7 ? 'text-bear' : ''
                              )}>
                                {trade.indicators.volRatio?.toFixed(1) || '-'}
                              </td>
                              {/* 1小时高低点 */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.distToHigh ?? 0) < 0.3 ? 'text-bear' : ''  // 接近1h高显示红色
                              )}>
                                {trade.indicators.distToHigh != null ? trade.indicators.distToHigh.toFixed(2) : '-'}
                              </td>
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.distToLow ?? 0) < 0.3 ? 'text-bull' : ''  // 接近1h低显示绿色
                              )}>
                                {trade.indicators.distToLow != null ? trade.indicators.distToLow.toFixed(2) : '-'}
                              </td>
                              {/* MACD柱 */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.macdHist ?? 0) > 0 ? 'text-bull' : (trade.indicators.macdHist ?? 0) < 0 ? 'text-bear' : ''
                              )}>
                                {trade.indicators.macdHist != null ? trade.indicators.macdHist.toFixed(0) : '-'}
                              </td>
                              {/* Williams %R */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.willr ?? -50) > -20 ? 'text-bear' : (trade.indicators.willr ?? -50) < -80 ? 'text-bull' : ''
                              )}>
                                {trade.indicators.willr != null ? trade.indicators.willr.toFixed(0) : '-'}
                              </td>
                              {/* Stochastic K */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.stochK ?? 50) > 80 ? 'text-bear' : (trade.indicators.stochK ?? 50) < 20 ? 'text-bull' : ''
                              )}>
                                {trade.indicators.stochK != null ? trade.indicators.stochK.toFixed(0) : '-'}
                              </td>
                              {/* ADX */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.adx ?? 0) > 25 ? 'text-accent' : ''
                              )}>
                                {trade.indicators.adx != null ? trade.indicators.adx.toFixed(0) : '-'}
                              </td>
                              {/* CCI */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.cci ?? 0) > 100 ? 'text-bear' : (trade.indicators.cci ?? 0) < -100 ? 'text-bull' : ''
                              )}>
                                {trade.indicators.cci != null ? trade.indicators.cci.toFixed(0) : '-'}
                              </td>
                              {/* vs EMA20 */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.priceVsEma20 ?? 0) > 0 ? 'text-bull' : (trade.indicators.priceVsEma20 ?? 0) < 0 ? 'text-bear' : ''
                              )}>
                                {trade.indicators.priceVsEma20 != null ? trade.indicators.priceVsEma20.toFixed(2) : '-'}
                              </td>
                              {/* 上影线 */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.upperWick ?? 0) > 30 ? 'text-bear' : ''
                              )}>
                                {trade.indicators.upperWick != null ? trade.indicators.upperWick.toFixed(0) : '-'}
                              </td>
                              {/* 下影线 */}
                              <td className={clsx(
                                "p-1.5 text-center font-mono text-xs",
                                (trade.indicators.lowerWick ?? 0) > 30 ? 'text-bull' : ''
                              )}>
                                {trade.indicators.lowerWick != null ? trade.indicators.lowerWick.toFixed(0) : '-'}
                              </td>
                              {/* 实体占比 */}
                              <td className="p-1.5 text-center font-mono text-xs">
                                {trade.indicators.bodyRatio != null ? trade.indicators.bodyRatio.toFixed(0) : '-'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
                </div>
                {/* ====== 结束滚动区域 ====== */}
                  </>
                )}
              </Card>
            )}

            {/* 智能挖掘模式 - 结果区域 */}
            {mode === 'smart' && (
              <Card className="flex-1 flex flex-col overflow-hidden">
                {/* 标签栏 */}
                <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                  <h2 className="font-semibold">挖掘结果</h2>
                  
                  {/* 统计 */}
                  {stats && (
                    <div className="flex items-center gap-4 text-sm">
                      <div>
                        <span className="text-muted-foreground">最佳胜率 </span>
                        <span className="font-mono font-bold text-bull">{stats.bestWinRate.toFixed(1)}%</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">找到 </span>
                        <span className="font-mono font-bold">{stats.totalCombos}</span>
                        <span className="text-muted-foreground"> 个策略</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* 结果区域 */}
                {loading ? (
                  <div className="flex-1 flex items-center justify-center">
                    <div className="text-center">
                      <div className="animate-spin w-10 h-10 border-2 border-accent border-t-transparent rounded-full mx-auto mb-3" />
                      <p className="text-muted-foreground">正在挖掘符合条件的因子组合...</p>
                    </div>
                  </div>
                ) : (
                  renderMiningResults()
                )}
              </Card>
            )}
          </div>
        </div>
      </main>
      
      {/* Toast 通知 */}
      {toast && (
        <div className="fixed top-4 right-4 z-[100] animate-in fade-in slide-in-from-top-2 duration-200">
          <div className={clsx(
            "px-4 py-2.5 rounded-lg shadow-lg text-sm font-medium flex items-center gap-2",
            toast.type === 'success' && "bg-bull text-white",
            toast.type === 'error' && "bg-bear text-white",
            toast.type === 'info' && "bg-accent text-white"
          )}>
            {toast.type === 'success' && '✓'}
            {toast.type === 'error' && '✗'}
            {toast.type === 'info' && 'ℹ'}
            {toast.message}
          </div>
        </div>
      )}
      
      {/* AI 分析结果 JSON 编辑器弹窗 */}
      {showAiJsonEditor && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setShowAiJsonEditor(false)}>
          <div className="bg-card rounded-lg shadow-xl w-[700px] max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-border flex items-center justify-between">
<h3 className="font-semibold">审核/编辑 AI 指令</h3>
              <button onClick={() => setShowAiJsonEditor(false)} className="text-muted-foreground hover:text-foreground">
                ✕
              </button>
            </div>
            <div className="p-4 flex-1 overflow-auto">
              <div className="text-xs text-muted-foreground mb-2">
                编辑下方 JSON，然后点击保存应用。主要字段：
                <code className="bg-muted px-1 rounded">rejectConditions</code> (拒绝条件) 和
                <code className="bg-muted px-1 rounded">approveConditions</code> (批准条件)
              </div>
              <textarea
                value={editingAiJson}
                onChange={(e) => setEditingAiJson(e.target.value)}
                className="w-full h-[400px] p-3 font-mono text-sm bg-muted rounded-lg border border-border focus:outline-none focus:ring-2 focus:ring-accent"
                spellCheck={false}
              />
            </div>
            <div className="px-4 py-3 border-t border-border flex items-center justify-between">
              <div className="text-xs text-muted-foreground">
                提示：拒绝条件格式如 {`"W%R > -50 AND StochK > 50 (L:6/22, W:5/66, 净收益:+2)"`}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(editingAiJson);
                    showToast('已复制到剪贴板');
                  }}
                  className="px-3 py-1.5 bg-muted text-foreground text-sm rounded-md hover:bg-muted/80 transition-colors"
                >
复制
                </button>
                <button
                  onClick={() => setShowAiJsonEditor(false)}
                  className="px-3 py-1.5 bg-muted text-muted-foreground text-sm rounded-md hover:bg-muted/80 transition-colors"
                >
                  取消
                </button>
                <button
                  onClick={() => {
                    try {
                      const parsed = JSON.parse(editingAiJson);
                      // 验证必要字段
                      if (!parsed.rejectConditions || !Array.isArray(parsed.rejectConditions)) {
                        alert('JSON 格式错误：缺少 rejectConditions 数组');
                        return;
                      }
                      // 更新 lossPattern 状态
                      if (lossPattern) {
                        setLossPattern({
                          ...lossPattern,
                          aiAnalysis: parsed
                        });
                      }
                      setShowAiJsonEditor(false);
showToast('已保存 AI 指令');
                    } catch (e) {
                      alert('JSON 格式错误，请检查语法');
                    }
                  }}
                  className="px-4 py-1.5 bg-accent text-white text-sm rounded-md hover:bg-accent/90 transition-colors"
                >
保存应用
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      
      {/* AI 模型配置弹窗 (分离决策/分析模型) */}
      {showAIConfigModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setShowAIConfigModal(false)}>
          <div className="bg-card rounded-lg shadow-xl w-[550px] flex flex-col max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-border flex items-center justify-between sticky top-0 bg-card">
              <h3 className="font-semibold flex items-center gap-2">
                <span className="text-purple-400">✨</span>
                AI 模型设置
              </h3>
              <button onClick={() => setShowAIConfigModal(false)} className="text-muted-foreground hover:text-foreground">
                ✕
              </button>
            </div>
            
            <div className="p-4 space-y-5">
              {/* 当前状态 */}
              {aiConfig && (
                <div className="px-3 py-2 bg-muted/50 rounded-lg text-sm space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">决策模型:</span>
                    <span className="font-medium">
                      {aiConfig.decision.provider === 'deepseek' ? 'DeepSeek' : 'ChatAnywhere'} / {aiConfig.decision.model}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">分析模型:</span>
                    <span className="font-medium">
                      {aiConfig.analysis.provider === 'deepseek' ? 'DeepSeek' : 'ChatAnywhere'} / {aiConfig.analysis.model}
                    </span>
                  </div>
                  <div className="flex items-center justify-between pt-1 border-t border-border/50">
                    <span className="text-muted-foreground">状态:</span>
                    <span className={aiConfig.enabled ? 'text-bull' : 'text-bear'}>
                      {aiConfig.enabled ? '✅ 已启用' : '❌ 未配置 Key'}
                    </span>
                  </div>
                </div>
              )}
              
              {/* ===== 决策模型配置 ===== */}
              <div className="p-3 border border-border rounded-lg space-y-3">
                <div className="flex items-center gap-2">
                  <span className="text-blue-400">🎯</span>
                  <span className="font-medium">决策模型</span>
                  <span className="text-xs text-muted-foreground">(用于实时交易决策)</span>
                </div>
                
                {/* 提供商选择 */}
                <div className="flex gap-2">
                  <button
                    onClick={() => setDecisionProvider('deepseek')}
                    className={clsx(
                      "flex-1 px-3 py-2 rounded-lg text-sm transition-all border",
                      decisionProvider === 'deepseek'
                        ? "bg-accent text-white border-accent"
                        : "bg-muted border-border hover:border-accent/50"
                    )}
                  >
                    <div className="font-medium">DeepSeek</div>
                  </button>
                  <button
                    onClick={() => setDecisionProvider('chatanywhere')}
                    className={clsx(
                      "flex-1 px-3 py-2 rounded-lg text-sm transition-all border",
                      decisionProvider === 'chatanywhere'
                        ? "bg-accent text-white border-accent"
                        : "bg-muted border-border hover:border-accent/50"
                    )}
                  >
                    <div className="font-medium">ChatAnywhere</div>
                  </button>
                </div>
                
                {/* 模型选择 */}
                <select
                  className="w-full bg-muted text-sm rounded-lg px-3 py-2 outline-none border border-border focus:border-accent"
                  value={decisionModel}
                  onChange={e => setDecisionModel(e.target.value)}
                >
                  {aiConfig?.availableModels?.[decisionProvider]?.map(model => (
                    <option key={model} value={model}>{model}</option>
                  ))}
                </select>
              </div>
              
              {/* ===== 分析模型配置 ===== */}
              <div className="p-3 border border-border rounded-lg space-y-3">
                <div className="flex items-center gap-2">
                  <span className="text-green-400">📊</span>
                  <span className="font-medium">分析模型</span>
                  <span className="text-xs text-muted-foreground">(用于 AI特征分析、AI总结)</span>
                </div>
                
                {/* 提供商选择 */}
                <div className="flex gap-2">
                  <button
                    onClick={() => setAnalysisProvider('deepseek')}
                    className={clsx(
                      "flex-1 px-3 py-2 rounded-lg text-sm transition-all border",
                      analysisProvider === 'deepseek'
                        ? "bg-accent text-white border-accent"
                        : "bg-muted border-border hover:border-accent/50"
                    )}
                  >
                    <div className="font-medium">DeepSeek</div>
                  </button>
                  <button
                    onClick={() => setAnalysisProvider('chatanywhere')}
                    className={clsx(
                      "flex-1 px-3 py-2 rounded-lg text-sm transition-all border",
                      analysisProvider === 'chatanywhere'
                        ? "bg-accent text-white border-accent"
                        : "bg-muted border-border hover:border-accent/50"
                    )}
                  >
                    <div className="font-medium">ChatAnywhere</div>
                  </button>
                </div>
                
                {/* 模型选择 */}
                <select
                  className="w-full bg-muted text-sm rounded-lg px-3 py-2 outline-none border border-border focus:border-accent"
                  value={analysisModel}
                  onChange={e => setAnalysisModel(e.target.value)}
                >
                  {aiConfig?.availableModels?.[analysisProvider]?.map(model => (
                    <option key={model} value={model}>{model}</option>
                  ))}
                </select>
              </div>
              
              {/* 说明 */}
              <div className="text-xs text-muted-foreground bg-muted/30 px-3 py-2 rounded-lg space-y-1">
                <p>• <strong>决策模型</strong>: 用于「AI决策」按钮、实时信号审核</p>
                <p>• <strong>分析模型</strong>: 用于「<span className="text-accent">AI特征分析</span>」、「AI总结」按钮</p>
                <p className="mt-1 text-muted-foreground/70">API Key 通过环境变量配置: DEEPSEEK_API_KEY / CHATANYWHERE_API_KEY</p>
              </div>
            </div>
            
            <div className="px-4 py-3 border-t border-border flex items-center justify-end gap-2 sticky bottom-0 bg-card">
              <button
                onClick={() => setShowAIConfigModal(false)}
                className="px-3 py-1.5 bg-muted text-muted-foreground text-sm rounded-md hover:bg-muted/80 transition-colors"
              >
                取消
              </button>
              <button
                onClick={handleSaveAIConfig}
                disabled={aiConfigLoading}
                className="px-4 py-1.5 bg-accent text-white text-sm rounded-md hover:bg-accent/90 transition-colors disabled:opacity-50"
              >
                {aiConfigLoading ? '保存中...' : '保存配置'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
