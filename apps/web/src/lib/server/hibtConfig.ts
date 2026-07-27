const DEFAULT_API_BASE = 'https://api.hibt0.com';
const DEFAULT_WEB_ORIGIN = 'https://hibt.com';

interface HibtEndpointEnv {
  readonly [key: string]: string | undefined;
  readonly HIBT_API_BASE?: string;
  readonly HIBT_WEB_ORIGIN?: string;
  readonly HIBT_WEB_REFERER?: string;
}

export interface HibtEndpointConfig {
  apiBase: string;
  apiOrigin: string;
  webOrigin: string;
  webReferer: string;
}

function parseHttpsOrigin(value: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be an HTTPS origin`);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`${label} must be an HTTPS origin`);
  }
  return parsed;
}

export function loadHibtEndpointConfig(
  env: HibtEndpointEnv = process.env,
): HibtEndpointConfig {
  const api = parseHttpsOrigin(env.HIBT_API_BASE || DEFAULT_API_BASE, 'HIBT_API_BASE');
  const web = parseHttpsOrigin(env.HIBT_WEB_ORIGIN || DEFAULT_WEB_ORIGIN, 'HIBT_WEB_ORIGIN');

  let referer: URL;
  try {
    referer = new URL(env.HIBT_WEB_REFERER || `${web.origin}/`);
  } catch {
    throw new Error('HIBT_WEB_REFERER must be a valid HTTPS URL');
  }
  if (
    referer.protocol !== 'https:' ||
    referer.username ||
    referer.password ||
    referer.port ||
    referer.search ||
    referer.hash ||
    referer.origin !== web.origin
  ) {
    throw new Error('HIBT_WEB_REFERER must use the same origin as HIBT_WEB_ORIGIN');
  }

  return {
    apiBase: api.origin,
    apiOrigin: api.origin,
    webOrigin: web.origin,
    webReferer: referer.href,
  };
}
