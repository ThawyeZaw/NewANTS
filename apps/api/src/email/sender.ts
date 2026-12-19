import type { ApiBindings } from '../types';

export interface TransactionalEmailInput {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
}

export interface TransactionalEmailSendResult {
  delivered: boolean;
  mode: 'cloudflare_email' | 'dev_console' | 'unconfigured';
  messageId: string | null;
}

export function isEmailSenderConfigured(env?: ApiBindings): boolean {
  return Boolean(env?.EMAIL && typeof env.EMAIL.send === 'function');
}

/**
 * Dispatches a transactional email using the native Cloudflare Email Service
 * binding (`env.EMAIL`). Outside production, safely falls back to structured
 * dev-console logging when `env.EMAIL` is not bound.
 */
export async function sendTransactionalEmail(
  env: ApiBindings | undefined,
  input: TransactionalEmailInput
): Promise<TransactionalEmailSendResult> {
  const fromEmail = env?.EMAIL_FROM?.trim() || 'no-reply@the-ants.org';
  const fromName = env?.EMAIL_FROM_NAME?.trim() || 'The ANTs';

  if (env?.EMAIL && typeof env.EMAIL.send === 'function') {
    const res = await env.EMAIL.send({
      from: { email: fromEmail, name: fromName },
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    });
    const messageId =
      res && typeof res === 'object' && 'messageId' in res && typeof res.messageId === 'string'
        ? res.messageId
        : null;
    return {
      delivered: true,
      mode: 'cloudflare_email',
      messageId,
    };
  }

  if (env?.ENVIRONMENT?.trim().toLowerCase() === 'production') {
    return {
      delivered: false,
      mode: 'unconfigured',
      messageId: null,
    };
  }

  console.info(
    '[ants-email:dev-console]',
    JSON.stringify({
      from: `${fromName} <${fromEmail}>`,
      to: input.to,
      subject: input.subject,
      textPreview: input.text.slice(0, 200),
    })
  );

  return {
    delivered: true,
    mode: 'dev_console',
    messageId: 'dev-console',
  };
}
