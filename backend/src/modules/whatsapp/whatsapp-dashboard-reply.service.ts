import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { MetaWhatsappClient, type SendResult } from './meta-whatsapp.client';
import { customerServiceWindowMs } from './notification-window-tracker';
import type { DashboardInteractive } from './dashboard-interactive';
import type {
  WhatsAppInboundText,
  WhatsAppRoutingResult,
} from './whatsapp-command-router.service';
import { WhatsAppDashboardMessageService } from './whatsapp-dashboard-message.service';
import {
  redactWhatsAppLogText,
  whatsappLogMessageId,
} from './whatsapp-log-fields';

export type DashboardReplyResult = {
  state: 'SKIPPED' | 'SUBMITTED' | 'FAILED' | 'UNCERTAIN';
  submittedParts: number;
  totalParts: number;
  code?: string;
};

@Injectable()
export class WhatsAppDashboardReplyService {
  // Durable navigation deduplication is performed by the session/event store.
  // Keep the original Phase 4 deliver() contract unchanged for stateless fallback.
  async submitNavigation(
    event: WhatsAppInboundText,
    part: string | DashboardInteractive,
  ): Promise<SendResult> {
    if (
      !/^\+[1-9]\d{1,14}$/.test(event.number) ||
      !Number.isFinite(event.timestamp) ||
      Date.now() - event.timestamp >= customerServiceWindowMs ||
      event.timestamp > Date.now() + 60_000
    )
      return { state: 'FAILED', code: 'SERVICE_WINDOW_EXPIRED' };
    if (typeof part === 'string' && (!part || part.length > 4096))
      return { state: 'FAILED', code: 'INVALID_DASHBOARD_TEXT_SIZE' };
    let result: SendResult;
    try {
      result =
        typeof part === 'string'
          ? await this.meta.sendText(event.number, part)
          : await this.meta.sendInteractive(event.number, part);
    } catch {
      result = { state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' };
    }
    if (result.state === 'SUBMITTED')
      this.logger.log({
        event: 'WhatsApp dashboard outbound submitted',
        id: whatsappLogMessageId(result.messageId),
      });
    else this.failure(result, 0, 1);
    return result;
  }

  private readonly logger = new Logger(WhatsAppDashboardReplyService.name);
  // Delivery-only duplicate suppression, not dashboard navigation/session state.
  // Process-local: it cannot guarantee deduplication across restarts or instances.
  private readonly attempts = new Map<
    string,
    { timestamp: number; result: Promise<DashboardReplyResult> }
  >();

  constructor(
    private readonly formatter: WhatsAppDashboardMessageService,
    private readonly meta: MetaWhatsappClient,
  ) {}

  async deliver(
    event: WhatsAppInboundText,
    routed: WhatsAppRoutingResult,
  ): Promise<DashboardReplyResult> {
    if (routed.kind === 'unhandled')
      return { state: 'SKIPPED', submittedParts: 0, totalParts: 0 };
    return this.deliverMessages(
      event,
      () => this.formatter.routing(routed),
      'sender' in routed ? routed.sender.number : event.number,
    );
  }

  async deliverText(event: WhatsAppInboundText, message: string) {
    return this.deliverMessages(event, () => [message], event.number);
  }

  private async deliverMessages(
    event: WhatsAppInboundText,
    messages: () => string[],
    senderNumber: string,
  ): Promise<DashboardReplyResult> {
    if (
      !/^\+[1-9]\d{1,14}$/.test(event.number) ||
      senderNumber !== event.number
    )
      return {
        state: 'FAILED',
        code: 'INVALID_DASHBOARD_RECIPIENT',
        submittedParts: 0,
        totalParts: 0,
      };
    const now = Date.now();
    if (
      !Number.isFinite(event.timestamp) ||
      event.timestamp > now + 60_000 ||
      now - event.timestamp >= customerServiceWindowMs
    )
      return {
        state: 'FAILED',
        code: 'SERVICE_WINDOW_EXPIRED',
        submittedParts: 0,
        totalParts: 0,
      };
    const key = createHash('sha256')
      .update(JSON.stringify([event.channel, event.messageId, event.number]))
      .digest('hex');
    for (const [id, entry] of this.attempts)
      if (now - entry.timestamp >= customerServiceWindowMs)
        this.attempts.delete(id);
    const previous = this.attempts.get(key);
    if (previous) return previous.result;
    if (this.attempts.size >= 5000)
      return {
        state: 'FAILED',
        code: 'DASHBOARD_DELIVERY_BUSY',
        submittedParts: 0,
        totalParts: 0,
      };
    const result = this.send(event, messages());
    this.attempts.set(key, { timestamp: now, result });
    return result;
  }

  private async send(
    event: WhatsAppInboundText,
    messages: string[],
  ): Promise<DashboardReplyResult> {
    let submittedParts = 0;
    for (const message of messages) {
      // Check again before every part, as queries/earlier API calls may consume the window.
      if (Date.now() - event.timestamp >= customerServiceWindowMs)
        return this.failure(
          { state: 'FAILED', code: 'SERVICE_WINDOW_EXPIRED' },
          submittedParts,
          messages.length,
        );
      if (!message || message.length > 4096)
        return this.failure(
          { state: 'FAILED', code: 'INVALID_DASHBOARD_TEXT_SIZE' },
          submittedParts,
          messages.length,
        );
      let result: SendResult;
      try {
        result = await this.meta.sendText(event.number, message);
      } catch {
        result = { state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' };
      }
      if (result.state !== 'SUBMITTED')
        return this.failure(result, submittedParts, messages.length);
      submittedParts++;
      this.logger.log({
        event: 'WhatsApp dashboard outbound submitted',
        id: whatsappLogMessageId(result.messageId),
        part: submittedParts,
        totalParts: messages.length,
      });
    }
    return { state: 'SUBMITTED', submittedParts, totalParts: messages.length };
  }

  private failure(
    result: Exclude<SendResult, { state: 'SUBMITTED' }>,
    submittedParts: number,
    totalParts: number,
  ): DashboardReplyResult {
    const code = /^[A-Z0-9_]{1,64}$/.test(result.code)
      ? result.code
      : 'DASHBOARD_DELIVERY_FAILED';
    // Do not log provider free text: it may echo a fragment of a task/name/description.
    this.logger.warn({
      event: 'WhatsApp dashboard outbound failed',
      state: result.state,
      code,
      submittedParts,
      totalParts,
      metaCode: Number.isSafeInteger(result.metaError?.code)
        ? result.metaError.code
        : undefined,
      errorSubcode: Number.isSafeInteger(result.metaError?.error_subcode)
        ? result.metaError.error_subcode
        : undefined,
      fbtraceId: redactWhatsAppLogText(result.metaError?.fbtrace_id),
    });
    return { state: result.state, code, submittedParts, totalParts };
  }
}
