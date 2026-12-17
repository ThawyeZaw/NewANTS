import type { D1Database } from '@cloudflare/workers-types';
import {
  and,
  asc,
  createDb,
  eq,
  isNotNull,
  lte,
  ne,
  notificationPreferences,
  notificationQueue,
  notifications,
  nowIso,
  profiles,
  tasks,
  timetableEvents,
  type AntsDatabase,
} from '@ants/db';
import { generateEntityId } from '../auth/crypto';
import type { ApiBindings } from '../types';
import {
  computeNextRecurrenceDateIso,
  extractIanaTimezone,
  getLocalDateParts,
  zonedLocalDateTimeToUtcIso,
} from './timezone';

export const MAX_NOTIFICATION_ATTEMPTS = 3;
const DEFAULT_CRON_BATCH_LIMIT = 50;

export type NotificationQueueRow = typeof notificationQueue.$inferSelect;
export type NotificationPreferencesRow = typeof notificationPreferences.$inferSelect;

export interface NotificationQueueBatchSummary {
  processedCount: number;
  sentCount: number;
  failedCount: number;
  retryingCount: number;
  cancelledCount: number;
  simulatedCount: number;
}

export interface ProcessNotificationItemResult {
  outcome: 'sent' | 'retrying' | 'failed' | 'cancelled';
  simulated: boolean;
  lastError: string | null;
}

export interface NotificationRunnerOptions {
  nowIso?: string;
  limit?: number;
  fetchImpl?: typeof fetch;
}

function readStringField(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

function readNumberField(record: Record<string, unknown>, key: string): number | null {
  const val = record[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

export function isNotificationSourceEnabled(
  sourceType: NotificationQueueRow['sourceType'],
  prefs: NotificationPreferencesRow | undefined
): boolean {
  switch (sourceType) {
    case 'timetable_block':
    case 'task':
      return prefs ? Boolean(prefs.blockReminders) : true;
    case 'daily_digest':
      return prefs ? Boolean(prefs.dailyMorningDigest) : false;
    case 'exam_countdown':
      return prefs ? Boolean(prefs.examCountdownAlerts) : true;
    case 'tutor_inquiry':
      return prefs ? Boolean(prefs.tutorInquiryAlerts) : true;
    case 'test_ping':
    default:
      return true;
  }
}

export function escapeTelegramHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function resolveCleanBotUsername(botUsername?: string): string {
  const cleaned = (botUsername ?? '').trim().replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '');
  return cleaned || 'TheANTsFlowBot';
}

export function formatQueuedNotification(
  item: NotificationQueueRow,
  botUsername?: string
): {
  title: string;
  body: string;
  telegramText: string;
  actionUrl: string | null;
} {
  const cleanBot = resolveCleanBotUsername(botUsername);
  const payload = item.payloadJson ?? {};
  const explicitTitle = readStringField(payload, 'title');
  const explicitMessage = readStringField(payload, 'message') ?? readStringField(payload, 'body');
  const explicitActionUrl = readStringField(payload, 'actionUrl') ?? readStringField(payload, 'deepLinkUrl');
  const startLabel = readStringField(payload, 'startLabel');
  const leadMinutes = readNumberField(payload, 'leadMinutes');

  switch (item.sourceType) {
    case 'timetable_block': {
      const title = explicitTitle ?? 'Upcoming Flow Timetable Block';
      const leadSuffix = leadMinutes !== null ? `Starts in ${leadMinutes}m` : 'Starting soon';
      const body =
        explicitMessage ??
        `${title} — ${leadSuffix}${startLabel ? ` (${startLabel})` : ''}. Stay locked in.`;
      return {
        title,
        body,
        telegramText: `⏰ <b>Flow Block Reminder</b>\n<b>${escapeTelegramHtml(title)}</b>\n${escapeTelegramHtml(body)}`,
        actionUrl: explicitActionUrl ?? '/timetable',
      };
    }
    case 'task': {
      const title = explicitTitle ?? 'Flow Task Due Soon';
      const body = explicitMessage ?? `Task reminder: ${title}.`;
      return {
        title,
        body,
        telegramText: `✅ <b>Flow Task Reminder</b>\n<b>${escapeTelegramHtml(title)}</b>\n${escapeTelegramHtml(body)}`,
        actionUrl: explicitActionUrl ?? '/tasks',
      };
    }
    case 'exam_countdown': {
      const title = explicitTitle ?? 'Study Exam Countdown Alert';
      const body = explicitMessage ?? 'Check your upcoming IGCSE / IAL exam paper schedule.';
      return {
        title,
        body,
        telegramText: `📘 <b>Study Exam Countdown</b>\n<b>${escapeTelegramHtml(title)}</b>\n${escapeTelegramHtml(body)}`,
        actionUrl: explicitActionUrl ?? '/countdown',
      };
    }
    case 'daily_digest': {
      const title = explicitTitle ?? 'Morning Daily Brief';
      const body =
        explicitMessage ?? 'Review your Today Focus priorities and scheduled study blocks.';
      return {
        title,
        body,
        telegramText: `☀️ <b>Good Morning from The ANTs</b>\n${escapeTelegramHtml(body)}`,
        actionUrl: explicitActionUrl ?? '/tasks',
      };
    }
    case 'tutor_inquiry': {
      const title = explicitTitle ?? 'New Tutoring Inquiry';
      const body = explicitMessage ?? 'A student viewed your availability schedule on the-ants.org.';
      return {
        title,
        body,
        telegramText: `🎓 <b>ANTs Tutor Inquiry</b>\n${escapeTelegramHtml(body)}`,
        actionUrl: explicitActionUrl ?? '/settings',
      };
    }
    case 'test_ping':
    default: {
      const title = explicitTitle ?? `@${cleanBot} Test Ping`;
      const body =
        explicitMessage ??
        'Your Telegram alert bridge and 5-minute Cloudflare Worker Cron notifications are active.';
      return {
        title,
        body,
        telegramText: `🐜 <b>The ANTs Flow Bot</b> (<code>@${escapeTelegramHtml(cleanBot)}</code>)\n${escapeTelegramHtml(body)}`,
        actionUrl: explicitActionUrl ?? '/settings#telegram',
      };
    }
  }
}

export async function sendTelegramBotMessage(
  botToken: string,
  chatId: string,
  text: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });

  if (!response.ok) {
    let errorDetail = `HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as { description?: string };
      if (errBody?.description) {
        errorDetail = errBody.description;
      }
    } catch {
      // Fall back to HTTP status string
    }
    throw new Error(`Telegram Bot API sendMessage failed: ${errorDetail}`);
  }
}

async function markQueueAttemptFailed(
  db: AntsDatabase,
  item: NotificationQueueRow,
  nextAttempts: number,
  errorMessage: string,
  timestampIso: string
): Promise<'retrying' | 'failed'> {
  const exhausted = nextAttempts >= MAX_NOTIFICATION_ATTEMPTS;
  await db
    .update(notificationQueue)
    .set({
      status: exhausted ? 'failed' : 'pending',
      attempts: nextAttempts,
      lastError: errorMessage.slice(0, 500),
      updatedAt: timestampIso,
    })
    .where(eq(notificationQueue.id, item.id));

  return exhausted ? 'failed' : 'retrying';
}

/**
 * Processes a single queued notification row, honoring per-channel preferences,
 * local-dev simulation when `TELEGRAM_BOT_TOKEN` is unset, live Bot API sends,
 * in-app notification mirroring, and 3-attempt retries.
 */
export async function processNotificationQueueItem(
  db: AntsDatabase,
  env: ApiBindings,
  item: NotificationQueueRow,
  options: { nowIso?: string; fetchImpl?: typeof fetch } = {}
): Promise<ProcessNotificationItemResult> {
  const timestamp = options.nowIso ?? nowIso();
  const [prefsRows, profileRows] = await Promise.all([
    db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, item.userId))
      .limit(1),
    db
      .select({ telegramChatId: profiles.telegramChatId })
      .from(profiles)
      .where(eq(profiles.userId, item.userId))
      .limit(1),
  ]);

  const prefs = prefsRows[0];
  const profileRow = profileRows[0];

  if (!isNotificationSourceEnabled(item.sourceType, prefs)) {
    await db
      .update(notificationQueue)
      .set({
        status: 'cancelled',
        lastError: `Disabled by user preference (${item.sourceType}).`,
        updatedAt: timestamp,
      })
      .where(eq(notificationQueue.id, item.id));

    return {
      outcome: 'cancelled',
      simulated: false,
      lastError: `Disabled by user preference (${item.sourceType}).`,
    };
  }

  const formatted = formatQueuedNotification(item, env.TELEGRAM_BOT_USERNAME);
  const nextAttempts = item.attempts + 1;
  let simulated = false;

  if (item.channel === 'telegram') {
    const targetChatId = item.telegramChatId?.trim() || profileRow?.telegramChatId?.trim() || null;
    if (!targetChatId) {
      const msg = 'No linked Telegram chat_id available for user.';
      const retryOutcome = await markQueueAttemptFailed(db, item, nextAttempts, msg, timestamp);
      return { outcome: retryOutcome, simulated: false, lastError: msg };
    }

    const botToken = env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
    if (botToken.length > 0) {
      try {
        await sendTelegramBotMessage(
          botToken,
          targetChatId,
          formatted.telegramText,
          options.fetchImpl
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Telegram Bot API error.';
        const retryOutcome = await markQueueAttemptFailed(db, item, nextAttempts, msg, timestamp);
        return { outcome: retryOutcome, simulated: false, lastError: msg };
      }
    } else {
      simulated = true;
    }
  }

  await db.batch([
    db.insert(notifications).values({
      id: generateEntityId('notif'),
      userId: item.userId,
      type: item.sourceType,
      title: formatted.title,
      body: formatted.body,
      actionUrl: formatted.actionUrl,
      isRead: false,
      readAt: null,
      createdAt: timestamp,
    }),
    db
      .update(notificationQueue)
      .set({
        status: 'sent',
        attempts: nextAttempts,
        lastError: null,
        sentAtIso: timestamp,
        updatedAt: timestamp,
      })
      .where(eq(notificationQueue.id, item.id)),
  ]);

  return {
    outcome: 'sent',
    simulated,
    lastError: null,
  };
}

function formatMinutesHhMm(minutes: number): string {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

function parseDigestTimeMinutes(digestTime: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(digestTime.trim());
  if (!match) return 7 * 60;
  const hh = Number.parseInt(match[1] ?? '7', 10);
  const mm = Number.parseInt(match[2] ?? '0', 10);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return 7 * 60;
  }
  return hh * 60 + mm;
}

/**
 * Ensures every active recurring timetable block with Telegram enabled has a pending
 * future occurrence queued in the user's local timezone.
 */
export async function enqueueRecurringTimetableReminders(
  db: AntsDatabase,
  nowDate: Date
): Promise<number> {
  const timestamp = nowDate.toISOString();
  const [recurringBlocks, pendingQueueRows, linkedProfiles] = await Promise.all([
    db
      .select()
      .from(timetableEvents)
      .where(
        and(
          eq(timetableEvents.telegramEnabled, true),
          eq(timetableEvents.completed, false),
          ne(timetableEvents.recurrence, 'none')
        )
      ),
    db
      .select({
        userId: notificationQueue.userId,
        sourceId: notificationQueue.sourceId,
      })
      .from(notificationQueue)
      .where(
        and(
          eq(notificationQueue.sourceType, 'timetable_block'),
          eq(notificationQueue.status, 'pending')
        )
      ),
    db
      .select({
        userId: profiles.userId,
        timezone: profiles.timezone,
        telegramChatId: profiles.telegramChatId,
      })
      .from(profiles)
      .where(isNotNull(profiles.telegramChatId)),
  ]);

  const profileByUser = new Map<string, { timezone: string; telegramChatId: string }>();
  for (const p of linkedProfiles) {
    const chatId = p.telegramChatId?.trim();
    if (chatId) {
      profileByUser.set(p.userId, {
        timezone: extractIanaTimezone(p.timezone),
        telegramChatId: chatId,
      });
    }
  }

  const pendingKeys = new Set(
    pendingQueueRows.map((row) => `${row.userId}:${row.sourceId ?? ''}`)
  );

  let enqueuedCount = 0;
  for (const block of recurringBlocks) {
    const profileInfo = profileByUser.get(block.userId);
    if (!profileInfo) continue;
    if (pendingKeys.has(`${block.userId}:${block.id}`)) continue;

    const leadMinutes =
      block.telegramLeadMinutes === 0 ||
      block.telegramLeadMinutes === 5 ||
      block.telegramLeadMinutes === 10 ||
      block.telegramLeadMinutes === 15 ||
      block.telegramLeadMinutes === 30
        ? block.telegramLeadMinutes
        : 10;

    const nextDateIso = computeNextRecurrenceDateIso({
      baseDateIso: block.dateIso,
      recurrence: block.recurrence,
      nowDate,
      timezone: profileInfo.timezone,
      startMinutes: block.startMinutes,
      leadMinutes,
      strictAfterNow: true,
    });
    if (!nextDateIso) continue;

    const scheduledForIso = zonedLocalDateTimeToUtcIso(
      nextDateIso,
      block.startMinutes - leadMinutes,
      profileInfo.timezone
    );
    const timeRange = `${formatMinutesHhMm(block.startMinutes)}–${formatMinutesHhMm(
      block.endMinutes
    )}`;
    const body = block.telegramNote?.trim()
      ? `${nextDateIso} ${timeRange} · ${block.telegramNote.trim()}`
      : `Scheduled block starts in ${leadMinutes}m (${nextDateIso} ${timeRange}).`;

    await db.insert(notificationQueue).values({
      id: generateEntityId('nq'),
      userId: block.userId,
      channel: 'telegram',
      telegramChatId: profileInfo.telegramChatId,
      sourceType: 'timetable_block',
      sourceId: block.id,
      payloadJson: {
        title: `Upcoming: ${block.title}`,
        body,
        deepLinkUrl: '/timetable',
        dateIso: nextDateIso,
        occurrenceDateIso: nextDateIso,
        recurrence: block.recurrence,
        timezone: profileInfo.timezone,
        startMinutes: block.startMinutes,
        endMinutes: block.endMinutes,
        leadMinutes,
      },
      scheduledForIso,
      status: 'pending',
      attempts: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    pendingKeys.add(`${block.userId}:${block.id}`);
    enqueuedCount += 1;
  }

  return enqueuedCount;
}

/**
 * Enqueues a Morning Daily Brief for linked Telegram users whose local clock matches `digestTime`.
 */
export async function enqueueDueDailyDigests(
  db: AntsDatabase,
  nowDate: Date
): Promise<number> {
  const timestamp = nowDate.toISOString();
  const [digestPrefs, linkedProfiles, existingDigests] = await Promise.all([
    db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.dailyMorningDigest, true)),
    db
      .select({
        userId: profiles.userId,
        timezone: profiles.timezone,
        telegramChatId: profiles.telegramChatId,
      })
      .from(profiles)
      .where(isNotNull(profiles.telegramChatId)),
    db
      .select({
        userId: notificationQueue.userId,
        sourceId: notificationQueue.sourceId,
      })
      .from(notificationQueue)
      .where(eq(notificationQueue.sourceType, 'daily_digest')),
  ]);

  const profileByUser = new Map<string, { timezone: string; telegramChatId: string }>();
  for (const p of linkedProfiles) {
    const chatId = p.telegramChatId?.trim();
    if (chatId) {
      profileByUser.set(p.userId, {
        timezone: extractIanaTimezone(p.timezone),
        telegramChatId: chatId,
      });
    }
  }

  const existingDigestKeys = new Set(
    existingDigests.map((row) => `${row.userId}:${row.sourceId ?? ''}`)
  );

  let enqueuedCount = 0;
  for (const pref of digestPrefs) {
    const profileInfo = profileByUser.get(pref.userId);
    if (!profileInfo) continue;

    const local = getLocalDateParts(nowDate, profileInfo.timezone);
    const digestMinutes = parseDigestTimeMinutes(pref.digestTime);
    if (
      local.minutesFromMidnight < digestMinutes ||
      local.minutesFromMidnight > digestMinutes + 15
    ) {
      continue;
    }

    const digestSourceId = `digest:${pref.userId}:${local.dateIso}`;
    if (existingDigestKeys.has(`${pref.userId}:${digestSourceId}`)) {
      continue;
    }

    const [openTasks, userBlocks] = await Promise.all([
      db
        .select({
          title: tasks.title,
          priority: tasks.priority,
          inTodayFocus: tasks.inTodayFocus,
          dueDateIso: tasks.dueDateIso,
        })
        .from(tasks)
        .where(and(eq(tasks.userId, pref.userId), eq(tasks.done, false)))
        .orderBy(asc(tasks.priority))
        .limit(8),
      db
        .select({
          title: timetableEvents.title,
          dateIso: timetableEvents.dateIso,
          startMinutes: timetableEvents.startMinutes,
          recurrence: timetableEvents.recurrence,
        })
        .from(timetableEvents)
        .where(
          and(
            eq(timetableEvents.userId, pref.userId),
            eq(timetableEvents.completed, false)
          )
        )
        .orderBy(asc(timetableEvents.startMinutes)),
    ]);

    const todayBlocks = userBlocks.filter(
      (b) =>
        b.dateIso === local.dateIso ||
        b.recurrence === 'daily' ||
        (b.recurrence === 'weekdays' && local.dayOfWeek >= 1 && local.dayOfWeek <= 5)
    );
    const topTasks = openTasks
      .filter((t) => t.inTodayFocus || t.dueDateIso === local.dateIso || t.priority === 'P1')
      .slice(0, 4);
    const displayTasks = topTasks.length > 0 ? topTasks : openTasks.slice(0, 3);

    const summaryLines: string[] = [`Date: ${local.dateIso} (${profileInfo.timezone})`];
    if (displayTasks.length > 0) {
      summaryLines.push(
        `Top Tasks: ${displayTasks.map((t) => `[${t.priority}] ${t.title}`).join(' · ')}`
      );
    } else {
      summaryLines.push('Top Tasks: Clear inbox — add priorities in Flow /tasks.');
    }
    summaryLines.push(`Scheduled Blocks Today: ${todayBlocks.length}`);

    await db.insert(notificationQueue).values({
      id: generateEntityId('nq'),
      userId: pref.userId,
      channel: 'telegram',
      telegramChatId: profileInfo.telegramChatId,
      sourceType: 'daily_digest',
      sourceId: digestSourceId,
      payloadJson: {
        title: `Morning Daily Brief (${local.dateIso})`,
        body: summaryLines.join('\n'),
        actionUrl: '/tasks',
      },
      scheduledForIso: timestamp,
      status: 'pending',
      attempts: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    existingDigestKeys.add(`${pref.userId}:${digestSourceId}`);
    enqueuedCount += 1;
  }

  return enqueuedCount;
}

/**
 * Drains due `pending` rows from `notification_queue` on every 5-minute Cron tick.
 */
export async function processDueNotificationQueue(
  d1: D1Database,
  env: ApiBindings,
  options: NotificationRunnerOptions = {}
): Promise<NotificationQueueBatchSummary> {
  const db = createDb(d1);
  const currentIso = options.nowIso ?? nowIso();
  const nowDate = new Date(currentIso);
  const limit = options.limit ?? DEFAULT_CRON_BATCH_LIMIT;

  await enqueueRecurringTimetableReminders(db, nowDate);
  await enqueueDueDailyDigests(db, nowDate);

  const dueRows = await db
    .select()
    .from(notificationQueue)
    .where(
      and(
        eq(notificationQueue.status, 'pending'),
        lte(notificationQueue.scheduledForIso, currentIso)
      )
    )
    .orderBy(asc(notificationQueue.scheduledForIso))
    .limit(limit);

  const summary: NotificationQueueBatchSummary = {
    processedCount: dueRows.length,
    sentCount: 0,
    failedCount: 0,
    retryingCount: 0,
    cancelledCount: 0,
    simulatedCount: 0,
  };

  for (const row of dueRows) {
    const result = await processNotificationQueueItem(db, env, row, {
      nowIso: currentIso,
      fetchImpl: options.fetchImpl,
    });

    if (result.outcome === 'sent') {
      summary.sentCount += 1;
      if (result.simulated) {
        summary.simulatedCount += 1;
      }
    } else if (result.outcome === 'retrying') {
      summary.retryingCount += 1;
    } else if (result.outcome === 'failed') {
      summary.failedCount += 1;
    } else if (result.outcome === 'cancelled') {
      summary.cancelledCount += 1;
    }
  }

  return summary;
}
