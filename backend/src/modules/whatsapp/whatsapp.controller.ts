import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Logger,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { isWhatsAppNotificationTestMode } from './notification-test-mode';
import {
  maskWhatsAppNumber,
  redactWhatsAppLogText,
  whatsappLogMessageId,
} from './whatsapp-log-fields';
import { WhatsAppTaskService } from './whatsapp-task.service';
import { WhatsAppCommandRouterService } from './whatsapp-command-router.service';
import { WhatsAppDashboardReplyService } from './whatsapp-dashboard-reply.service';
import { WhatsAppDashboardNavigationService } from './whatsapp-dashboard-navigation.service';
import { WhatsAppSupervisorActionsService } from './whatsapp-supervisor-actions.service';
import { WhatsAppSupervisorWindowService } from './whatsapp-supervisor-window.service';
import { WhatsAppTaskShortcutExecutionService } from './whatsapp-task-shortcut-execution.service';
import { WhatsAppReportService } from './whatsapp-report.service';

type Callback = {
  entry?: {
    changes?: {
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string };
        statuses?: unknown;
        messages?: {
          id?: unknown;
          from?: unknown;
          timestamp?: unknown;
          type?: string;
          text?: { body?: unknown };
          context?: { id?: unknown };
          interactive?: {
            type?: string;
            list_reply?: { id?: unknown };
            button_reply?: { id?: unknown };
          };
        }[];
      };
    }[];
  }[];
};

type StatusCallback = {
  id?: unknown;
  recipient_id?: unknown;
  status?: unknown;
  timestamp?: unknown;
  errors?: unknown;
};

type StatusError = {
  code?: unknown;
  title?: unknown;
  message?: unknown;
  error_data?: { details?: unknown };
};

const deliveryStatuses = new Set(['sent', 'delivered', 'read', 'failed']);
const messageUpdateTypes = new Set(['system', 'edit', 'revoke']);

const messageTypes = new Set([
  'audio',
  'button',
  'contacts',
  'document',
  'image',
  'interactive',
  'location',
  'order',
  'reaction',
  'sticker',
  'system',
  'text',
  'video',
  'unsupported',
  'unknown',
]);

@Controller('whatsapp/webhook')
export class WhatsAppController {
  private readonly logger = new Logger(WhatsAppController.name);

  constructor(
    private readonly tasks: WhatsAppTaskService,
    private readonly commands: WhatsAppCommandRouterService,
    private readonly dashboardReplies: WhatsAppDashboardReplyService,
    private readonly navigation: WhatsAppDashboardNavigationService,
    private readonly supervisorActions?: WhatsAppSupervisorActionsService,
    private readonly supervisorWindow?: WhatsAppSupervisorWindowService,
    private readonly shortcuts?: WhatsAppTaskShortcutExecutionService,
    private readonly reports?: WhatsAppReportService,
  ) {}

  @Get()
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ) {
    if (
      !process.env.WHATSAPP_VERIFY_TOKEN ||
      mode !== 'subscribe' ||
      token !== process.env.WHATSAPP_VERIFY_TOKEN ||
      typeof challenge !== 'string' ||
      !/^\d{1,64}$/.test(challenge)
    ) {
      throw new ForbiddenException();
    }
    return challenge;
  }

  @Post()
  @HttpCode(200)
  async receive(
    @Req() request: Request & { rawBody?: Buffer },
    @Headers('x-hub-signature-256') signature: string,
    @Body() body: Callback,
  ) {
    const secret = process.env.WHATSAPP_APP_SECRET;
    if (
      !secret ||
      !request.rawBody ||
      typeof signature !== 'string' ||
      !/^sha256=[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(
        Buffer.from(signature.slice(7), 'hex'),
        createHmac('sha256', secret).update(request.rawBody).digest(),
      )
    ) {
      this.logger.warn(
        'WhatsApp webhook POST rejected by signature validation',
      );
      throw new UnauthorizedException();
    }

    const channel = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
    const testMode = isWhatsAppNotificationTestMode();
    const logText =
      process.env.NODE_ENV === 'development' &&
      !process.env.VERCEL &&
      !process.env.CI;
    let handledMessages = 0;
    for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
      for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
        const value = change?.value;
        const channelMatches =
          !!channel && value?.metadata?.phone_number_id === channel;
        this.logger.log({
          event: 'WhatsApp webhook change',
          hasMessages: value?.messages !== undefined,
          hasStatuses: value?.statuses !== undefined,
          channelMatches,
          notificationTestModeEnabled: testMode,
        });
        if (channelMatches && Array.isArray(value?.statuses)) {
          for (const status of value.statuses) this.logDeliveryStatus(status);
        }
        for (const message of Array.isArray(value?.messages)
          ? value.messages
          : []) {
          const sender = maskWhatsAppNumber(message?.from);
          const messageType = messageTypes.has(message?.type)
            ? message.type
            : 'unknown';
          this.logger.log(
            JSON.stringify({
              event: 'WhatsApp webhook message',
              sender,
              messageType,
              text:
                logText &&
                messageType === 'text' &&
                typeof message.text?.body === 'string'
                  ? redactWhatsAppLogText(message.text.body)
                  : undefined,
            }),
          );
          if (!channelMatches || !message) continue;
          const replyType = message?.interactive?.type;
          const reply =
            replyType === 'list_reply'
              ? message.interactive.list_reply
              : replyType === 'button_reply'
                ? message.interactive.button_reply
                : undefined;
          const replyId = reply?.id;
          const contextId = message?.context?.id;
          const interactiveReply =
            message?.type === 'interactive' &&
            (replyType === 'button_reply' || replyType === 'list_reply') &&
            typeof replyId === 'string' &&
            typeof contextId === 'string' &&
            /^\S{1,255}$/.test(contextId);
          const dashboardInteractive =
            interactiveReply && replyId.startsWith('td_');
          const supervisorInteractive =
            interactiveReply &&
            replyType === 'list_reply' &&
            /^[!-~]{1,255}$/.test(contextId) &&
            /^st_[a-zA-Z0-9_-]{1,197}$/.test(replyId);
          const shortcutInteractive =
            !testMode &&
            !!this.shortcuts &&
            interactiveReply &&
            replyType === 'list_reply' &&
            /^[!-~]{1,255}$/.test(contextId) &&
            /^tsc_[a-zA-Z0-9_-]{1,196}$/.test(replyId);
          const supportedInteractive =
            dashboardInteractive ||
            supervisorInteractive ||
            shortcutInteractive;
          const textMessage =
            message.type === 'text' && typeof message.text?.body === 'string';
          if (
            typeof message.id !== 'string' ||
            !/^\S{1,255}$/.test(message.id) ||
            ((supervisorInteractive || shortcutInteractive) &&
              !/^[!-~]{1,255}$/.test(message.id)) ||
            typeof message.from !== 'string' ||
            !/^[1-9]\d{1,14}$/.test(message.from) ||
            typeof message.timestamp !== 'string' ||
            !/^\d{1,12}$/.test(message.timestamp)
          ) {
            continue;
          }
          const timestamp = Number(message.timestamp) * 1000;
          const age = Date.now() - timestamp;
          if (age >= 86_400_000 || age < -60_000) {
            if (testMode)
              this.logger.log({
                event: 'WhatsApp test webhook message ignored',
                sender,
                reason: age < 0 ? 'TIMESTAMP_IN_FUTURE' : 'TIMESTAMP_EXPIRED',
              });
            continue;
          }
          // The signed inbound metadata establishes the window independently of command parsing.
          const recordsWindow =
            !testMode &&
            change.field === 'messages' &&
            typeof message.type === 'string' &&
            message.type.length > 0 &&
            !messageUpdateTypes.has(message.type) &&
            /^wamid\.[!-~]{1,249}$/.test(message.id) &&
            age >= 0;
          if (!supportedInteractive && !textMessage && !recordsWindow) continue;
          try {
            const event = {
              channel,
              messageId: message.id,
              number: '+' + message.from,
              timestamp,
            };
            if (shortcutInteractive) {
              await this.shortcuts.select({ ...event, replyId, contextId });
            } else if (supervisorInteractive) {
              await this.supervisorActions?.receive({
                ...event,
                replyId,
                contextId,
                replyType,
              });
            } else if (dashboardInteractive) {
              await this.navigation.interactive({
                ...event,
                replyId,
                contextId,
                replyType,
              });
            } else if (textMessage) {
              const textEvent = {
                ...event,
                body: message.text.body as string,
              };
              const routed =
                (this.shortcuts || this.reports) && !testMode
                  ? await this.commands.routeWebhook(textEvent)
                  : await this.commands.route(textEvent);
              if (routed.kind === 'shortcut')
                await this.shortcuts?.receive(textEvent);
              else if (routed.kind === 'report')
                await this.reports?.receive(textEvent, routed.code);
              else if (routed.kind === 'unhandled')
                await this.tasks.receive(textEvent);
              else if (!(await this.navigation.text(textEvent, routed)))
                await this.dashboardReplies.deliver(textEvent, routed);
            }
            if (recordsWindow) await this.supervisorWindow?.record(event);
            handledMessages++;
          } catch (error) {
            this.logger.warn({
              event: 'WhatsApp webhook handler failed',
              sender,
            });
            throw error;
          }
        }
      }
    }
    this.logger.log({
      event: 'WhatsApp webhook POST acknowledged',
      handledMessages,
    });
    return { received: true };
  }

  private logDeliveryStatus(value: StatusCallback | null) {
    const id = whatsappLogMessageId(value?.id);
    const status = value?.status;
    if (!id || typeof status !== 'string' || !deliveryStatuses.has(status))
      return;
    const timestamp = value.timestamp;
    this.logger.log({
      event: 'WhatsApp delivery status',
      id,
      recipient_id: maskWhatsAppNumber(value.recipient_id),
      status,
      timestamp:
        typeof timestamp === 'string' && /^\d{1,12}$/.test(timestamp)
          ? new Date(Number(timestamp) * 1000).toISOString()
          : undefined,
      errors: Array.isArray(value.errors)
        ? value.errors.map((error: StatusError | null) => {
            const details = redactWhatsAppLogText(error?.error_data?.details);
            return {
              code:
                typeof error?.code === 'number' &&
                Number.isInteger(error.code) &&
                error.code >= 0 &&
                error.code <= 999_999
                  ? error.code
                  : undefined,
              title: redactWhatsAppLogText(error?.title),
              message: redactWhatsAppLogText(error?.message),
              error_data: details === undefined ? undefined : { details },
            };
          })
        : [],
    });
  }
}
