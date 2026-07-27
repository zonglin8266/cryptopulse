'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  BadgeDollarSign,
  CheckCircle2,
  ChevronLeft,
  Clock3,
  Loader2,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui';
import {
  fetchHibtStatus,
  HibtApiError,
  type HibtDirection,
  type HibtMarket,
  type HibtPlaceResponse,
  type HibtPreviewResponse,
  type HibtStatus,
  type HibtSymbol,
  placeHibtOrder,
  previewHibtOrder,
  reconcileHibtOrder,
} from '@/lib/hibtApi';

type Phase = 'configure' | 'authorize' | 'review' | 'submitting' | 'result' | 'unknown';
type Notice = { tone: 'error' | 'success' | 'warning'; message: string };

const CAPTCHA_TTL_MS = 90_000;
const CAPTCHA_FIELDS = ['lot_number', 'captcha_output', 'pass_token', 'gen_time'] as const;

function marketLabel(symbol: HibtSymbol): string {
  return symbol === 'btc_usdt' ? 'BTC / USDT' : 'ETH / USDT';
}

function newChannel(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isCaptchaValue(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return CAPTCHA_FIELDS.every((field) => typeof record[field] === 'string' && record[field] !== '');
}

function captchaDocument(captchaId: string, channel: string): string {
  const safeCaptchaId = JSON.stringify(captchaId);
  const safeChannel = JSON.stringify(channel);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https:; connect-src https:; img-src https: data: blob:; style-src 'unsafe-inline' https:; font-src https: data:; frame-src https:">
  <style>html,body{margin:0;min-height:320px;background:transparent;color:#a1a1aa;font:13px system-ui,sans-serif;overflow:auto}#captcha{min-height:320px;display:flex;align-items:flex-start;justify-content:center;padding-top:8px;box-sizing:border-box}.loading{padding:16px}</style>
</head>
<body>
  <div id="captcha"><span class="loading">正在加载交易验证...</span></div>
  <script>
    const channel = ${safeChannel};
    const send = (type, payload) => parent.postMessage({ source: 'hibt-captcha', channel, type, payload }, '*');
    const sendHeight = () => send('resize', Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, 320));
    if (typeof ResizeObserver === 'function') new ResizeObserver(sendHeight).observe(document.documentElement);
    if (typeof MutationObserver === 'function') new MutationObserver(sendHeight).observe(document.body, { childList: true, subtree: true, attributes: true });
    function boot() {
      if (typeof initGeetest4 !== 'function') { send('error', '交易验证组件不可用'); return; }
      initGeetest4({
        captchaId: ${safeCaptchaId},
        product: 'float',
        protocol: 'https://',
        hideSuccess: true,
        language: 'zho'
      }, function (captcha) {
        captcha.onReady(function () {
          document.getElementById('captcha').textContent = '';
          captcha.appendTo('#captcha');
          sendHeight();
          send('ready');
        });
        captcha.onSuccess(function () { send('success', captcha.getValidate()); });
        captcha.onError(function () { send('error', '交易验证失败'); });
      });
    }
  </script>
  <script src="https://static.geetest.com/v4/gt4.js" onload="boot()" onerror="send('error','交易验证组件加载失败')"></script>
</body>
</html>`;
}

function HibtCaptchaFrame({
  captchaId,
  channel,
  onReady,
  onSuccess,
  onError,
}: {
  captchaId: string;
  channel: string;
  onReady: () => void;
  onSuccess: (value: Record<string, unknown>) => void;
  onError: (message: string) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [frameHeight, setFrameHeight] = useState(360);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.source !== 'hibt-captcha' || data.channel !== channel) return;
      if (data.type === 'ready') onReady();
      if (data.type === 'success' && isCaptchaValue(data.payload)) onSuccess(data.payload);
      if (data.type === 'error') onError(typeof data.payload === 'string' ? data.payload : '交易验证失败');
      if (data.type === 'resize' && typeof data.payload === 'number' && Number.isFinite(data.payload)) {
        setFrameHeight(Math.min(560, Math.max(320, Math.ceil(data.payload))));
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [channel, onError, onReady, onSuccess]);

  return (
    <iframe
      ref={iframeRef}
      title="HIBT 交易验证"
      sandbox="allow-forms allow-scripts"
      srcDoc={captchaDocument(captchaId, channel)}
      className="w-full border-0 bg-transparent"
      style={{ height: frameHeight }}
    />
  );
}

export function HibtTrading() {
  const [isOpen, setIsOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('configure');
  const [status, setStatus] = useState<HibtStatus | null>(null);
  const [markets, setMarkets] = useState<HibtMarket[]>([]);
  const [symbol, setSymbol] = useState<HibtSymbol | null>(null);
  const [timeUnit, setTimeUnit] = useState<number | null>(null);
  const [direction, setDirection] = useState<HibtDirection | null>(null);
  const [preview, setPreview] = useState<HibtPreviewResponse | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [captchaValidate, setCaptchaValidate] = useState<Record<string, unknown> | null>(null);
  const [captchaSolvedAt, setCaptchaSolvedAt] = useState<number | null>(null);
  const [captchaReady, setCaptchaReady] = useState(false);
  const [captchaChannel, setCaptchaChannel] = useState(newChannel);
  const [loading, setLoading] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [result, setResult] = useState<HibtPlaceResponse | null>(null);
  const modalSessionRef = useRef(0);
  const authorizeRef = useRef(false);
  const authorizeGenerationRef = useRef(0);
  const submitRef = useRef(false);
  const reconcileRef = useRef(false);

  const selectedMarket = useMemo(
    () => markets.find((market) => market.symbol === symbol) || null,
    [markets, symbol],
  );
  const selectedPeriod = useMemo(
    () => selectedMarket?.periods.find((period) => period.period === timeUnit) || null,
    [selectedMarket, timeUnit],
  );
  const selectedPayout = selectedPeriod && direction
    ? direction === 1 ? selectedPeriod.callPayout : selectedPeriod.putPayout
    : 0;
  const frozenPayout = preview?.order.payout || selectedPayout;
  const breakEven = frozenPayout > 0 ? (100 / (1 + frozenPayout / 100)).toFixed(1) : '--';
  const amountAllowed = Boolean(
    selectedPeriod && selectedPeriod.minAmount <= 5 && selectedPeriod.maxAmount >= 5,
  );
  const directionAllowed = Boolean(
    selectedMarket &&
    direction &&
    selectedMarket.tradeType === 0 &&
    (direction === 1 ? selectedMarket.enableCall : selectedMarket.enablePut),
  );
  const orderConfigured = Boolean(symbol && timeUnit && direction && amountAllowed && directionAllowed);
  const isSubmitting = phase === 'submitting';
  const isBusyBlocking = isSubmitting || reconciling;

  const invalidateCaptcha = useCallback(() => {
    setCaptchaValidate(null);
    setCaptchaSolvedAt(null);
    setCaptchaReady(false);
    setConfirmed(false);
    setCaptchaChannel(newChannel());
  }, []);

  const handleCaptchaReady = useCallback(() => {
    setCaptchaReady(true);
  }, []);

  const handleCaptchaSuccess = useCallback((value: Record<string, unknown>) => {
    setCaptchaValidate(value);
    setCaptchaSolvedAt(Date.now());
    setNotice({ tone: 'success', message: '交易验证已完成' });
  }, []);

  const handleCaptchaError = useCallback((message: string) => {
    setCaptchaReady(false);
    setNotice({ tone: 'error', message });
  }, []);

  const resetOrder = useCallback(() => {
    authorizeRef.current = false;
    authorizeGenerationRef.current += 1;
    submitRef.current = false;
    reconcileRef.current = false;
    setPhase('configure');
    setStatus(null);
    setMarkets([]);
    setSymbol(null);
    setTimeUnit(null);
    setDirection(null);
    setPreview(null);
    setConfirmed(false);
    setCaptchaValidate(null);
    setCaptchaSolvedAt(null);
    setCaptchaReady(false);
    setCaptchaChannel(newChannel());
    setLoading(false);
    setReconciling(false);
    setNotice(null);
    setResult(null);
  }, []);

  const refreshStatus = useCallback(async (session: number) => {
    setLoading(true);
    setNotice(null);
    try {
      const response = await fetchHibtStatus();
      if (modalSessionRef.current !== session) return;
      setStatus(response.status);
      setMarkets(response.markets);
    } catch (error) {
      if (modalSessionRef.current !== session) return;
      setNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : '无法读取 HIBT 状态',
      });
    } finally {
      if (modalSessionRef.current === session) setLoading(false);
    }
  }, []);

  const open = () => {
    modalSessionRef.current += 1;
    resetOrder();
    setIsOpen(true);
  };

  const close = useCallback(() => {
    if (submitRef.current || reconcileRef.current) return;
    modalSessionRef.current += 1;
    resetOrder();
    setIsOpen(false);
  }, [resetOrder]);

  useEffect(() => {
    if (!isOpen) return;
    const session = modalSessionRef.current;
    void refreshStatus(session);
  }, [isOpen, refreshStatus]);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitRef.current && !reconcileRef.current) close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [close, isOpen]);

  useEffect(() => {
    if (phase !== 'review' || !preview) return;
    const remaining = preview.order.expiresAt - Date.now();
    if (remaining <= 0) {
      setPreview(null);
      invalidateCaptcha();
      setPhase('authorize');
      setNotice({ tone: 'warning', message: '服务端订单确认已过期，请重新生成' });
      return;
    }
    const timer = window.setTimeout(() => {
      setPreview(null);
      invalidateCaptcha();
      setPhase('authorize');
      setNotice({ tone: 'warning', message: '服务端订单确认已过期，请重新生成' });
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [invalidateCaptcha, phase, preview]);

  useEffect(() => {
    if (!captchaSolvedAt) return;
    const timer = window.setTimeout(() => {
      invalidateCaptcha();
      setNotice({ tone: 'warning', message: '交易验证已过期，请重新完成验证' });
    }, CAPTCHA_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [captchaSolvedAt, invalidateCaptcha]);

  const selectSymbol = (next: HibtSymbol) => {
    setSymbol(next);
    setTimeUnit(null);
    setDirection(null);
    setPreview(null);
    invalidateCaptcha();
  };

  const moveBackToConfigure = () => {
    authorizeGenerationRef.current += 1;
    authorizeRef.current = false;
    setPreview(null);
    invalidateCaptcha();
    setNotice(null);
    setPhase('configure');
  };

  const authorizeOrder = async () => {
    if (!status?.liveReady || !orderConfigured || !symbol || !timeUnit || !direction) return;
    if (authorizeRef.current) return;
    authorizeRef.current = true;
    setLoading(true);
    setNotice(null);
    const session = modalSessionRef.current;
    const generation = authorizeGenerationRef.current + 1;
    authorizeGenerationRef.current = generation;
    try {
      const response = await previewHibtOrder({ symbol, direction, timeUnit });
      if (modalSessionRef.current !== session || authorizeGenerationRef.current !== generation) return;
      setPreview(response);
      invalidateCaptcha();
      setPhase('review');
    } catch (error) {
      if (modalSessionRef.current !== session || authorizeGenerationRef.current !== generation) return;
      setNotice({
        tone: 'error',
        message: error instanceof Error ? error.message : '无法生成服务端订单确认',
      });
    } finally {
      if (modalSessionRef.current === session && authorizeGenerationRef.current === generation) {
        authorizeRef.current = false;
        setLoading(false);
      }
    }
  };

  const submitOrder = async () => {
    if (!preview || !confirmed || !captchaValidate || !captchaSolvedAt) return;
    if (Date.now() - captchaSolvedAt > CAPTCHA_TTL_MS || submitRef.current) return;
    submitRef.current = true;
    setPhase('submitting');
    setLoading(true);
    setNotice(null);
    try {
      const placed = await placeHibtOrder(preview.token, captchaValidate);
      setResult(placed);
      setPhase('result');
    } catch (error) {
      if (!(error instanceof HibtApiError) || error.unknown) {
        setNotice({
          tone: 'warning',
          message: error instanceof Error
            ? `${error.message}。禁止重试，先在 HIBT 官方页面查单。`
            : '下单结果未知。禁止重试，先在 HIBT 官方页面查单。',
        });
        setPhase('unknown');
      } else {
        invalidateCaptcha();
        setNotice({ tone: 'error', message: error.message });
        setPhase('review');
      }
    } finally {
      submitRef.current = false;
      setLoading(false);
    }
  };

  const reconcileUnknownOrder = async () => {
    if (reconcileRef.current) return;
    reconcileRef.current = true;
    setReconciling(true);
    setNotice(null);
    const session = modalSessionRef.current;
    try {
      const response = await reconcileHibtOrder();
      if (modalSessionRef.current !== session) return;
      if (response.state === 'SUBMITTED') {
        setResult(response);
        setPhase('result');
      } else {
        setNotice({ tone: 'warning', message: response.message });
      }
    } catch (error) {
      if (modalSessionRef.current !== session) return;
      setNotice({
        tone: 'warning',
        message: error instanceof Error ? error.message : '查单失败，熔断保持不变',
      });
    } finally {
      if (modalSessionRef.current === session) {
        reconcileRef.current = false;
        setReconciling(false);
      }
    }
  };

  const renderOrderGrid = (order: {
    symbol: HibtSymbol;
    direction: HibtDirection;
    timeUnit: number;
    amount: number;
    payout: number;
    indexPrice?: string;
  }) => (
    <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-y border-border py-4 text-sm">
      <div><p className="text-xs text-muted-foreground">标的</p><p className="mt-1 font-medium">{marketLabel(order.symbol)}</p></div>
      <div><p className="text-xs text-muted-foreground">方向</p><p className={`mt-1 font-medium ${order.direction === 1 ? 'text-bull' : 'text-bear'}`}>{order.direction === 1 ? '看涨 CALL' : '看跌 PUT'}</p></div>
      <div><p className="text-xs text-muted-foreground">期限</p><p className="mt-1 font-mono font-medium">{order.timeUnit} 分钟</p></div>
      <div><p className="text-xs text-muted-foreground">金额</p><p className="mt-1 font-mono font-semibold">{order.amount.toFixed(2)} USDT</p></div>
      <div><p className="text-xs text-muted-foreground">收益率</p><p className="mt-1 font-mono font-medium">{order.payout}%</p></div>
      <div><p className="text-xs text-muted-foreground">盈亏平衡</p><p className="mt-1 font-mono font-medium">{(100 / (1 + order.payout / 100)).toFixed(1)}%</p></div>
      {order.indexPrice && <div className="col-span-2"><p className="text-xs text-muted-foreground">预览指数价</p><p className="mt-1 font-mono font-medium">{order.indexPrice}</p></div>}
    </div>
  );

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={open}
        className="h-11 w-11 shrink-0 px-0 sm:w-auto sm:px-3"
        aria-label="HIBT 5U 下单"
        title="HIBT 5U 下单"
      >
        <BadgeDollarSign className="h-4 w-4 text-warning" />
        <span className="hidden sm:inline">HIBT 5U</span>
      </Button>

      {isOpen && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-end justify-center p-0 sm:items-center sm:p-4">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={isBusyBlocking ? undefined : close} />
          <section
            className="relative z-10 flex max-h-[calc(100dvh-1rem)] w-full max-w-xl flex-col overflow-hidden rounded-t-lg border border-border bg-card shadow-2xl sm:max-h-[calc(100dvh-2rem)] sm:rounded-lg"
            role="dialog"
            aria-modal="true"
            aria-labelledby="hibt-trading-title"
          >
            <header className="flex items-center justify-between border-b border-border px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning">
                  <BadgeDollarSign className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 id="hibt-trading-title" className="truncate text-base font-semibold">HIBT 实盘订单</h2>
                  <p className="text-xs text-muted-foreground">固定 5.00 USDT · 单日最多一笔</p>
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={close} disabled={isBusyBlocking} className="h-11 w-11 shrink-0 p-0" aria-label="关闭">
                <X className="h-4 w-4" />
              </Button>
            </header>

            <div className="overflow-y-auto px-4 py-4 sm:px-5">
              {!['result', 'unknown', 'submitting'].includes(phase) && (
                <div className="mb-4 flex items-center justify-between border-b border-border pb-3">
                  <div className="flex items-center gap-2 text-sm">
                    {status?.liveReady ? (
                      <><ShieldCheck className="h-4 w-4 text-bull" /><span className="text-bull">本地实盘配置就绪</span></>
                    ) : (
                      <><LockKeyhole className="h-4 w-4 text-warning" /><span className="text-warning">实盘锁定</span></>
                    )}
                  </div>
                  {(phase === 'configure' || phase === 'authorize') && (
                    <Button variant="ghost" size="sm" onClick={() => void refreshStatus(modalSessionRef.current)} disabled={loading} className="h-11 w-11 p-0" aria-label="刷新 HIBT 状态" title="刷新状态">
                      <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                    </Button>
                  )}
                </div>
              )}

              {phase === 'configure' && (
                <div className="space-y-5">
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-muted-foreground">交易标的</label>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="交易标的">
                      {(['btc_usdt', 'eth_usdt'] as HibtSymbol[]).map((value) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => selectSymbol(value)}
                          disabled={!markets.some((market) => market.symbol === value)}
                          className={`h-11 rounded-md border px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                            symbol === value
                              ? 'border-accent bg-accent/15 text-foreground'
                              : 'border-border bg-background text-muted-foreground hover:bg-muted'
                          }`}
                        >
                          {marketLabel(value)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-medium text-muted-foreground">到期期限</label>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6" role="group" aria-label="到期期限">
                      {(selectedMarket?.periods || []).map((period) => {
                        const enabled = selectedMarket?.tradeType === 0 && period.minAmount <= 5 && period.maxAmount >= 5;
                        return (
                          <button
                            key={period.period}
                            type="button"
                            onClick={() => {
                              setTimeUnit(period.period);
                              setPreview(null);
                              invalidateCaptcha();
                            }}
                            disabled={!enabled}
                            className={`h-11 rounded-md border text-sm font-mono transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                              timeUnit === period.period
                                ? 'border-accent bg-accent text-accent-foreground'
                                : 'border-border bg-background text-muted-foreground hover:bg-muted'
                            }`}
                          >
                            {period.period}m
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-medium text-muted-foreground">方向</label>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="订单方向">
                      <button
                        type="button"
                        onClick={() => {
                          setDirection(1);
                          setPreview(null);
                          invalidateCaptcha();
                        }}
                        disabled={!selectedMarket?.enableCall || selectedMarket?.tradeType !== 0}
                        className={`flex h-14 items-center justify-center gap-2 rounded-md border text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                          direction === 1 ? 'border-bull bg-bull-muted text-bull' : 'border-border bg-background text-muted-foreground hover:bg-muted'
                        }`}
                      >
                        <TrendingUp className="h-5 w-5" />看涨 CALL
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDirection(-1);
                          setPreview(null);
                          invalidateCaptcha();
                        }}
                        disabled={!selectedMarket?.enablePut || selectedMarket?.tradeType !== 0}
                        className={`flex h-14 items-center justify-center gap-2 rounded-md border text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                          direction === -1 ? 'border-bear bg-bear-muted text-bear' : 'border-border bg-background text-muted-foreground hover:bg-muted'
                        }`}
                      >
                        <TrendingDown className="h-5 w-5" />看跌 PUT
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3 border-y border-border py-4">
                    <div><p className="text-xs text-muted-foreground">金额</p><p className="mt-1 font-mono text-base font-semibold">5.00 U</p></div>
                    <div><p className="text-xs text-muted-foreground">当前收益率</p><p className="mt-1 font-mono text-base font-semibold text-bull">{selectedPayout ? `${selectedPayout}%` : '--'}</p></div>
                    <div><p className="text-xs text-muted-foreground">盈亏平衡胜率</p><p className="mt-1 font-mono text-base font-semibold">{breakEven}%</p></div>
                  </div>

                  {status && !status.liveReady && (
                    <div className="flex gap-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <p>缺少：{status.missing.join('、')}。当前不会发送真实订单。</p>
                    </div>
                  )}

                  <Button type="button" className="h-11 w-full" onClick={() => setPhase('authorize')} disabled={!orderConfigured}>
                    核对 5U 订单
                  </Button>
                </div>
              )}

              {phase === 'authorize' && symbol && direction && timeUnit && (
                <div className="space-y-5">
                  <button type="button" onClick={moveBackToConfigure} disabled={loading} className="flex h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50">
                    <ChevronLeft className="h-4 w-4" />修改订单
                  </button>

                  {renderOrderGrid({
                    symbol,
                    direction,
                    timeUnit,
                    amount: 5,
                    payout: selectedPayout,
                    indexPrice: selectedMarket?.indexPrice,
                  })}

                  {status && !status.liveReady && (
                    <div className="flex gap-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
                      <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0" />
                      <p>实盘锁定：{status.missing.join('、')}</p>
                    </div>
                  )}

                  {notice && (
                    <div className="rounded-md border border-bear/40 bg-bear-muted p-3 text-sm text-bear" role="status">{notice.message}</div>
                  )}

                  <Button
                    type="button"
                    className="h-11 w-full"
                    onClick={() => void authorizeOrder()}
                    disabled={!status?.liveReady || loading}
                  >
                    {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
                    生成服务端订单确认
                  </Button>
                </div>
              )}

              {phase === 'review' && preview && (
                <div className="space-y-5">
                  <button type="button" onClick={moveBackToConfigure} className="flex h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
                    <ChevronLeft className="h-4 w-4" />放弃并修改订单
                  </button>

                  {renderOrderGrid(preview.order)}

                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Clock3 className="h-4 w-4" />
                    服务端确认有效至 {new Date(preview.order.expiresAt).toLocaleTimeString('zh-CN', { hour12: false })}
                  </div>

                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">HIBT 交易验证</span>
                      {captchaValidate && <span className="flex items-center gap-1 text-xs text-bull"><CheckCircle2 className="h-3.5 w-3.5" />已通过</span>}
                    </div>
                    {!captchaValidate && (
                      <div className="overflow-hidden rounded-md border border-border bg-background p-2">
                        <HibtCaptchaFrame
                          key={captchaChannel}
                          captchaId={status?.captchaId || ''}
                          channel={captchaChannel}
                          onReady={handleCaptchaReady}
                          onSuccess={handleCaptchaSuccess}
                          onError={handleCaptchaError}
                        />
                        {!captchaReady && <p className="pb-2 text-center text-xs text-muted-foreground">交易验证加载中</p>}
                      </div>
                    )}
                  </div>

                  <label className="flex cursor-pointer items-start gap-3 text-sm">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.target.checked)}
                      className="mt-0.5 h-5 w-5 shrink-0 accent-accent"
                    />
                    <span>我确认以上服务端订单参数，并接受该笔 5 USDT 订单的全部损失风险。</span>
                  </label>

                  {notice && (
                    <div
                      className={`rounded-md border p-3 text-sm ${
                        notice.tone === 'success'
                          ? 'border-bull/40 bg-bull-muted text-bull'
                          : notice.tone === 'warning'
                            ? 'border-warning/40 bg-warning/10 text-warning'
                            : 'border-bear/40 bg-bear-muted text-bear'
                      }`}
                      role="status"
                    >
                      {notice.message}
                    </div>
                  )}

                  <Button
                    variant={preview.order.direction === 1 ? 'bull' : 'bear'}
                    type="button"
                    className="h-12 w-full"
                    onClick={() => void submitOrder()}
                    disabled={!confirmed || !captchaValidate || loading}
                  >
                    <LockKeyhole className="h-4 w-4" />
                    确认下单 5.00 USDT
                  </Button>
                  <p className="text-center text-xs text-muted-foreground">提交后绝不自动重试；结果未知时会持久熔断。</p>
                </div>
              )}

              {phase === 'submitting' && (
                <div className="py-12 text-center" role="status">
                  <Loader2 className="mx-auto h-12 w-12 animate-spin text-warning" />
                  <h3 className="mt-4 text-lg font-semibold">订单提交中</h3>
                  <p className="mt-2 text-sm text-muted-foreground">请保持此窗口打开，正在等待可验证回执</p>
                </div>
              )}

              {phase === 'result' && result && (
                <div className="py-6 text-center">
                  <CheckCircle2 className="mx-auto h-12 w-12 text-bull" />
                  <h3 className="mt-4 text-lg font-semibold">订单已核对入账</h3>
                  <p className="mt-2 text-sm text-muted-foreground">{marketLabel(result.order.symbol)} · {result.order.direction === 1 ? '看涨' : '看跌'} · {result.order.timeUnit} 分钟</p>
                  <p className="mt-1 font-mono text-sm">订单号：{result.orderId}</p>
                  <Button type="button" className="mt-6 h-11 w-full" onClick={close}>完成</Button>
                </div>
              )}

              {phase === 'unknown' && (
                <div className="py-6 text-center">
                  <XCircle className="mx-auto h-12 w-12 text-warning" />
                  <h3 className="mt-4 text-lg font-semibold">订单结果未知</h3>
                  <p className="mt-2 text-sm text-warning">系统已持久熔断，禁止再次下单</p>
                  {notice && <div className="mt-4 rounded-md border border-warning/40 bg-warning/10 p-3 text-left text-sm text-warning">{notice.message}</div>}
                  <Button
                    type="button"
                    className="mt-5 h-11 w-full"
                    onClick={() => void reconcileUnknownOrder()}
                    disabled={reconciling}
                  >
                    {reconciling ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    查单并核对回执
                  </Button>
                  <Button type="button" variant="secondary" className="mt-3 h-11 w-full" onClick={close} disabled={reconciling}>关闭</Button>
                </div>
              )}

              {phase === 'configure' && notice && (
                <div className="mt-4 rounded-md border border-bear/40 bg-bear-muted p-3 text-sm text-bear" role="status">{notice.message}</div>
              )}
            </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
}
