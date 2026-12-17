export const DEFAULT_IANA_TIMEZONE = 'Asia/Yangon';

export type TimetableRecurrenceKind = 'none' | 'daily' | 'weekdays' | 'weekly';

export interface LocalDateParts {
  dateIso: string;
  year: number;
  month: number;
  day: number;
  minutesFromMidnight: number;
  dayOfWeek: number;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Strips display suffixes like `'Asia/Yangon (UTC+06:30)'` and validates via `Intl.DateTimeFormat`.
 */
export function extractIanaTimezone(raw?: string | null): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return DEFAULT_IANA_TIMEZONE;
  const candidate = (trimmed.split(/\s+/)[0] ?? '').trim();
  if (!candidate) return DEFAULT_IANA_TIMEZONE;

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0));
    return candidate;
  } catch {
    return DEFAULT_IANA_TIMEZONE;
  }
}

/**
 * Extracts local calendar date, minutes since midnight, and weekday (`0=Sun..6=Sat`)
 * in the user's IANA timezone without any external dependencies.
 */
export function getLocalDateParts(
  date: Date,
  rawTimezone?: string | null
): LocalDateParts {
  const timeZone = extractIanaTimezone(rawTimezone);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  });

  const parts = formatter.formatToParts(date);
  let year = 2026;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;

  for (const part of parts) {
    if (part.type === 'year') year = Number.parseInt(part.value, 10) || year;
    else if (part.type === 'month') month = Number.parseInt(part.value, 10) || month;
    else if (part.type === 'day') day = Number.parseInt(part.value, 10) || day;
    else if (part.type === 'hour') hour = Number.parseInt(part.value, 10) % 24;
    else if (part.type === 'minute') minute = Number.parseInt(part.value, 10) || 0;
    else if (part.type === 'weekday') dayOfWeek = WEEKDAY_MAP[part.value] ?? 0;
  }

  const dateIso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return {
    dateIso,
    year,
    month,
    day,
    minutesFromMidnight: hour * 60 + minute,
    dayOfWeek,
  };
}

function parseDateIso(dateIso: string): { year: number; month: number; day: number } {
  const [yStr, mStr, dStr] = dateIso.slice(0, 10).split('-');
  const year = Number.parseInt(yStr ?? '', 10) || 2026;
  const month = Number.parseInt(mStr ?? '', 10) || 1;
  const day = Number.parseInt(dStr ?? '', 10) || 1;
  return { year, month, day };
}

export function addDaysToDateIso(dateIso: string, deltaDays: number): string {
  const { year, month, day } = parseDateIso(dateIso);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays, 0, 0, 0, 0));
  return shifted.toISOString().slice(0, 10);
}

/**
 * Converts a local calendar date + minutes-from-midnight in `rawTimezone` into a UTC ISO-8601 string.
 * Supports negative or >=1440 `minutesFromMidnight` (e.g. `00:05` with `15m` lead rolls back to previous local day).
 */
export function zonedLocalDateTimeToUtcIso(
  dateIso: string,
  minutesFromMidnight: number,
  rawTimezone?: string | null
): string {
  const timeZone = extractIanaTimezone(rawTimezone);
  const { year, month, day } = parseDateIso(dateIso);

  // Normalize out-of-range minutes onto calendar date + hh:mm
  const normalizedLocal = new Date(
    Date.UTC(year, month - 1, day, 0, Math.round(minutesFromMidnight), 0, 0)
  );
  const targetLocalMs = normalizedLocal.getTime();

  // Two-pass Intl offset resolution handles both fixed offsets (+06:30) and DST shifts
  let utcMs = targetLocalMs;
  for (let pass = 0; pass < 2; pass += 1) {
    const localAtGuess = getLocalDateParts(new Date(utcMs), timeZone);
    const localAsUtcMs = Date.UTC(
      localAtGuess.year,
      localAtGuess.month - 1,
      localAtGuess.day,
      Math.floor(localAtGuess.minutesFromMidnight / 60),
      localAtGuess.minutesFromMidnight % 60,
      0,
      0
    );
    const offsetMs = localAsUtcMs - utcMs;
    utcMs = targetLocalMs - offsetMs;
  }

  return new Date(utcMs).toISOString();
}

export interface ComputeNextRecurrenceOptions {
  baseDateIso: string;
  recurrence: TimetableRecurrenceKind;
  nowDate: Date;
  timezone?: string | null;
  startMinutes: number;
  leadMinutes: number;
  strictAfterNow?: boolean;
}

/**
 * Resolves the next occurrence `YYYY-MM-DD` date in the user's timezone for a recurring timetable block.
 */
export function computeNextRecurrenceDateIso(
  options: ComputeNextRecurrenceOptions
): string | null {
  const baseDateIso = options.baseDateIso.slice(0, 10);
  if (options.recurrence === 'none') {
    return baseDateIso;
  }

  const timeZone = extractIanaTimezone(options.timezone);
  const nowLocal = getLocalDateParts(options.nowDate, timeZone);
  const nowMs = options.nowDate.getTime();
  const baseParsed = parseDateIso(baseDateIso);
  const baseDayOfWeek = new Date(
    Date.UTC(baseParsed.year, baseParsed.month - 1, baseParsed.day)
  ).getUTCDay();

  const startSearchDateIso =
    baseDateIso > nowLocal.dateIso ? baseDateIso : nowLocal.dateIso;
  const triggerMinutes = options.startMinutes - options.leadMinutes;

  for (let offset = 0; offset <= 14; offset += 1) {
    const candidateDateIso = addDaysToDateIso(startSearchDateIso, offset);
    if (candidateDateIso < baseDateIso) continue;

    const parsed = parseDateIso(candidateDateIso);
    const dayOfWeek = new Date(
      Date.UTC(parsed.year, parsed.month - 1, parsed.day)
    ).getUTCDay();

    if (options.recurrence === 'weekdays' && (dayOfWeek === 0 || dayOfWeek === 6)) {
      continue;
    }
    if (options.recurrence === 'weekly' && dayOfWeek !== baseDayOfWeek) {
      continue;
    }

    const triggerIso = zonedLocalDateTimeToUtcIso(
      candidateDateIso,
      triggerMinutes,
      timeZone
    );
    const triggerMs = Date.parse(triggerIso);
    if (options.strictAfterNow ? triggerMs > nowMs : triggerMs >= nowMs) {
      return candidateDateIso;
    }
  }

  return null;
}
