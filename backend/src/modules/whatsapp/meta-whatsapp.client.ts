import { Injectable } from '@nestjs/common';
import { isIsolatedTest } from '../../testing/isolation';
import { redactWhatsAppLogText } from './whatsapp-log-fields';
import {
  validDashboardInteractive,
  type DashboardInteractive,
} from './dashboard-interactive';
import {
  employeeAssignmentText,
  type EmployeeAssignmentTemplate,
  type EmployeeAssignmentValues,
} from './employee-assignment-template';

export type MetaErrorDetails = {
  code?: number;
  message?: string;
  error_subcode?: number;
  error_data?: { details?: string };
  fbtrace_id?: string;
};

export type AssignmentTemplateDiagnostics = {
  headerRenderedLength: number;
  bodyParameterLengths: number[];
  renderedBodyLength: number;
};

type MetaFailure = {
  state: 'FAILED' | 'UNCERTAIN';
  code: string;
  metaError?: MetaErrorDetails;
};

type MetaErrorPayload = {
  code?: unknown;
  message?: unknown;
  error_subcode?: unknown;
  error_data?: { details?: unknown };
  fbtrace_id?: unknown;
};

export type SendResult =
  | { state: 'SUBMITTED'; messageId: string }
  | (MetaFailure & {
      assignmentTemplateDiagnostics?: AssignmentTemplateDiagnostics;
    });

export type UploadPdfResult =
  | { state: 'UPLOADED'; mediaId: string }
  | MetaFailure;

const pdfMimeType = 'application/pdf';
const maxDocumentBytes = 100_000_000;
const pdfFilename = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,250}\.pdf$/i;
const graphMediaId = /^\d{1,128}$/;

const assignmentHeaderFixedText = 'New Task Assignment | Task ID: ';
// Fixed English body text from the currently approved assignment template.
const assignmentBodyFixedText = `Hello ,

You have been assigned a new task in TMS.

Task ID: 
Assigned By: 

Company: 
Subcategory: 
Department: 
Task: 
Due Date: 
Description: 

Please check your TMS for task details.`;

function characterLength(value: string) {
  return Array.from(value).length;
}

function graphConfiguration(): { url: string; token: string } | MetaFailure {
  if (isIsolatedTest() || process.env.TMS_DISABLE_WHATSAPP === 'true') {
    return { state: 'FAILED', code: 'DELIVERY_DISABLED' };
  }
  const channel = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const token = process.env.WHATSAPP_GRAPH_API_TOKEN?.trim();
  const version = process.env.WHATSAPP_GRAPH_API_VERSION?.trim();
  if (
    !/^\d{1,128}$/.test(channel ?? '') ||
    !token ||
    !/^v\d+\.\d+$/.test(version ?? '')
  ) {
    return { state: 'FAILED', code: 'GRAPH_NOT_CONFIGURED' };
  }
  return { url: `https://graph.facebook.com/${version}/${channel}`, token };
}

function providerFailure(
  status: number,
  error: MetaErrorPayload | undefined,
  sensitiveValues: readonly string[],
): MetaFailure {
  const code = error?.code;
  const metaError: MetaErrorDetails | undefined = error
    ? {
        code:
          typeof code === 'number' && Number.isSafeInteger(code)
            ? code
            : undefined,
        message: redactWhatsAppLogText(error.message, sensitiveValues),
        error_subcode:
          typeof error.error_subcode === 'number' &&
          Number.isSafeInteger(error.error_subcode)
            ? error.error_subcode
            : undefined,
        error_data:
          typeof error.error_data?.details === 'string'
            ? {
                details: redactWhatsAppLogText(
                  error.error_data.details,
                  sensitiveValues,
                ),
              }
            : undefined,
        fbtrace_id:
          typeof error.fbtrace_id === 'string' &&
          /^[A-Za-z0-9:_-]{1,128}$/.test(error.fbtrace_id)
            ? error.fbtrace_id
            : undefined,
      }
    : undefined;
  return {
    state: status >= 500 ? 'UNCERTAIN' : 'FAILED',
    code: Number.isSafeInteger(code)
      ? 'META_' + String(code)
      : 'HTTP_' + status,
    ...(metaError ? { metaError } : {}),
  };
}

@Injectable()
export class MetaWhatsappClient {
  sendInteractive(
    number: string,
    interactive: DashboardInteractive,
  ): Promise<SendResult> {
    if (!validDashboardInteractive(interactive))
      return Promise.resolve({
        state: 'FAILED',
        code: 'INVALID_INTERACTIVE_PAYLOAD',
      });
    const labels =
      interactive.type === 'list'
        ? [
            interactive.action.button,
            ...interactive.action.sections.flatMap((section) => [
              section.title,
              ...section.rows.flatMap((row) => [
                row.id,
                row.title,
                row.description ?? '',
              ]),
            ]),
          ]
        : interactive.action.buttons.flatMap((button) => [
            button.reply.id,
            button.reply.title,
          ]);
    return this.send(number, { type: 'interactive', interactive }, [
      number,
      interactive.body.text,
      ...labels,
    ]);
  }

  sendText(number: string, message: string): Promise<SendResult> {
    return this.send(number, { type: 'text', text: { body: message } }, [
      number,
      message,
    ]);
  }

  async uploadPdf(pdf: Buffer, filename: string): Promise<UploadPdfResult> {
    const config = graphConfiguration();
    if ('state' in config) return config;
    if (
      !pdfFilename.test(filename) ||
      pdf.subarray(0, 5).toString() !== '%PDF-'
    ) {
      return { state: 'FAILED', code: 'INVALID_PDF_MEDIA' };
    }
    if (pdf.length > maxDocumentBytes) {
      return { state: 'FAILED', code: 'PDF_MEDIA_TOO_LARGE' };
    }

    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    const bytes =
      pdf.buffer instanceof ArrayBuffer
        ? new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength)
        : Uint8Array.from(pdf);
    form.set('file', new Blob([bytes], { type: pdfMimeType }), filename);
    try {
      const response = await fetch(config.url + '/media', {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + config.token },
        body: form,
        signal: AbortSignal.timeout(15000),
      });
      const payload = (await response.json().catch(() => null)) as {
        id?: unknown;
        error?: MetaErrorPayload;
      } | null;
      if (!response.ok || payload?.error) {
        return providerFailure(response.status, payload?.error, [filename]);
      }
      if (typeof payload?.id === 'string' && graphMediaId.test(payload.id)) {
        return { state: 'UPLOADED', mediaId: payload.id };
      }
      return { state: 'UNCERTAIN', code: 'MISSING_PROVIDER_MEDIA_ID' };
    } catch {
      return { state: 'UNCERTAIN', code: 'META_MEDIA_TRANSPORT_ERROR' };
    }
  }

  sendDocument(
    number: string,
    mediaId: string,
    filename: string,
    caption: string,
  ): Promise<SendResult> {
    if (
      !/^\+[1-9]\d{4,14}$/.test(number) ||
      !graphMediaId.test(mediaId) ||
      !pdfFilename.test(filename) ||
      !caption.trim() ||
      characterLength(caption) > 1024
    ) {
      return Promise.resolve({
        state: 'FAILED',
        code: 'INVALID_DOCUMENT_PAYLOAD',
      });
    }
    return this.send(
      number,
      {
        recipient_type: 'individual',
        type: 'document',
        document: { id: mediaId, filename, caption },
      },
      [number, mediaId, filename, caption],
    );
  }

  sendEmployeeAssignment(
    number: string,
    contract: EmployeeAssignmentTemplate,
    values: EmployeeAssignmentValues,
  ): Promise<SendResult> {
    if (
      contract.phoneNumberId !== process.env.WHATSAPP_PHONE_NUMBER_ID?.trim()
    ) {
      return Promise.resolve({
        state: 'FAILED',
        code: 'EMPLOYEE_TEMPLATE_CHANNEL_CHANGED',
      });
    }
    const parameters = contract.body.map((field) => ({
      type: 'text',
      text: employeeAssignmentText(values[field]),
    }));
    if (parameters.some(({ text }) => !text)) {
      return Promise.resolve({
        state: 'FAILED',
        code: 'EMPLOYEE_TEMPLATE_VALUES_INVALID',
      });
    }
    return this.send(
      number,
      {
        type: 'template',
        template: {
          name: contract.name,
          language: { code: contract.language },
          components: [{ type: 'body', parameters }],
        },
      },
      [number, ...parameters.map(({ text }) => text)],
    );
  }

  async sendAssignment(
    number: string,
    values: string[],
    description?: string | null,
    headerTaskId?: string,
  ): Promise<SendResult> {
    const bodyValues = [
      ...values,
      description?.trim() || 'No description provided.',
    ];
    const assignmentTemplateDiagnostics =
      headerTaskId === undefined
        ? undefined
        : {
            headerRenderedLength:
              characterLength(assignmentHeaderFixedText) +
              characterLength(headerTaskId),
            bodyParameterLengths: bodyValues.map(characterLength),
            renderedBodyLength:
              characterLength(assignmentBodyFixedText) +
              bodyValues.reduce(
                (total, value) => total + characterLength(value),
                0,
              ),
          };
    const code = process.env.WHATSAPP_TASK_ASSIGNMENT_LANGUAGE?.trim();
    if (!code) {
      return {
        state: 'FAILED',
        code: 'ASSIGNMENT_TEMPLATE_NOT_CONFIGURED',
        ...(assignmentTemplateDiagnostics
          ? { assignmentTemplateDiagnostics }
          : {}),
      };
    }
    const components = [
      ...(headerTaskId === undefined
        ? []
        : [
            {
              type: 'header',
              parameters: [{ type: 'text', text: headerTaskId }],
            },
          ]),
      {
        type: 'body',
        parameters: bodyValues.map((text) => ({ type: 'text', text })),
      },
    ];
    const result = await this.send(
      number,
      {
        type: 'template',
        template: {
          name: '_tms_task_assignment',
          language: { code },
          components,
        },
      },
      [number, headerTaskId ?? '', ...bodyValues],
    );
    if (result.state === 'SUBMITTED' || !assignmentTemplateDiagnostics)
      return result;
    return { ...result, assignmentTemplateDiagnostics };
  }

  private async send(
    number: string,
    message: Record<string, unknown>,
    sensitiveValues: readonly string[] = [],
  ): Promise<SendResult> {
    const config = graphConfiguration();
    if ('state' in config) return config;
    try {
      const response = await fetch(config.url + '/messages', {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + config.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: number.slice(1),
          ...message,
        }),
        signal: AbortSignal.timeout(5000),
      });
      const payload = (await response.json().catch(() => null)) as {
        messages?: { id?: unknown }[];
        error?: MetaErrorPayload;
      } | null;
      if (!response.ok || payload?.error) {
        return providerFailure(
          response.status,
          payload?.error,
          sensitiveValues,
        );
      }
      const messageId = payload?.messages?.[0]?.id;
      if (typeof messageId === 'string' && /^\S{1,255}$/.test(messageId)) {
        return { state: 'SUBMITTED', messageId };
      }
      return { state: 'UNCERTAIN', code: 'MISSING_PROVIDER_MESSAGE_ID' };
    } catch {
      return { state: 'UNCERTAIN', code: 'META_TRANSPORT_ERROR' };
    }
  }
}
