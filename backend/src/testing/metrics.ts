import { AsyncLocalStorage } from 'async_hooks';
import { createHash, randomUUID } from 'crypto';
import { appendFileSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import type { DataSource } from 'typeorm';
import { assertIsolatedTest, isIsolatedTest } from './isolation';

const requests = new AsyncLocalStorage<{ id: string }>();
export const sqlMeasurements: Array<{
  request: string;
  shape: string;
  verb: string;
  ms: number;
  failed: boolean;
}> = [];
export const httpMeasurements: Array<{
  id: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  bytes: number;
  sqlCount: number;
  sqlMs: number;
}> = [];
const connections: Array<{ request: string; ms: number }> = [];
let poolSnapshot = () => ({ total: 0, idle: 0, waiting: 0 });
const output = resolve(__dirname, '../../../.local/baseline');
function save(name: string, event: unknown) {
  mkdirSync(output, { recursive: true });
  appendFileSync(resolve(output, name), JSON.stringify(event) + '\n');
}

export function installSqlMeasurements(source: DataSource): void {
  if (!isIsolatedTest()) return;
  assertIsolatedTest();
  poolSnapshot = () => {
    const pool = (source.driver as any).master;
    return {
      total: pool?.totalCount ?? 0,
      idle: pool?.idleCount ?? 0,
      waiting: pool?.waitingCount ?? 0,
    };
  };
  const create = source.createQueryRunner.bind(source);
  source.createQueryRunner = (...args) => {
    const runner = create(...args);
    const connect = runner.connect.bind(runner);
    runner.connect = async () => {
      const start = performance.now();
      try {
        return await connect();
      } finally {
        connections.push({
          request: requests.getStore()?.id || 'setup',
          ms: performance.now() - start,
        });
      }
    };
    const query = runner.query.bind(runner);
    runner.query = async (...queryArgs: any[]) => {
      const start = performance.now();
      let failed = false;
      try {
        return await query(...(queryArgs as [string, any[], boolean]));
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        const text = String(queryArgs[0]);
        const event = {
          request: requests.getStore()?.id || 'setup',
          shape: createHash('sha256').update(text).digest('hex').slice(0, 16),
          verb: text.trim().split(/\s+/)[0].toUpperCase(),
          ms: performance.now() - start,
          failed,
        };
        sqlMeasurements.push(event);
        // No SQL text, parameters, identities, tokens or connection strings are persisted.
      }
    };
    return runner;
  };
}

export function baselineHttpMiddleware(
  req: any,
  res: any,
  next: () => void,
): void {
  assertIsolatedTest();
  const id = randomUUID();
  const start = performance.now();
  let bytes = 0;
  for (const name of ['write', 'end']) {
    const original = res[name].bind(res);
    res[name] = (chunk: any, ...args: any[]) => {
      if (typeof chunk === 'string')
        bytes += Buffer.byteLength(
          chunk,
          typeof args[0] === 'string' ? (args[0] as BufferEncoding) : undefined,
        );
      else if (chunk instanceof Uint8Array) bytes += chunk.byteLength;
      return original(chunk, ...args);
    };
  }
  res.setHeader('x-tms-baseline-request', id);
  res.once('finish', () => {
    const sql = sqlMeasurements.filter((item) => item.request === id);
    const event = {
      id,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: performance.now() - start,
      bytes,
      sqlCount: sql.length,
      sqlMs: sql.reduce((sum, item) => sum + item.ms, 0),
      connectionAcquireMs: connections
        .filter((item) => item.request === id)
        .reduce((sum, item) => sum + item.ms, 0),
      pool: poolSnapshot(),
    };
    httpMeasurements.push(event);
    save('http.jsonl', event);
    for (const item of sql) save('sql.jsonl', item);
  });
  requests.run({ id }, next);
}
