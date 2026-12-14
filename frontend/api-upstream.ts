import { resolve } from 'node:path';
import { readEnvPort } from './scripts/read-env-port.cjs';

export function configuredApiUpstream(env: Record<string, string | undefined>): string {
  const override = env.TMS_API_UPSTREAM?.trim();
  if (!override) {
    const configuredPort = readEnvPort(resolve(__dirname, '../backend/.env')) ?? '5010';
    const port = Number(configuredPort);
    if (!/^\d+$/.test(configuredPort) || port < 1 || port > 65535) {
      throw new Error('PORT in backend/.env must be an integer between 1 and 65535.');
    }
    return `http://127.0.0.1:${port}/api`;
  }

  let url: URL;
  try { url = new URL(override); }
  catch { throw new Error('TMS_API_UPSTREAM must be an HTTP API URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      url.pathname.replace(/\/$/, '') !== '/api') {
    throw new Error('TMS_API_UPSTREAM must be an HTTP API URL ending in /api, without credentials or query parameters.');
  }
  return url.toString().replace(/\/$/, '');
}
