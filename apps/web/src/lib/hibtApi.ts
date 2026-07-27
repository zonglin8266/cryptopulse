export type HibtSymbol = 'btc_usdt' | 'eth_usdt';
export type HibtDirection = 1 | -1;

export interface HibtPeriod {
  period: number;
  minAmount: number;
  maxAmount: number;
  callPayout: number;
  putPayout: number;
}

export interface HibtMarket {
  symbol: HibtSymbol;
  name: string;
  indexPrice: string;
  enableCall: boolean;
  enablePut: boolean;
  tradeType: number;
  periods: HibtPeriod[];
}

export interface HibtStatus {
  amount: number;
  captchaId: string;
  liveEnabled: boolean;
  networkIsolated: boolean;
  credentialsReady: boolean;
  /** @deprecated 本地操作口令已不再参与下单流程。 */
  operatorPinReady: boolean;
  previewKeyReady: boolean;
  stateReady: boolean;
  tlsSecure: boolean;
  sessionReady: boolean;
  breakerActive: boolean;
  dailyUsed: boolean;
  liveReady: boolean;
  missing: string[];
}

export interface HibtOrderInput {
  symbol: HibtSymbol;
  direction: HibtDirection;
  timeUnit: number;
}

export interface HibtStatusResponse {
  success: true;
  status: HibtStatus;
  markets: HibtMarket[];
}

export interface HibtPreviewResponse {
  success: true;
  token: string;
  order: HibtOrderInput & {
    amount: number;
    payout: number;
    indexPrice: string;
    expiresAt: number;
  };
}

export interface HibtPlaceResponse {
  success: true;
  state: 'SUBMITTED';
  orderId: string;
  order: HibtOrderInput & { amount: number };
}

export type HibtReconcileResponse = HibtPlaceResponse | {
  success: true;
  state: 'UNKNOWN';
  message: string;
};

export class HibtApiError extends Error {
  constructor(
    message: string,
    public readonly code = 'HIBT_REQUEST_FAILED',
    public readonly unknown = false,
  ) {
    super(message);
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => null) as {
    success?: boolean;
    error?: string;
    code?: string;
    unknown?: boolean;
  } | null;
  if (!response.ok || !payload || payload.success !== true) {
    throw new HibtApiError(
      payload?.error || (response.ok ? 'HIBT 返回无法验证的响应' : 'HIBT 请求失败'),
      payload?.code || 'HIBT_BAD_RESPONSE',
      payload?.unknown ?? true,
    );
  }
  return payload as T;
}

export async function fetchHibtStatus(): Promise<HibtStatusResponse> {
  const response = await fetch('/api/hibt/status', { cache: 'no-store' });
  return parseResponse<HibtStatusResponse>(response);
}

export async function previewHibtOrder(
  order: HibtOrderInput,
): Promise<HibtPreviewResponse> {
  const response = await fetch('/api/hibt/preview', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(order),
  });
  return parseResponse<HibtPreviewResponse>(response);
}

export async function placeHibtOrder(
  previewToken: string,
  validate: Record<string, unknown>,
): Promise<HibtPlaceResponse> {
  const response = await fetch('/api/hibt/place', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ previewToken, validate }),
  });
  return parseResponse<HibtPlaceResponse>(response);
}

export async function reconcileHibtOrder(): Promise<HibtReconcileResponse> {
  const response = await fetch('/api/hibt/reconcile', {
    method: 'POST',
  });
  return parseResponse<HibtReconcileResponse>(response);
}
