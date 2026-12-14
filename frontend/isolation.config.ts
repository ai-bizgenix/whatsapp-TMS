import { Socket } from 'node:net';
/** Server-only harness configuration; never exposes credentials through NEXT_PUBLIC variables. */
export function isolatedApiUpstream(): string | undefined {
  if (process.env.TMS_ISOLATED_TEST !== '1') return undefined;
  if (!(Socket.prototype.connect as typeof Socket.prototype.connect & { [key: symbol]: unknown })[Symbol.for('tms.networkGuard')]) {
    throw new Error('The isolated frontend requires the network preload.');
  }
  if (process.env.TMS_API_UPSTREAM !== 'http://127.0.0.1:5010/api' ||
      process.env.NEXT_PUBLIC_API_URL !== '/api' || process.env.NEXT_PUBLIC_API_BASE !== '/api') {
    throw new Error('The isolated frontend requires the loopback API and same-origin browser routing.');
  }
  return process.env.TMS_API_UPSTREAM;
}
