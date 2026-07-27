import assert from 'node:assert/strict';
import test from 'node:test';

import { loadHibtEndpointConfig } from './hibtConfig';

test('loads and normalizes configured HIBT endpoints', () => {
  const config = loadHibtEndpointConfig({
    HIBT_API_BASE: 'https://api-ws.taichuwuji.com/',
    HIBT_WEB_ORIGIN: 'https://hibt27.com/',
    HIBT_WEB_REFERER: 'https://hibt27.com/',
  });

  assert.deepEqual(config, {
    apiBase: 'https://api-ws.taichuwuji.com',
    apiOrigin: 'https://api-ws.taichuwuji.com',
    webOrigin: 'https://hibt27.com',
    webReferer: 'https://hibt27.com/',
  });
});

test('keeps legacy endpoints as safe defaults', () => {
  assert.deepEqual(loadHibtEndpointConfig({}), {
    apiBase: 'https://api.hibt0.com',
    apiOrigin: 'https://api.hibt0.com',
    webOrigin: 'https://hibt.com',
    webReferer: 'https://hibt.com/',
  });
});

test('rejects unsafe endpoint configuration', () => {
  assert.throws(
    () => loadHibtEndpointConfig({ HIBT_API_BASE: 'http://api-ws.taichuwuji.com' }),
    /HTTPS origin/,
  );
  assert.throws(
    () => loadHibtEndpointConfig({ HIBT_API_BASE: 'https://api-ws.taichuwuji.com/private' }),
    /HTTPS origin/,
  );
  assert.throws(
    () => loadHibtEndpointConfig({
      HIBT_WEB_ORIGIN: 'https://hibt27.com',
      HIBT_WEB_REFERER: 'https://example.com/',
    }),
    /same origin/,
  );
});
