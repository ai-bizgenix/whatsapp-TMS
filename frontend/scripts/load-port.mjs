import { readEnvPort } from './read-env-port.cjs';

// Next.js chooses its listen port before loading its usual environment files.
// Read only PORT here so Next.js still loads other settings in its usual order.
process.env.PORT ??= readEnvPort(new URL('../.env', import.meta.url)) ?? '3010';

if (!/^\d+$/.test(process.env.PORT) || Number(process.env.PORT) < 1 || Number(process.env.PORT) > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}
