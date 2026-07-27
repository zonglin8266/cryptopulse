import test from 'node:test';
import assert from 'node:assert/strict';
import {
  previewHibtOrder,
  reconcileHibtOrder,
  type HibtOrderInput,
} from './hibtApi';

function okResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

test('preview request does not send a local operator pin header', async () => {
  const originalFetch = globalThis.fetch;
  let headers: HeadersInit | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    headers = init?.headers;
    return okResponse({
      success: true,
      token: 'preview-token',
      order: {
        symbol: 'btc_usdt',
        direction: 1,
        timeUnit: 3,
        amount: 5,
        payout: 80.8,
        indexPrice: '64796.63',
        expiresAt: Date.now() + 45_000,
      },
    });
  }) as typeof fetch;

  try {
    const order: HibtOrderInput = { symbol: 'btc_usdt', direction: 1, timeUnit: 3 };
    await previewHibtOrder(order);
    assert.deepEqual(headers, { 'Content-Type': 'application/json' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('reconcile request does not send a local operator pin header', async () => {
  const originalFetch = globalThis.fetch;
  let headers: HeadersInit | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    headers = init?.headers;
    return okResponse({
      success: true,
      state: 'UNKNOWN',
      message: '暂未查到唯一订单，熔断保持不变',
    });
  }) as typeof fetch;

  try {
    await reconcileHibtOrder();
    assert.equal(headers, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
