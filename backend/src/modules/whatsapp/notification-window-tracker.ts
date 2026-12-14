import { Logger } from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';

export const customerServiceWindowMs = 86_400_000;
const maxWindows = 5000;

export class WhatsAppNotificationWindowTracker {
  private readonly logger = new Logger(WhatsAppNotificationWindowTracker.name);
  private readonly windows = new Map<string, number>();
  private loadedSecret?: string;

  constructor(
    private readonly cacheFile: string | null = resolve(
      '.local',
      'whatsapp-notification-test-windows.json',
    ),
  ) {}

  remember(channel: string, phone: string, timestamp: number) {
    const secret = this.load();
    if (!secret) return false;
    const key = this.windowKey(secret, channel, phone);
    if ((this.windows.get(key) ?? 0) >= timestamp) return false;
    this.windows.delete(key);
    this.windows.set(key, timestamp);
    if (this.windows.size > maxWindows) {
      this.windows.delete(this.windows.keys().next().value);
    }
    this.save(secret);
    return true;
  }

  timestamp(channel: string, phone: string) {
    const secret = this.load();
    return secret
      ? this.windows.get(this.windowKey(secret, channel, phone))
      : undefined;
  }

  private windowKey(secret: string, channel: string, phone: string) {
    return this.sign(secret, 'recipient:' + JSON.stringify([channel, phone]));
  }

  private sign(secret: string, value: string) {
    return createHmac('sha256', secret)
      .update('tms-whatsapp-notification-test:' + value)
      .digest('hex');
  }

  private load() {
    const secret = process.env.WHATSAPP_APP_SECRET;
    if (secret === this.loadedSecret) return secret;
    this.loadedSecret = secret;
    this.windows.clear();
    if (!secret || !this.cacheFile) return secret;

    try {
      const { data, signature } = JSON.parse(
        readFileSync(this.cacheFile, 'utf8'),
      );
      if (
        typeof data !== 'string' ||
        typeof signature !== 'string' ||
        !/^[a-f0-9]{64}$/.test(signature) ||
        !timingSafeEqual(
          Buffer.from(signature, 'hex'),
          Buffer.from(this.sign(secret, 'snapshot:' + data), 'hex'),
        )
      ) {
        this.logger.warn(
          'Ignored invalid WhatsApp notification test window cache',
        );
        return secret;
      }
      const now = Date.now();
      const entries: [string, number][] = JSON.parse(data);
      for (const [key, timestamp] of entries.slice(-maxWindows)) {
        if (now - timestamp < customerServiceWindowMs)
          this.windows.set(key, timestamp);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT')
        this.logger.warn(
          'Could not read WhatsApp notification test window cache',
        );
    }
    return secret;
  }

  private save(secret: string) {
    if (!this.cacheFile) return;
    const temporaryFile = this.cacheFile + '.' + randomUUID() + '.tmp';
    try {
      const data = JSON.stringify([...this.windows]);
      const signature = this.sign(secret, 'snapshot:' + data);
      mkdirSync(dirname(this.cacheFile), { recursive: true });
      writeFileSync(temporaryFile, JSON.stringify({ data, signature }), {
        mode: 0o600,
      });
      renameSync(temporaryFile, this.cacheFile);
    } catch {
      this.logger.warn(
        'Could not save WhatsApp notification test window cache',
      );
      try {
        rmSync(temporaryFile, { force: true });
      } catch {
        this.logger.warn(
          'Could not clean up temporary WhatsApp test window cache',
        );
      }
    }
  }
}
