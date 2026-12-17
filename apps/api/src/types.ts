import type { D1Database, R2Bucket } from '@cloudflare/workers-types';

export interface CloudflareEmailAddress {
  email: string;
  name?: string;
}

export interface CloudflareEmailMessage {
  from: string | CloudflareEmailAddress;
  to: string | CloudflareEmailAddress | Array<string | CloudflareEmailAddress>;
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string | CloudflareEmailAddress;
  headers?: Record<string, string>;
}

export interface CloudflareSendEmailBinding {
  send: (message: CloudflareEmailMessage) => Promise<{ messageId?: string } | void>;
}

export interface ApiBindings {
  DB?: D1Database;
  ASSETS?: R2Bucket;
  EMAIL?: CloudflareSendEmailBinding;
  ENVIRONMENT?: string;
  COOKIE_DOMAIN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_OAUTH_REDIRECT_URI?: string;
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
}

export interface ScheduledTickResult {
  ok: true;
  cron: string;
  scheduledTimeIso: string;
  d1Ready: boolean;
  processedCount: number;
  sentCount: number;
  failedCount: number;
  retryingCount: number;
  cancelledCount: number;
  simulatedCount: number;
}
