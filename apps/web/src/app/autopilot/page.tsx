'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Header } from '@/components/layout';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { clsx } from 'clsx';
import {
  Play,
  Square,
  Settings,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  DollarSign,
  Activity,
  Zap,
  Shield,
  Eye,
  X,
  Check,
  Clock,
  BarChart2,
  RefreshCw,
  Search,
  Target,
  History,
  Bot,
  ThumbsUp,
  ThumbsDown,
  ArrowUpCircle,
  ArrowDownCircle,
} from 'lucide-react';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3005';
const AUTOPILOT_ENABLED_STRATEGIES_KEY = 'cryptopulse_autopilot_strategies';
const AUTOPILOT_API_KEY = 'cryptopulse_autopilot_api_key';
const AUTOPILOT_API_SECRET = 'cryptopulse_autopilot_api_secret';

// ============================================================
// 类型定义
// ============================================================
type RiskMode = 'conservative' | 'balanced' | 'aggressive';

interface AutopilotStatus {
  running: boolean;
  startTime?: number;
  riskMode: RiskMode;
  totalPnl: number;
  totalTrades: number;
  winRate: number;
  currentPositions: number;
  maxPositions: number;
  dailyPnl: number;
  exposure: number;
  breakers: {
    dailyLoss: boolean;
    maxDrawdown: boolean;
    consecutiveLoss: boolean;
  };
  simulation?: boolean;
  balance?: number;
}

interface Position {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  currentPrice: number;
  quantity: number;
  leverage: number;
  pnl: number;
  pnlPercent: number;
  openTime: number;
  tp: number;
  sl: number;
}

interface DecisionEvent {
  id: string;
  type: 'candidate' | 'entry' | 'exit' | 'rejected' | 'breaker';
  symbol: string;
  message: string;
  timestamp: number;
  data?: any;
}

interface ApiKeyConfig {
  connected: boolean;
  exchange: string;
  permissions: string[];
  balance?: number;
}

interface ScannerCandidate {
  symbol: string;
  price: number;
  priceChange1m: number;
  priceChange5m: number;
  volumeSpike: number;
  fundingRate: number;
  volumeRank: number;
}

interface ScannerStats {
  running: boolean;
  symbols: number;
  ticksReceived: number;
  anomaliesDetected: number;
  candidates: number;
  lastScanTime: number;
}

interface EnabledStrategy {
  id: string;
  composition: string;
  winRate: number;
  signals: number;
  enabled: boolean;
  leverage?: number;
  tpAtrMultiple?: number;
  slAtrMultiple?: number;
}

// 交易配置
interface TradingConfig {
  initialBalance: number;       // 初始资金 (模拟)
  riskPerTrade: number;         // 单笔风险比例 (0.01 = 1%)
  maxLeverage: number;          // 最大杠杆
  defaultLeverage: number;      // 默认杠杆
  feeRate: number;              // 手续费率 (0.0004 = 0.04%)
  tpAtrMultiple: number;        // 止盈ATR倍数
  slAtrMultiple: number;        // 止损ATR倍数
  maxPositions: number;         // 最大持仓数
  maxDrawdown: number;          // 最大回撤限制 (0.1 = 10%)
  dailyLossLimit: number;       // 日亏损限制 (0.05 = 5%)
}

// 交易记录
interface TradeRecord {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  leverage: number;
  pnl: number;
  pnlPercent: number;
  openTime: number;
  closeTime: number;
  closeReason: string;
}

// 信号历史记录
interface SignalRecord {
  id: string;
  timestamp: number;
  symbol: string;
  duration: string;
  direction: 'CALL' | 'PUT';
  signalType: string;
  entryPrice: number;
  exitPrice: number | null;
  result: 'PENDING' | 'WIN' | 'LOSS';
  marketContext: {
    regime: string;
    rsi: number;
    cvd: number;
    bollingerPosition: string;
    price: number;
  };
  aiDecision: {
    approved: boolean;
    confidence: number;
    reason: string;
    similarCases: number;
    historicalWinRate: number;
  } | null;
  strategyId: string;
  session: string;
}

// ============================================================
// 风险模式配置
// ============================================================
const RISK_MODES: Record<RiskMode, {
  label: string;
  description: string;
  riskPerTrade: string;
  maxPositions: number;
  maxLeverage: number;
  color: string;
  icon: React.ComponentType<any>;
}> = {
  conservative: {
    label: '保守',
    description: '低风险，稳健收益',
    riskPerTrade: '1%',
    maxPositions: 3,
    maxLeverage: 10,
    color: 'text-bull',
    icon: Shield,
  },
  balanced: {
    label: '均衡',
    description: '平衡风险与收益',
    riskPerTrade: '2%',
    maxPositions: 5,
    maxLeverage: 20,
    color: 'text-accent',
    icon: Activity,
  },
  aggressive: {
    label: '激进',
    description: '高风险，高回报',
    riskPerTrade: '3%',
    maxPositions: 8,
    maxLeverage: 30,
    color: 'text-bear',
    icon: Zap,
  },
};

// 默认交易配置
const DEFAULT_TRADING_CONFIG: Record<RiskMode, TradingConfig> = {
  conservative: {
    initialBalance: 10000,
    riskPerTrade: 0.01,
    maxLeverage: 10,
    defaultLeverage: 5,
    feeRate: 0.0004,
    tpAtrMultiple: 2.0,
    slAtrMultiple: 1.0,
    maxPositions: 3,
    maxDrawdown: 0.05,
    dailyLossLimit: 0.03,
  },
  balanced: {
    initialBalance: 10000,
    riskPerTrade: 0.02,
    maxLeverage: 20,
    defaultLeverage: 10,
    feeRate: 0.0004,
    tpAtrMultiple: 2.5,
    slAtrMultiple: 1.0,
    maxPositions: 5,
    maxDrawdown: 0.10,
    dailyLossLimit: 0.05,
  },
  aggressive: {
    initialBalance: 10000,
    riskPerTrade: 0.03,
    maxLeverage: 30,
    defaultLeverage: 15,
    feeRate: 0.0004,
    tpAtrMultiple: 3.0,
    slAtrMultiple: 1.0,
    maxPositions: 8,
    maxDrawdown: 0.15,
    dailyLossLimit: 0.08,
  },
};

const AUTOPILOT_TRADING_CONFIG_KEY = 'cryptopulse_autopilot_trading_config';

// ============================================================
// 交易配置面板
// ============================================================
function TradingConfigPanel({
  config,
  onChange,
  riskMode,
  disabled,
}: {
  config: TradingConfig;
  onChange: (config: TradingConfig) => void;
  riskMode: RiskMode;
  disabled?: boolean;
}) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  
  const handleChange = (key: keyof TradingConfig, value: number) => {
    onChange({ ...config, [key]: value });
  };
  
  const handleReset = () => {
    onChange(DEFAULT_TRADING_CONFIG[riskMode]);
  };

  return (
    <div className="space-y-4">
      {/* 基本配置 */}
      <div className="grid grid-cols-2 gap-4">
        {/* 初始资金 */}
        <div>
          <label className="block text-xs text-muted-foreground mb-1">
            初始资金 (USDT)
          </label>
          <input
            type="number"
            value={config.initialBalance}
            onChange={(e) => handleChange('initialBalance', Number(e.target.value))}
            disabled={disabled}
            className="w-full px-3 py-2 bg-muted border border-border rounded-lg text-sm font-mono disabled:opacity-50"
            min={100}
            max={1000000}
            step={100}
          />
        </div>
        
        {/* 默认杠杆 */}
        <div>
          <label className="block text-xs text-muted-foreground mb-1">
            默认杠杆倍数
          </label>
          <div className="flex items-center gap-2">
            <input
              type="range"
              value={config.defaultLeverage}
              onChange={(e) => handleChange('defaultLeverage', Number(e.target.value))}
              disabled={disabled}
              className="flex-1 accent-accent"
              min={1}
              max={config.maxLeverage}
              step={1}
            />
            <span className="w-12 text-right font-mono text-sm">{config.defaultLeverage}x</span>
          </div>
        </div>
      </div>
      
      {/* 风控参数 */}
      <div className="grid grid-cols-3 gap-3">
        <div className="p-2 bg-muted/50 rounded-lg">
          <div className="text-xs text-muted-foreground">单笔风险</div>
          <div className="font-mono font-medium text-sm">{(config.riskPerTrade * 100).toFixed(1)}%</div>
        </div>
        <div className="p-2 bg-muted/50 rounded-lg">
          <div className="text-xs text-muted-foreground">最大持仓</div>
          <div className="font-mono font-medium text-sm">{config.maxPositions}</div>
        </div>
        <div className="p-2 bg-muted/50 rounded-lg">
          <div className="text-xs text-muted-foreground">最大杠杆</div>
          <div className="font-mono font-medium text-sm">{config.maxLeverage}x</div>
        </div>
      </div>
      
      {/* 高级配置切换 */}
      <button
        onClick={() => setShowAdvanced(!showAdvanced)}
        className="text-xs text-accent hover:underline flex items-center gap-1"
        type="button"
      >
        {showAdvanced ? '收起高级配置' : '展开高级配置'}
        <Settings className="w-3 h-3" />
      </button>
      
      {showAdvanced && (
        <div className="space-y-4 p-3 bg-muted/30 rounded-lg border border-border">
          {/* 止盈止损 */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-muted-foreground mb-1">
                止盈 (ATR倍数)
              </label>
              <input
                type="number"
                value={config.tpAtrMultiple}
                onChange={(e) => handleChange('tpAtrMultiple', Number(e.target.value))}
                disabled={disabled}
                className="w-full px-3 py-2 bg-muted border border-border rounded-lg text-sm font-mono disabled:opacity-50"
                min={0.5}
                max={10}
                step={0.5}
              />
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">
                止损 (ATR倍数)
              </label>
              <input
                type="number"
                value={config.slAtrMultiple}
                onChange={(e) => handleChange('slAtrMultiple', Number(e.target.value))}
                disabled={disabled}
                className="w-full px-3 py-2 bg-muted border border-border rounded-lg text-sm font-mono disabled:opacity-50"
                min={0.5}
                max={5}
                step={0.5}
              />
            </div>
          </div>
          
          {/* 手续费率 */}
          <div>
            <label className="block text-xs text-muted-foreground mb-1">
              手续费率 (Maker/Taker)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                value={config.feeRate * 10000}
                onChange={(e) => handleChange('feeRate', Number(e.target.value) / 10000)}
                disabled={disabled}
                className="w-full px-3 py-2 bg-muted border border-border rounded-lg text-sm font-mono disabled:opacity-50"
                min={0}
                max={10}
                step={0.1}
              />
              <span className="text-xs text-muted-foreground whitespace-nowrap">
                = {(config.feeRate * 100).toFixed(3)}%
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              OKX: Maker 0.02%, Taker 0.05% | Binance: 0.02%/0.04%
            </p>
          </div>
          
          {/* 风控限制 */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-muted-foreground mb-1">
                日亏损限制
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  value={config.dailyLossLimit * 100}
                  onChange={(e) => handleChange('dailyLossLimit', Number(e.target.value) / 100)}
                  disabled={disabled}
                  className="flex-1 accent-bear"
                  min={1}
                  max={20}
                  step={1}
                />
                <span className="w-12 text-right font-mono text-sm text-bear">
                  {(config.dailyLossLimit * 100).toFixed(0)}%
                </span>
              </div>
            </div>
            <div>
              <label className="block text-xs text-muted-foreground mb-1">
                最大回撤限制
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  value={config.maxDrawdown * 100}
                  onChange={(e) => handleChange('maxDrawdown', Number(e.target.value) / 100)}
                  disabled={disabled}
                  className="flex-1 accent-bear"
                  min={5}
                  max={30}
                  step={1}
                />
                <span className="w-12 text-right font-mono text-sm text-bear">
                  {(config.maxDrawdown * 100).toFixed(0)}%
                </span>
              </div>
            </div>
          </div>
          
          {/* 重置按钮 */}
          <button
            onClick={handleReset}
            disabled={disabled}
            className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
            type="button"
          >
            重置为「{RISK_MODES[riskMode].label}」默认配置
          </button>
        </div>
      )}
    </div>
  );
}

// ============================================================
// API Key 连接组件
// ============================================================
function ApiKeyConnect({ 
  config, 
  onConnect 
}: { 
  config: ApiKeyConfig | null;
  onConnect: (apiKey: string, apiSecret: string) => void;
}) {
  const [showModal, setShowModal] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [loading, setLoading] = useState(false);
  const [rememberKey, setRememberKey] = useState(true);

  // 打开弹窗时加载保存的API Key
  const handleOpenModal = () => {
    const savedKey = localStorage.getItem(AUTOPILOT_API_KEY);
    const savedSecret = localStorage.getItem(AUTOPILOT_API_SECRET);
    if (savedKey && savedSecret) {
      setApiKey(savedKey);
      setApiSecret(savedSecret);
    }
    setShowModal(true);
  };

  const handleConnect = async () => {
    if (!apiKey || !apiSecret) return;
    setLoading(true);
    try {
      // 保存到localStorage（如果用户选择记住）
      if (rememberKey) {
        localStorage.setItem(AUTOPILOT_API_KEY, apiKey);
        localStorage.setItem(AUTOPILOT_API_SECRET, apiSecret);
      } else {
        // 如果不记住，清除保存的数据
        localStorage.removeItem(AUTOPILOT_API_KEY);
        localStorage.removeItem(AUTOPILOT_API_SECRET);
      }
      onConnect(apiKey, apiSecret);
      setShowModal(false);
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnect = () => {
    if (confirm('确定要断开连接吗？')) {
      // 清除保存的API Key
      localStorage.removeItem(AUTOPILOT_API_KEY);
      localStorage.removeItem(AUTOPILOT_API_SECRET);
      // 调用父组件的断开连接方法（需要添加）
      window.location.reload(); // 暂时用刷新页面的方式
    }
  };

  if (config?.connected) {
    return (
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-2 px-3 py-1.5 bg-bull/10 border border-bull/20 rounded-full">
          <div className="w-2 h-2 rounded-full bg-bull animate-pulse" />
          <span className="text-sm text-bull font-medium">
            {config.exchange} 已连接
          </span>
          {/* 暂时隐藏余额显示，等待后端返回真实数据 */}
          {false && config?.balance && (
            <span className="text-sm text-muted-foreground">
              | ${config?.balance?.toLocaleString()}
            </span>
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={handleDisconnect}
          className="text-muted-foreground hover:text-bear"
        >
          <X className="w-4 h-4" />
        </Button>
      </div>
    );
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={handleOpenModal}
        className="gap-2"
      >
        <Settings className="w-4 h-4" />
        连接交易所
      </Button>

      {showModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-card border border-border rounded-xl p-6 w-full max-w-md">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">连接交易所 API</h3>
              <button onClick={() => setShowModal(false)}>
                <X className="w-5 h-5 text-muted-foreground" />
              </button>
            </div>
            
            <div className="space-y-4">
              <div>
                <label className="block text-sm text-muted-foreground mb-1">
                  API Key
                </label>
                <input
                  type="text"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="w-full px-3 py-2 bg-muted border border-border rounded-lg"
                  placeholder="输入 API Key"
                />
              </div>
              
              <div>
                <label className="block text-sm text-muted-foreground mb-1">
                  API Secret
                </label>
                <input
                  type="password"
                  value={apiSecret}
                  onChange={(e) => setApiSecret(e.target.value)}
                  className="w-full px-3 py-2 bg-muted border border-border rounded-lg"
                  placeholder="输入 API Secret"
                />
              </div>

              <div className="p-3 bg-accent/10 border border-accent/20 rounded-lg">
                <p className="text-xs text-muted-foreground">
                  ⚠️ 请确保 API Key 具有「合约交易」权限。建议设置 IP 白名单以提高安全性。
                </p>
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberKey}
                  onChange={(e) => setRememberKey(e.target.checked)}
                  className="accent-accent"
                />
                <span className="text-sm text-muted-foreground">
                  记住 API Key（保存到本地）
                </span>
              </label>

              <Button
                className="w-full"
                onClick={handleConnect}
                disabled={loading || !apiKey || !apiSecret}
              >
                {loading ? '连接中...' : '连接'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ============================================================
// 风险模式选择器
// ============================================================
function RiskModeSelector({ 
  selected, 
  onChange,
  disabled 
}: { 
  selected: RiskMode;
  onChange: (mode: RiskMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-3 gap-3">
      {(Object.entries(RISK_MODES) as [RiskMode, typeof RISK_MODES[RiskMode]][]).map(
        ([mode, config]) => {
          const Icon = config.icon;
          const isSelected = selected === mode;
          
          return (
            <button
              key={mode}
              onClick={() => !disabled && onChange(mode)}
              disabled={disabled}
              className={clsx(
                'p-4 rounded-xl border transition-all text-left',
                isSelected
                  ? 'border-accent bg-accent/10'
                  : 'border-border hover:border-accent/50',
                disabled && 'opacity-50 cursor-not-allowed'
              )}
            >
              <div className="flex items-center gap-2 mb-2">
                <Icon className={clsx('w-5 h-5', config.color)} />
                <span className={clsx('font-semibold', config.color)}>
                  {config.label}
                </span>
              </div>
              <p className="text-xs text-muted-foreground mb-2">
                {config.description}
              </p>
              <div className="text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">单笔风险</span>
                  <span>{config.riskPerTrade}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">最大持仓</span>
                  <span>{config.maxPositions}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">最大杠杆</span>
                  <span>{config.maxLeverage}x</span>
                </div>
              </div>
            </button>
          );
        }
      )}
    </div>
  );
}

// ============================================================
// 启动卡片
// ============================================================
function AutopilotStartCard({
  status,
  apiKeyConfig,
  onStart,
  onStartSimulation,
  onStop,
  onFlatten,
  riskMode,
  setRiskMode,
}: {
  status: AutopilotStatus | null;
  apiKeyConfig: ApiKeyConfig | null;
  onStart: () => void;
  onStartSimulation: () => void;
  onStop: () => void;
  onFlatten: () => void;
  riskMode: RiskMode;
  setRiskMode: (mode: RiskMode) => void;
}) {
  const isRunning = status?.running ?? false;
  const isConnected = apiKeyConfig?.connected ?? false;
  const isSimulation = status?.simulation ?? true;

  return (
    <Card className="p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <Zap className="w-6 h-6 text-accent" />
            AI Autopilot
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            一键启动全自动量化交易
          </p>
        </div>
        
        {isRunning && (
          <div className="flex items-center gap-2">
            <div className={clsx(
              'w-3 h-3 rounded-full animate-pulse',
              isSimulation ? 'bg-warning' : 'bg-bull'
            )} />
            <span className={clsx(
              'text-sm font-medium',
              isSimulation ? 'text-warning' : 'text-bull'
            )}>
              {isSimulation ? '模拟中' : '实盘中'}
            </span>
            {status?.balance && (
              <span className="text-xs text-muted-foreground">
                ${status.balance.toLocaleString()}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 模拟模式提示 */}
      {!isRunning && (
        <div className="mb-4 p-3 bg-warning/10 border border-warning/20 rounded-lg">
          <p className="text-xs text-warning">
            💡 建议先用「模拟模式」观察系统决策，确认策略有效后再接入真实 API
          </p>
        </div>
      )}

      {/* 风险模式选择 */}
      <div className="mb-6">
        <label className="block text-sm font-medium mb-3">风险模式</label>
        <RiskModeSelector
          selected={riskMode}
          onChange={setRiskMode}
          disabled={isRunning}
        />
      </div>

      {/* 操作按钮 */}
      <div className="flex flex-col gap-3">
        {!isRunning ? (
          <>
            {/* 模拟模式按钮 - 始终可用 */}
            <Button
              className="flex-1 bg-gradient-to-r from-warning to-orange-400"
              onClick={onStartSimulation}
            >
              模拟启动 ($10,000 虚拟资金)
            </Button>
            
            {/* 实盘模式按钮 - 需要连接 API */}
            <Button
              variant="outline"
              className="flex-1"
              onClick={onStart}
              disabled={!isConnected}
            >
              实盘启动
              {!isConnected && <span className="text-xs ml-1">(需连接 API)</span>}
            </Button>
          </>
        ) : (
          <div className="flex gap-3">
            <Button
              variant="outline"
              className="flex-1 gap-2 border-bear text-bear hover:bg-bear/10"
              onClick={onStop}
            >
              <Square className="w-5 h-5" />
              停止
            </Button>
            <Button
              variant="outline"
              className="gap-2"
              onClick={onFlatten}
            >
              <X className="w-5 h-5" />
              全部平仓
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

// ============================================================
// 统计摘要
// ============================================================
function AutopilotSummary({ status, positions }: { status: AutopilotStatus | null; positions: Position[] }) {
  if (!status) return null;

  // 计算当前持仓的未实现盈亏
  const unrealizedPnl = positions.reduce((sum, pos) => sum + pos.pnl, 0);

  const metrics = [
    {
      label: '今日盈亏',
      value: status.dailyPnl,
      format: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} USDT`,
      color: status.dailyPnl >= 0 ? 'text-bull' : 'text-bear',
      icon: DollarSign,
    },
    {
      label: '未实现盈亏',
      value: unrealizedPnl,
      format: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} USDT`,
      color: unrealizedPnl >= 0 ? 'text-bull' : 'text-bear',
      icon: TrendingUp,
    },
    {
      label: '总盈亏',
      value: status.totalPnl,
      format: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} USDT`,
      color: status.totalPnl >= 0 ? 'text-bull' : 'text-bear',
      icon: DollarSign,
    },
    {
      label: '胜率',
      value: status.winRate,
      format: (v: number) => `${v.toFixed(1)}%`,
      color: status.winRate >= 50 ? 'text-bull' : 'text-bear',
      icon: BarChart2,
    },
    {
      label: '交易次数',
      value: status.totalTrades,
      format: (v: number) => v.toString(),
      color: 'text-foreground',
      icon: Activity,
    },
    {
      label: '当前持仓',
      value: status.currentPositions,
      format: (v: number) => `${v}/${status.maxPositions}`,
      color: 'text-foreground',
      icon: Eye,
    },
  ];

  return (
    <Card className="p-4">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        {metrics.map((metric) => {
          const Icon = metric.icon;
          return (
            <div key={metric.label} className="text-center">
              <div className="flex items-center justify-center gap-1 text-muted-foreground mb-1">
                <Icon className="w-4 h-4" />
                <span className="text-xs">{metric.label}</span>
              </div>
              <div className={clsx('text-lg font-semibold font-mono', metric.color)}>
                {metric.format(metric.value)}
              </div>
            </div>
          );
        })}
      </div>

      {/* 熔断状态 */}
      {(status.breakers.dailyLoss || status.breakers.maxDrawdown || status.breakers.consecutiveLoss) && (
        <div className="mt-4 p-3 bg-bear/10 border border-bear/20 rounded-lg flex items-center gap-2">
          <AlertTriangle className="w-5 h-5 text-bear" />
          <span className="text-sm text-bear font-medium">
            风控熔断:
            {status.breakers.dailyLoss && ' 日亏损限制'}
            {status.breakers.maxDrawdown && ' 最大回撤'}
            {status.breakers.consecutiveLoss && ' 连亏限制'}
          </span>
        </div>
      )}
    </Card>
  );
}

// ============================================================
// PNL 曲线组件
// ============================================================
function PnlChart({ pnlHistory }: { pnlHistory: { time: number; pnl: number }[] }) {
  // 需要至少 2 个数据点才能画线
  if (pnlHistory.length < 2) {
    return (
      <Card className="p-4">
        <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
          <BarChart2 className="w-4 h-4" />
          PNL 曲线
        </h3>
        <div className="h-32 flex items-center justify-center text-muted-foreground text-sm">
          暂无数据
        </div>
      </Card>
    );
  }
  
  // 计算绘图参数
  const maxPnl = Math.max(...pnlHistory.map(p => p.pnl));
  const minPnl = Math.min(...pnlHistory.map(p => p.pnl));
  const range = maxPnl - minPnl || 1;
  const height = 120;
  const width = 100; // 百分比
  
  // 生成路径 - 确保不会除以 0
  const divisor = Math.max(pnlHistory.length - 1, 1);
  const points = pnlHistory.map((p, i) => {
    const x = (i / divisor) * width;
    const y = height - ((p.pnl - minPnl) / range) * height;
    return `${x},${y}`;
  }).join(' ');
  
  const lastPnl = pnlHistory[pnlHistory.length - 1]?.pnl || 0;
  
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <BarChart2 className="w-4 h-4" />
          PNL 曲线
        </h3>
        <span className={clsx(
          'font-mono text-sm font-medium',
          lastPnl >= 0 ? 'text-bull' : 'text-bear'
        )}>
          {lastPnl >= 0 ? '+' : ''}{lastPnl.toFixed(2)} U
        </span>
      </div>
      <div className="h-32 relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-full"
          preserveAspectRatio="none"
        >
          {/* 零线 */}
          {minPnl < 0 && maxPnl > 0 && (
            <line
              x1="0"
              y1={height - ((0 - minPnl) / range) * height}
              x2={width}
              y2={height - ((0 - minPnl) / range) * height}
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeDasharray="4,4"
            />
          )}
          {/* 填充区域 */}
          <polygon
            points={`0,${height} ${points} ${width},${height}`}
            fill={lastPnl >= 0 ? 'rgb(34, 197, 94)' : 'rgb(239, 68, 68)'}
            fillOpacity="0.1"
          />
          {/* 曲线 */}
          <polyline
            points={points}
            fill="none"
            stroke={lastPnl >= 0 ? 'rgb(34, 197, 94)' : 'rgb(239, 68, 68)'}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {/* 最大/最小标签 */}
        <div className="absolute top-0 right-0 text-[10px] text-muted-foreground">
          {maxPnl.toFixed(1)}
        </div>
        <div className="absolute bottom-0 right-0 text-[10px] text-muted-foreground">
          {minPnl.toFixed(1)}
        </div>
      </div>
    </Card>
  );
}

// ============================================================
// 风控面板
// ============================================================
function RiskPanel({ status }: { status: AutopilotStatus | null }) {
  if (!status) return null;
  
  // 计算风控指标
  const exposureLevel = status.exposure > 70 ? 'danger' : status.exposure > 50 ? 'warning' : 'normal';
  const positionUtilization = (status.currentPositions / status.maxPositions) * 100;
  
  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
        <Shield className="w-4 h-4" />
        风控状态
      </h3>
      
      <div className="space-y-4">
        {/* 敢口 */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-muted-foreground">账户敢口</span>
            <span className={clsx(
              'font-mono font-medium',
              exposureLevel === 'danger' ? 'text-bear' :
              exposureLevel === 'warning' ? 'text-warning' : 'text-bull'
            )}>
              {status.exposure.toFixed(1)}%
            </span>
          </div>
          <div className="h-2 bg-muted rounded-full overflow-hidden">
            <div
              className={clsx(
                'h-full transition-all duration-300',
                exposureLevel === 'danger' ? 'bg-bear' :
                exposureLevel === 'warning' ? 'bg-warning' : 'bg-bull'
              )}
              style={{ width: `${Math.min(status.exposure, 100)}%` }}
            />
          </div>
        </div>
        
        {/* 持仓槽位 */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-muted-foreground">持仓槽位</span>
            <span className="font-mono">
              {status.currentPositions}/{status.maxPositions}
            </span>
          </div>
          <div className="h-2 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-accent transition-all duration-300"
              style={{ width: `${positionUtilization}%` }}
            />
          </div>
        </div>
        
        {/* 熔断器状态 */}
        <div className="pt-2 border-t border-border">
          <div className="text-xs text-muted-foreground mb-2">熔断器状态</div>
          <div className="grid grid-cols-3 gap-2">
            <div className={clsx(
              'flex items-center justify-center gap-1 p-2 rounded text-xs',
              status.breakers.dailyLoss ? 'bg-bear/20 text-bear' : 'bg-muted text-muted-foreground'
            )}>
              {status.breakers.dailyLoss ? <AlertTriangle className="w-3 h-3" /> : <Check className="w-3 h-3" />}
              日亏损
            </div>
            <div className={clsx(
              'flex items-center justify-center gap-1 p-2 rounded text-xs',
              status.breakers.maxDrawdown ? 'bg-bear/20 text-bear' : 'bg-muted text-muted-foreground'
            )}>
              {status.breakers.maxDrawdown ? <AlertTriangle className="w-3 h-3" /> : <Check className="w-3 h-3" />}
              回撤
            </div>
            <div className={clsx(
              'flex items-center justify-center gap-1 p-2 rounded text-xs',
              status.breakers.consecutiveLoss ? 'bg-bear/20 text-bear' : 'bg-muted text-muted-foreground'
            )}>
              {status.breakers.consecutiveLoss ? <AlertTriangle className="w-3 h-3" /> : <Check className="w-3 h-3" />}
              连亏
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

// ============================================================
// 持仓列表
// ============================================================
function PositionsCompact({ positions }: { positions: Position[] }) {
  if (positions.length === 0) {
    return (
      <Card className="p-6">
        <div className="text-center text-muted-foreground">
          <Eye className="w-8 h-8 mx-auto mb-2 opacity-50" />
          <p>暂无持仓</p>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
        <Eye className="w-4 h-4" />
        当前持仓
      </h3>
      <div className="space-y-2">
        {positions.map((pos) => (
          <div
            key={pos.id}
            className="flex items-center justify-between p-3 bg-muted rounded-lg"
          >
            <div className="flex items-center gap-3">
              <div
                className={clsx(
                  'px-2 py-0.5 rounded text-xs font-medium',
                  pos.side === 'LONG'
                    ? 'bg-bull/20 text-bull'
                    : 'bg-bear/20 text-bear'
                )}
              >
                {pos.side === 'LONG' ? '多' : '空'} {pos.leverage}x
              </div>
              <div>
                <div className="font-medium">{pos.symbol}</div>
                <div className="text-xs text-muted-foreground">
                  ${pos.entryPrice.toLocaleString()} → ${pos.currentPrice.toLocaleString()}
                </div>
              </div>
            </div>
            <div className="text-right">
              <div
                className={clsx(
                  'font-mono font-medium',
                  pos.pnl >= 0 ? 'text-bull' : 'text-bear'
                )}
              >
                {pos.pnl >= 0 ? '+' : ''}{pos.pnl.toFixed(2)} USDT
              </div>
              <div
                className={clsx(
                  'text-xs',
                  pos.pnlPercent >= 0 ? 'text-bull' : 'text-bear'
                )}
              >
                {pos.pnlPercent >= 0 ? '+' : ''}{pos.pnlPercent.toFixed(2)}%
              </div>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

// ============================================================
// 决策事件流
// ============================================================
function DecisionFeed({ events }: { events: DecisionEvent[] }) {
  const getEventStyle = (type: DecisionEvent['type']) => {
    switch (type) {
      case 'entry':
        return { icon: TrendingUp, color: 'text-bull', bg: 'bg-bull/10' };
      case 'exit':
        return { icon: TrendingDown, color: 'text-accent', bg: 'bg-accent/10' };
      case 'rejected':
        return { icon: X, color: 'text-muted-foreground', bg: 'bg-muted' };
      case 'breaker':
        return { icon: AlertTriangle, color: 'text-bear', bg: 'bg-bear/10' };
      case 'candidate':
      default:
        return { icon: Eye, color: 'text-accent', bg: 'bg-accent/10' };
    }
  };

  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
        <Activity className="w-4 h-4" />
        决策事件
      </h3>
      <div className="space-y-2 max-h-[400px] overflow-y-auto">
        {events.length === 0 ? (
          <div className="text-center text-muted-foreground py-8">
            <Clock className="w-8 h-8 mx-auto mb-2 opacity-50" />
            <p className="text-sm">等待事件...</p>
          </div>
        ) : (
          events.map((event) => {
            const style = getEventStyle(event.type);
            const Icon = style.icon;
            return (
              <div
                key={event.id}
                className={clsx('flex items-start gap-3 p-2 rounded-lg', style.bg)}
              >
                <Icon className={clsx('w-4 h-4 mt-0.5', style.color)} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-sm">{event.symbol}</span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(event.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground truncate">
                    {event.message}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>
    </Card>
  );
}

// ============================================================
// 市场扫描面板
// ============================================================
function MarketScannerPanel({
  stats,
  candidates,
  loading,
  onRefresh,
}: {
  stats: ScannerStats | null;
  candidates: ScannerCandidate[];
  loading: boolean;
  onRefresh: () => void;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <Search className="w-4 h-4" />
          市场扫描
        </h3>
        <div className="flex items-center gap-2">
          {stats?.running ? (
            <div className="flex items-center gap-1 text-xs text-bull">
              <div className="w-2 h-2 rounded-full bg-bull animate-pulse" />
              实时扫描中
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">未启动</span>
          )}
          <button
            onClick={onRefresh}
            disabled={loading}
            className="p-1 hover:bg-muted rounded"
          >
            <RefreshCw className={clsx('w-4 h-4', loading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {/* 扫描统计 */}
      {stats && (
        <div className="grid grid-cols-4 gap-2 mb-4">
          <div className="text-center p-2 bg-muted rounded">
            <div className="text-lg font-mono font-semibold">{stats.symbols}</div>
            <div className="text-[10px] text-muted-foreground">监控币种</div>
          </div>
          <div className="text-center p-2 bg-muted rounded">
            <div className="text-lg font-mono font-semibold text-accent">
              {candidates.length}
            </div>
            <div className="text-[10px] text-muted-foreground">候选池</div>
          </div>
          <div className="text-center p-2 bg-muted rounded">
            <div className="text-lg font-mono font-semibold">
              {(stats.ticksReceived / 1000).toFixed(1)}k
            </div>
            <div className="text-[10px] text-muted-foreground">Tick</div>
          </div>
          <div className="text-center p-2 bg-muted rounded">
            <div className="text-lg font-mono font-semibold text-warning">
              {stats.anomaliesDetected}
            </div>
            <div className="text-[10px] text-muted-foreground">异动</div>
          </div>
        </div>
      )}

      {/* 候选币种列表 */}
      <div className="space-y-1 max-h-[200px] overflow-y-auto">
        {candidates.length === 0 ? (
          <div className="text-center text-muted-foreground py-4">
            <Target className="w-6 h-6 mx-auto mb-1 opacity-50" />
            <p className="text-xs">暂无异动币种</p>
          </div>
        ) : (
          candidates.map((c) => (
            <div
              key={c.symbol}
              className="flex items-center justify-between p-2 bg-muted/50 rounded text-xs"
            >
              <div className="flex items-center gap-2">
                <span className="font-medium">
                  {c.symbol.replace('-USDT-SWAP', '')}
                </span>
                <span className="text-muted-foreground">#{c.volumeRank}</span>
              </div>
              <div className="flex items-center gap-3">
                <span
                  className={clsx(
                    'font-mono',
                    c.priceChange1m > 0 ? 'text-bull' : c.priceChange1m < 0 ? 'text-bear' : ''
                  )}
                >
                  {c.priceChange1m > 0 ? '+' : ''}{c.priceChange1m.toFixed(2)}%
                </span>
                {c.volumeSpike > 2 && (
                  <span className="text-warning font-mono">
                    {c.volumeSpike.toFixed(1)}x量
                  </span>
                )}
                {Math.abs(c.fundingRate) > 0.03 && (
                  <span className={c.fundingRate > 0 ? 'text-bear' : 'text-bull'}>
                    {(c.fundingRate * 100).toFixed(3)}%
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}

// ============================================================
// 信号历史面板组件
// ============================================================
function SignalHistoryPanel({
  signals,
  loading,
  onRefresh,
}: {
  signals: SignalRecord[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<'all' | 'approved' | 'rejected'>('all');
  
  const filteredSignals = signals.filter(s => {
    if (filter === 'all') return true;
    if (filter === 'approved') return s.aiDecision?.approved === true;
    if (filter === 'rejected') return s.aiDecision?.approved === false;
    return true;
  });
  
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <History className="w-4 h-4" />
          信号历史
        </h3>
        <div className="flex items-center gap-2">
          {/* 过滤器 */}
          <div className="flex items-center gap-1 text-xs">
            <button
              onClick={() => setFilter('all')}
              className={clsx(
                'px-2 py-1 rounded transition-colors',
                filter === 'all' ? 'bg-accent/20 text-accent' : 'text-muted-foreground hover:bg-muted'
              )}
            >
              全部
            </button>
            <button
              onClick={() => setFilter('approved')}
              className={clsx(
                'px-2 py-1 rounded transition-colors',
                filter === 'approved' ? 'bg-bull/20 text-bull' : 'text-muted-foreground hover:bg-muted'
              )}
            >
              通过
            </button>
            <button
              onClick={() => setFilter('rejected')}
              className={clsx(
                'px-2 py-1 rounded transition-colors',
                filter === 'rejected' ? 'bg-bear/20 text-bear' : 'text-muted-foreground hover:bg-muted'
              )}
            >
              拒绝
            </button>
          </div>
          <button
            onClick={onRefresh}
            disabled={loading}
            className="p-1 hover:bg-muted rounded"
          >
            <RefreshCw className={clsx('w-4 h-4', loading && 'animate-spin')} />
          </button>
        </div>
      </div>
      
      {/* 统计 */}
      <div className="grid grid-cols-3 gap-2 mb-3">
        <div className="text-center p-2 bg-muted rounded">
          <div className="text-lg font-mono font-semibold">{signals.length}</div>
          <div className="text-[10px] text-muted-foreground">总信号</div>
        </div>
        <div className="text-center p-2 bg-bull/10 rounded">
          <div className="text-lg font-mono font-semibold text-bull">
            {signals.filter(s => s.aiDecision?.approved).length}
          </div>
          <div className="text-[10px] text-muted-foreground">AI通过</div>
        </div>
        <div className="text-center p-2 bg-bear/10 rounded">
          <div className="text-lg font-mono font-semibold text-bear">
            {signals.filter(s => s.aiDecision?.approved === false).length}
          </div>
          <div className="text-[10px] text-muted-foreground">AI拒绝</div>
        </div>
      </div>
      
      {/* 信号列表 */}
      <div className="space-y-2 max-h-[400px] overflow-y-auto">
        {filteredSignals.length === 0 ? (
          <div className="text-center text-muted-foreground py-8">
            <Bot className="w-8 h-8 mx-auto mb-2 opacity-50" />
            <p className="text-sm">暂无信号记录</p>
          </div>
        ) : (
          filteredSignals.map((signal) => (
            <div
              key={signal.id}
              className={clsx(
                'p-3 rounded-lg border transition-all',
                signal.aiDecision?.approved
                  ? 'bg-bull/5 border-bull/20'
                  : 'bg-muted border-border'
              )}
            >
              {/* 头部信息 */}
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  {/* 方向图标 */}
                  {signal.direction === 'CALL' ? (
                    <ArrowUpCircle className="w-5 h-5 text-bull" />
                  ) : (
                    <ArrowDownCircle className="w-5 h-5 text-bear" />
                  )}
                  <span className="font-medium">{signal.symbol}</span>
                  <span className={clsx(
                    'text-xs px-1.5 py-0.5 rounded',
                    signal.direction === 'CALL' 
                      ? 'bg-bull/20 text-bull' 
                      : 'bg-bear/20 text-bear'
                  )}>
                    {signal.direction}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {signal.duration}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">
                  {new Date(signal.timestamp).toLocaleTimeString()}
                </span>
              </div>
              
              {/* 价格和策略 */}
              <div className="flex items-center justify-between text-xs mb-2">
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">入场:</span>
                  <span className="font-mono">${signal.entryPrice.toLocaleString()}</span>
                </div>
                <div className="text-muted-foreground truncate max-w-[150px]" title={signal.strategyId}>
                  策略: {signal.strategyId?.replace('btc_', '').replace('eth_', '').replace(/_/g, ' ')}
                </div>
              </div>
              
              {/* 市场环境 */}
              <div className="flex items-center gap-3 text-xs mb-2">
                <span className={clsx(
                  'px-1.5 py-0.5 rounded',
                  signal.marketContext.regime === 'BULLISH' ? 'bg-bull/10 text-bull' :
                  signal.marketContext.regime === 'BEARISH' ? 'bg-bear/10 text-bear' :
                  'bg-muted text-muted-foreground'
                )}>
                  {signal.marketContext.regime}
                </span>
                <span className="text-muted-foreground">
                  RSI: <span className="font-mono">{signal.marketContext.rsi.toFixed(1)}</span>
                </span>
                <span className="text-muted-foreground">
                  CVD: <span className={clsx(
                    'font-mono',
                    signal.marketContext.cvd > 0 ? 'text-bull' : 'text-bear'
                  )}>
                    {signal.marketContext.cvd > 0 ? '+' : ''}{signal.marketContext.cvd.toFixed(1)}
                  </span>
                </span>
              </div>
              
              {/* AI 决策 */}
              {signal.aiDecision && (
                <div className={clsx(
                  'p-2 rounded text-xs',
                  signal.aiDecision.approved ? 'bg-bull/10' : 'bg-bear/10'
                )}>
                  <div className="flex items-center gap-2 mb-1">
                    <Bot className="w-4 h-4" />
                    <span className="font-medium">AI 决策</span>
                    {signal.aiDecision.approved ? (
                      <span className="flex items-center gap-1 text-bull">
                        <ThumbsUp className="w-3 h-3" />
                        通过
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 text-bear">
                        <ThumbsDown className="w-3 h-3" />
                        拒绝
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      置信度: {signal.aiDecision.confidence}%
                    </span>
                  </div>
                  <p className="text-muted-foreground leading-relaxed">
                    {signal.aiDecision.reason}
                  </p>
                </div>
              )}
              
              {/* 结果状态 */}
              {signal.result !== 'PENDING' && (
                <div className={clsx(
                  'mt-2 text-xs font-medium',
                  signal.result === 'WIN' ? 'text-bull' : 'text-bear'
                )}>
                  结果: {signal.result === 'WIN' ? '✓ 盈利' : '✗ 亏损'}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </Card>
  );
}

// ============================================================
// 交易记录面板
// ============================================================
function TradeHistoryPanel({
  trades,
  loading,
  onRefresh,
}: {
  trades: TradeRecord[];
  loading: boolean;
  onRefresh: () => void;
}) {
  // 统计
  const wins = trades.filter(t => t.pnl > 0).length;
  const losses = trades.filter(t => t.pnl <= 0).length;
  const totalPnl = trades.reduce((sum, t) => sum + t.pnl, 0);
  const winRate = trades.length > 0 ? (wins / trades.length) * 100 : 0;

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <History className="w-4 h-4" />
          交易记录
        </h3>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            共 {trades.length} 笔
          </span>
          <button
            onClick={onRefresh}
            disabled={loading}
            className="p-1 hover:bg-muted rounded"
          >
            <RefreshCw className={clsx('w-4 h-4', loading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {/* 统计摘要 */}
      <div className="grid grid-cols-4 gap-2 mb-3">
        <div className="text-center p-2 bg-muted rounded">
          <div className="text-lg font-mono font-semibold">{trades.length}</div>
          <div className="text-[10px] text-muted-foreground">总交易</div>
        </div>
        <div className="text-center p-2 bg-bull/10 rounded">
          <div className="text-lg font-mono font-semibold text-bull">{wins}</div>
          <div className="text-[10px] text-muted-foreground">盈利</div>
        </div>
        <div className="text-center p-2 bg-bear/10 rounded">
          <div className="text-lg font-mono font-semibold text-bear">{losses}</div>
          <div className="text-[10px] text-muted-foreground">亏损</div>
        </div>
        <div className="text-center p-2 bg-muted rounded">
          <div className={clsx(
            'text-lg font-mono font-semibold',
            winRate >= 50 ? 'text-bull' : 'text-bear'
          )}>
            {winRate.toFixed(0)}%
          </div>
          <div className="text-[10px] text-muted-foreground">胜率</div>
        </div>
      </div>

      {/* 交易列表 */}
      <div className="space-y-2 max-h-[400px] overflow-y-auto">
        {trades.length === 0 ? (
          <div className="text-center text-muted-foreground py-8">
            <History className="w-8 h-8 mx-auto mb-2 opacity-50" />
            <p className="text-sm">暂无交易记录</p>
          </div>
        ) : (
          trades.map((trade) => (
            <div
              key={trade.id}
              className={clsx(
                'p-3 rounded-lg border',
                trade.pnl > 0 ? 'bg-bull/5 border-bull/20' : 'bg-bear/5 border-bear/20'
              )}
            >
              {/* 头部: 币种 + 方向 + 时间 */}
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className={clsx(
                    'px-2 py-0.5 rounded text-xs font-medium',
                    trade.side === 'LONG' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear'
                  )}>
                    {trade.side === 'LONG' ? '多' : '空'} {trade.leverage}x
                  </span>
                  <span className="font-medium">{trade.symbol.replace('-USDT-SWAP', '')}</span>
                </div>
                <div className={clsx(
                  'font-mono font-semibold',
                  trade.pnl > 0 ? 'text-bull' : 'text-bear'
                )}>
                  {trade.pnl > 0 ? '+' : ''}{trade.pnl.toFixed(2)} U
                </div>
              </div>

              {/* 价格详情 */}
              <div className="grid grid-cols-2 gap-2 text-xs mb-2">
                <div>
                  <span className="text-muted-foreground">开仓:</span>
                  <span className="font-mono ml-1">${trade.entryPrice.toLocaleString()}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">平仓:</span>
                  <span className="font-mono ml-1">${trade.exitPrice.toLocaleString()}</span>
                </div>
              </div>

              {/* 时间 + 原因 */}
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <div>
                  {new Date(trade.openTime).toLocaleString()} → {new Date(trade.closeTime).toLocaleString()}
                </div>
                <span className={clsx(
                  'px-1.5 py-0.5 rounded',
                  trade.closeReason === 'take_profit' ? 'bg-bull/10 text-bull' :
                  trade.closeReason === 'stop_loss' ? 'bg-bear/10 text-bear' :
                  'bg-muted'
                )}>
                  {trade.closeReason === 'take_profit' ? '止盈' :
                   trade.closeReason === 'stop_loss' ? '止损' :
                   trade.closeReason === 'flatten' ? '平仓' :
                   trade.closeReason}
                </span>
              </div>
            </div>
          ))
        )}
      </div>

      {/* 总盈亏 */}
      {trades.length > 0 && (
        <div className="mt-3 pt-3 border-t border-border flex items-center justify-between">
          <span className="text-sm text-muted-foreground">总盈亏</span>
          <span className={clsx(
            'font-mono font-bold text-lg',
            totalPnl >= 0 ? 'text-bull' : 'text-bear'
          )}>
            {totalPnl >= 0 ? '+' : ''}{totalPnl.toFixed(2)} USDT
          </span>
        </div>
      )}
    </Card>
  );
}

// ============================================================
// 策略管理组件
// ============================================================
function StrategyManager({
  enabledStrategies,
  onToggleStrategy,
  onRemoveStrategy,
  onRefresh,
}: {
  enabledStrategies: EnabledStrategy[];
  onToggleStrategy: (id: string) => void;
  onRemoveStrategy: (id: string) => void;
  onRefresh: () => void;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <BarChart2 className="w-4 h-4" />
          合约策略 ({enabledStrategies.length})
        </h3>
        <Button variant="outline" size="sm" onClick={onRefresh}>
          <RefreshCw className="w-3 h-3 mr-1" />
          刷新
        </Button>
      </div>
      <div className="space-y-2 max-h-[300px] overflow-y-auto">
        {enabledStrategies.length === 0 ? (
          <div className="text-center text-muted-foreground py-6">
            <p className="text-sm">暂无合约策略</p>
            <p className="text-xs mt-1">请在「合约因子」页面挖掘并保存策略</p>
          </div>
        ) : (
          enabledStrategies.map((strategy) => (
            <div
              key={strategy.id}
              className={clsx(
                'flex items-center justify-between p-3 rounded-lg transition-all',
                strategy.enabled ? 'bg-bull/10 border border-bull/20' : 'bg-muted'
              )}
            >
              <div className="flex-1 min-w-0">
                <div className="font-mono text-xs truncate" title={strategy.composition}>
                  {strategy.composition}
                </div>
                <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                  <span className={strategy.winRate >= 50 ? 'text-bull' : ''}>
                    胜率 {strategy.winRate.toFixed(1)}%
                  </span>
                  <span>{strategy.signals} 笔</span>
                  {strategy.leverage && <span>{strategy.leverage}x</span>}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={strategy.enabled}
                    onChange={() => onToggleStrategy(strategy.id)}
                    className="accent-bull"
                  />
                  <span className="text-xs">启用</span>
                </label>
                <button
                  onClick={() => onRemoveStrategy(strategy.id)}
                  className="p-1 hover:bg-muted rounded text-muted-foreground hover:text-bear"
                  title="从列表移除"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}

// ============================================================
// 主页面
// ============================================================
export default function AutopilotPage() {
  const [status, setStatus] = useState<AutopilotStatus | null>(null);
  const [positions, setPositions] = useState<Position[]>([]);
  const [events, setEvents] = useState<DecisionEvent[]>([]);
  const [apiKeyConfig, setApiKeyConfig] = useState<ApiKeyConfig | null>(null);
  const [riskMode, setRiskMode] = useState<RiskMode>('balanced');
  const [loading, setLoading] = useState(false);
  const [enabledStrategies, setEnabledStrategies] = useState<EnabledStrategy[]>([]);
  const [pnlHistory, setPnlHistory] = useState<{ time: number; pnl: number }[]>([]);
  const [scannerStats, setScannerStats] = useState<ScannerStats | null>(null);
  const [scannerCandidates, setScannerCandidates] = useState<ScannerCandidate[]>([]);
  const [scannerLoading, setScannerLoading] = useState(false);
  const [signalHistory, setSignalHistory] = useState<SignalRecord[]>([]);
  const [signalLoading, setSignalLoading] = useState(false);
  const [tradeHistory, setTradeHistory] = useState<TradeRecord[]>([]);
  const [tradeLoading, setTradeLoading] = useState(false);
  
  // 交易配置
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [tradingConfig, setTradingConfig] = useState<TradingConfig>(DEFAULT_TRADING_CONFIG['balanced']);
  
  // 从 localStorage 加载配置 (客户端)
  useEffect(() => {
    const saved = localStorage.getItem(AUTOPILOT_TRADING_CONFIG_KEY);
    if (saved) {
      try {
        setTradingConfig(JSON.parse(saved));
      } catch (e) {
        // ignore
      }
    }
  }, []);

  // 获取状态
  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/autopilot/status`);
      if (res.ok) {
        const data = await res.json();
        setStatus(data.status);
        setPositions(data.positions || []);
        setEvents(data.events || []);
        if (data.config) {
          setRiskMode(data.config.riskMode || 'balanced');
        }
        // 更新 PNL 历史
        if (data.status?.totalPnl !== undefined) {
          setPnlHistory(prev => {
            const newPoint = { time: Date.now(), pnl: data.status.totalPnl };
            const updated = [...prev, newPoint];
            // 保留最近 60 个点 (2分钟)
            return updated.slice(-60);
          });
        }
      }
    } catch (e) {
      console.error('Failed to fetch autopilot status:', e);
    }
  }, []);

  // 连接 API Key
  const handleConnect = async (apiKey: string, apiSecret: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/autopilot/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, apiSecret }),
      });
      if (res.ok) {
        const data = await res.json();
        setApiKeyConfig({
          connected: true,
          exchange: 'Binance',
          permissions: data.permissions || [],
          balance: data.balance,
        });
      }
    } catch (e) {
      console.error('Failed to connect API:', e);
    }
  };

  // 启动（实盘）
  const handleStart = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/autopilot/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ riskMode, simulation: false }),
      });
      if (res.ok) {
        await fetchStatus();
      }
    } catch (e) {
      console.error('Failed to start autopilot:', e);
    } finally {
      setLoading(false);
    }
  };

  // 启动（模拟模式）
  const handleStartSimulation = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/autopilot/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ riskMode, simulation: true }),
      });
      if (res.ok) {
        await fetchStatus();
      }
    } catch (e) {
      console.error('Failed to start simulation:', e);
    } finally {
      setLoading(false);
    }
  };

  // 停止
  const handleStop = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/autopilot/stop`, {
        method: 'POST',
      });
      if (res.ok) {
        await fetchStatus();
      }
    } catch (e) {
      console.error('Failed to stop autopilot:', e);
    } finally {
      setLoading(false);
    }
  };

  // 全部平仓
  const handleFlatten = async () => {
    if (!confirm('确定要平掉所有仓位吗？')) return;
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/autopilot/flatten`, {
        method: 'POST',
      });
      if (res.ok) {
        await fetchStatus();
      }
    } catch (e) {
      console.error('Failed to flatten positions:', e);
    } finally {
      setLoading(false);
    }
  };

  // 加载已启用策略 - 直接从后端加载合约策略
  const loadStrategies = useCallback(async () => {
    const allStrategies: EnabledStrategy[] = [];
    
    // 从后端加载合约策略
    try {
      const res = await fetch(`${API_BASE}/api/futures-lab/saved`);
      if (res.ok) {
        const data = await res.json();
        for (const s of (data.strategies || [])) {
          if (s.composition || s.paramsDesc) {
            allStrategies.push({
              id: s.id,
              composition: s.composition || s.paramsDesc,
              winRate: s.metrics?.winRate || 0,
              signals: s.metrics?.signals || 0,
              enabled: s.enabled !== false,
              leverage: s.leverage || 10,
              tpAtrMultiple: s.tpAtrMultiple || 2,
              slAtrMultiple: s.slAtrMultiple || 1,
            });
          }
        }
      }
    } catch (e) {
      console.error('Failed to load futures strategies:', e);
    }
    
    setEnabledStrategies(allStrategies);
  }, []);

  useEffect(() => {
    loadStrategies();
  }, [loadStrategies]);
  
  // 保存已启用策略
  const saveEnabledStrategies = (strategies: EnabledStrategy[]) => {
    setEnabledStrategies(strategies);
    localStorage.setItem(AUTOPILOT_ENABLED_STRATEGIES_KEY, JSON.stringify(strategies));
  };
  
  // 切换策略启用状态
  const handleToggleStrategy = (id: string) => {
    const updated = enabledStrategies.map(s =>
      s.id === id ? { ...s, enabled: !s.enabled } : s
    );
    saveEnabledStrategies(updated);
  };
  
  // 移除策略
  const handleRemoveStrategy = (id: string) => {
    const updated = enabledStrategies.filter(s => s.id !== id);
    saveEnabledStrategies(updated);
  };
  
  // 获取扫描器状态
  const fetchScannerStatus = useCallback(async () => {
    setScannerLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/autopilot/scanner`);
      if (res.ok) {
        const data = await res.json();
        setScannerStats(data.stats);
        setScannerCandidates(data.candidates || []);
      }
    } catch (e) {
      console.error('Failed to fetch scanner status:', e);
    } finally {
      setScannerLoading(false);
    }
  }, []);
  
  // 获取信号历史
  const fetchSignalHistory = useCallback(async () => {
    setSignalLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/trades/history?limit=50`);
      if (res.ok) {
        const data = await res.json();
        setSignalHistory(data.trades || []);
      }
    } catch (e) {
      console.error('Failed to fetch signal history:', e);
    } finally {
      setSignalLoading(false);
    }
  }, []);

  // 获取交易历史记录
  const fetchTradeHistory = useCallback(async () => {
    setTradeLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/autopilot/trades?limit=50`);
      if (res.ok) {
        const data = await res.json();
        setTradeHistory(data.trades || []);
      }
    } catch (e) {
      console.error('Failed to fetch trade history:', e);
    } finally {
      setTradeLoading(false);
    }
  }, []);

  // 初始化 & 轮询
  useEffect(() => {
    // 尝试自动连接保存的API Key
    const savedKey = localStorage.getItem(AUTOPILOT_API_KEY);
    const savedSecret = localStorage.getItem(AUTOPILOT_API_SECRET);
    if (savedKey && savedSecret && !apiKeyConfig?.connected) {
      handleConnect(savedKey, savedSecret);
    }
    
    fetchStatus();
    fetchScannerStatus();
    fetchSignalHistory();
    fetchTradeHistory();
    const interval = setInterval(fetchStatus, 2000);
    const scannerInterval = setInterval(fetchScannerStatus, 3000); // 扫描器3秒刷新一次
    const signalInterval = setInterval(fetchSignalHistory, 5000); // 信号历史5秒刷新
    const tradeInterval = setInterval(fetchTradeHistory, 5000); // 交易记录5秒刷新
    return () => {
      clearInterval(interval);
      clearInterval(scannerInterval);
      clearInterval(signalInterval);
      clearInterval(tradeInterval);
    };
  }, [fetchStatus, fetchScannerStatus, fetchSignalHistory, fetchTradeHistory]);

  return (
    <div className="min-h-screen bg-background">
      <Header />
      
      <main className="container mx-auto px-4 py-6 max-w-7xl">
        {/* 顶部: 标题 + 控制 + 统计 */}
        <Card className="p-4 mb-6">
          <div className="flex flex-col lg:flex-row lg:items-center gap-4">
            {/* 左侧: 标题 + 启动按钮 */}
            <div className="flex items-center gap-4">
              <div>
                <h1 className="text-xl font-bold font-display flex items-center gap-2">
                  <Zap className="w-5 h-5 text-accent" />
                  AI Autopilot
                </h1>
                {status?.running ? (
                  <div className="flex items-center gap-2 mt-1">
                    <div className={clsx(
                      'w-2 h-2 rounded-full animate-pulse',
                      status.simulation ? 'bg-warning' : 'bg-bull'
                    )} />
                    <span className={clsx(
                      'text-xs font-medium',
                      status.simulation ? 'text-warning' : 'text-bull'
                    )}>
                      {status.simulation ? '模拟中' : '实盘中'}
                    </span>
                    {status.balance && (
                      <span className="text-xs text-muted-foreground">
                        ${status.balance.toLocaleString()}
                      </span>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground mt-1">全自动合约量化</p>
                )}
              </div>
              
              {/* 启动/停止按钮 */}
              <div className="flex items-center gap-2">
                {/* 配置按钮 */}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowConfigModal(true)}
                  disabled={status?.running}
                  title="交易配置"
                >
                  <Settings className="w-4 h-4" />
                </Button>
                
                {!status?.running ? (
                  <>
                    <Button
                      size="sm"
                      className="bg-gradient-to-r from-warning to-orange-400"
                      onClick={handleStartSimulation}
                    >
                      <Play className="w-4 h-4 mr-1" />
                      模拟 ${tradingConfig.initialBalance.toLocaleString()}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleStart}
                      disabled={!apiKeyConfig?.connected}
                    >
                      实盘
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      className="border-bear text-bear hover:bg-bear/10"
                      onClick={handleStop}
                    >
                      <Square className="w-4 h-4 mr-1" />
                      停止
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleFlatten}
                    >
                      平仓
                    </Button>
                  </>
                )}
              </div>
            </div>
            
            {/* 中间: 核心统计 */}
            <div className="flex-1 grid grid-cols-3 md:grid-cols-6 gap-3">
              <div className="text-center">
                <div className="text-xs text-muted-foreground">今日盈亏</div>
                <div className={clsx(
                  'font-mono font-semibold',
                  (status?.dailyPnl || 0) >= 0 ? 'text-bull' : 'text-bear'
                )}>
                  {(status?.dailyPnl || 0) >= 0 ? '+' : ''}{(status?.dailyPnl || 0).toFixed(2)}
                </div>
              </div>
              <div className="text-center">
                <div className="text-xs text-muted-foreground">未实现</div>
                <div className={clsx(
                  'font-mono font-semibold',
                  positions.reduce((s, p) => s + p.pnl, 0) >= 0 ? 'text-bull' : 'text-bear'
                )}>
                  {positions.reduce((s, p) => s + p.pnl, 0) >= 0 ? '+' : ''}
                  {positions.reduce((s, p) => s + p.pnl, 0).toFixed(2)}
                </div>
              </div>
              <div className="text-center">
                <div className="text-xs text-muted-foreground">总盈亏</div>
                <div className={clsx(
                  'font-mono font-semibold',
                  (status?.totalPnl || 0) >= 0 ? 'text-bull' : 'text-bear'
                )}>
                  {(status?.totalPnl || 0) >= 0 ? '+' : ''}{(status?.totalPnl || 0).toFixed(2)}
                </div>
              </div>
              <div className="text-center">
                <div className="text-xs text-muted-foreground">胜率</div>
                <div className={clsx(
                  'font-mono font-semibold',
                  (status?.winRate || 0) >= 50 ? 'text-bull' : 'text-bear'
                )}>
                  {(status?.winRate || 0).toFixed(1)}%
                </div>
              </div>
              <div className="text-center">
                <div className="text-xs text-muted-foreground">交易</div>
                <div className="font-mono font-semibold">{status?.totalTrades || 0}</div>
              </div>
              <div className="text-center">
                <div className="text-xs text-muted-foreground">持仓</div>
                <div className="font-mono font-semibold">
                  {status?.currentPositions || 0}/{status?.maxPositions || 5}
                </div>
              </div>
            </div>
            
            {/* 右侧: 设置按钮 */}
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={fetchStatus}
              >
                <RefreshCw className="w-4 h-4" />
              </Button>
              <ApiKeyConnect config={apiKeyConfig} onConnect={handleConnect} />
            </div>
          </div>
          
          {/* 熔断状态 */}
          {status && (status.breakers.dailyLoss || status.breakers.maxDrawdown || status.breakers.consecutiveLoss) && (
            <div className="mt-3 p-2 bg-bear/10 border border-bear/20 rounded-lg flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-bear" />
              <span className="text-xs text-bear font-medium">
                风控熔断:
                {status.breakers.dailyLoss && ' 日亏损'}
                {status.breakers.maxDrawdown && ' 回撤'}
                {status.breakers.consecutiveLoss && ' 连亏'}
              </span>
            </div>
          )}
        </Card>

        {/* 主布局 */}
        <div className="space-y-6">
          {/* 第一行: 持仓 + 交易记录 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <PositionsCompact positions={positions} />
            <TradeHistoryPanel
              trades={tradeHistory}
              loading={tradeLoading}
              onRefresh={fetchTradeHistory}
            />
          </div>

          {/* 第二行: 风控 + PNL曲线 + 市场扫描 */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <RiskPanel status={status} />
            <PnlChart pnlHistory={pnlHistory} />
            <MarketScannerPanel
              stats={scannerStats}
              candidates={scannerCandidates}
              loading={scannerLoading}
              onRefresh={fetchScannerStatus}
            />
          </div>

          {/* 第三行: 策略 + 信号历史 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <StrategyManager
              enabledStrategies={enabledStrategies}
              onToggleStrategy={handleToggleStrategy}
              onRemoveStrategy={handleRemoveStrategy}
              onRefresh={loadStrategies}
            />
            <SignalHistoryPanel
              signals={signalHistory}
              loading={signalLoading}
              onRefresh={fetchSignalHistory}
            />
          </div>
          
          {/* 第四行: 事件流 */}
          <DecisionFeed events={events} />
        </div>
      </main>
      
      {/* 交易配置弹窗 */}
      {showConfigModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-card border border-border rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold flex items-center gap-2">
                <Settings className="w-5 h-5" />
                交易配置
              </h3>
              <button onClick={() => setShowConfigModal(false)}>
                <X className="w-5 h-5 text-muted-foreground" />
              </button>
            </div>
            
            {/* 风险模式选择 */}
            <div className="mb-6">
              <label className="block text-sm font-medium mb-3">风险模式</label>
              <RiskModeSelector
                selected={riskMode}
                onChange={(mode) => {
                  setRiskMode(mode);
                  // 切换风险模式时重置配置
                  setTradingConfig(DEFAULT_TRADING_CONFIG[mode]);
                }}
                disabled={status?.running}
              />
            </div>
            
            {/* 详细配置 */}
            <div className="mb-6">
              <label className="block text-sm font-medium mb-3">交易参数</label>
              <TradingConfigPanel
                config={tradingConfig}
                onChange={(config) => {
                  setTradingConfig(config);
                  // 保存到 localStorage
                  localStorage.setItem(AUTOPILOT_TRADING_CONFIG_KEY, JSON.stringify(config));
                }}
                riskMode={riskMode}
                disabled={status?.running}
              />
            </div>
            
            {/* 当前配置摘要 */}
            <div className="p-4 bg-muted/50 rounded-lg mb-4">
              <div className="text-sm font-medium mb-2">配置摘要</div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">初始资金</span>
                  <span className="font-mono">${tradingConfig.initialBalance.toLocaleString()}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">默认杠杆</span>
                  <span className="font-mono">{tradingConfig.defaultLeverage}x</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">单笔风险</span>
                  <span className="font-mono">{(tradingConfig.riskPerTrade * 100).toFixed(1)}%</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">最大持仓</span>
                  <span className="font-mono">{tradingConfig.maxPositions}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">止盈/止损</span>
                  <span className="font-mono">{tradingConfig.tpAtrMultiple}x / {tradingConfig.slAtrMultiple}x ATR</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">手续费</span>
                  <span className="font-mono">{(tradingConfig.feeRate * 100).toFixed(3)}%</span>
                </div>
              </div>
            </div>
            
            {/* 操作按钮 */}
            <div className="flex gap-3">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => setShowConfigModal(false)}
              >
                取消
              </Button>
              <Button
                className="flex-1"
                onClick={() => {
                  // 保存配置
                  localStorage.setItem(AUTOPILOT_TRADING_CONFIG_KEY, JSON.stringify(tradingConfig));
                  setShowConfigModal(false);
                }}
              >
                保存配置
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
