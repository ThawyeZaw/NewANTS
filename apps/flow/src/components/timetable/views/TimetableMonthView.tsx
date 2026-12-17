'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Bell,
  Check,
  Clock,
  GraduationCap,
  Play,
  Plus,
  Timer,
} from 'lucide-react';
import { AntMascot, cn } from '@ants/ui';
import {
  buildPomodoroHandoffUrl,
  categorySupportsPomodoro,
  computeDayAllocations,
  formatDurationCompact,
  formatFullDateLabel,
  formatMinutes24h,
  getBlocksForDate,
  getCategoryLabel,
  getMonthGridDates,
  parseIsoDate,
  type MonthDensityMode,
  type SyncedExamCountdown,
  type TimetableBlock,
} from '../../../lib/timetable/engine';
import {
  CATEGORY_DOT_CLASSES,
  CATEGORY_PILL_CLASSES,
  PRIORITY_BADGE_CLASSES,
} from './timetableStyles';

export interface TimetableMonthViewProps {
  anchorDate: string;
  todayIso: string;
  selectedDate: string;
  blocks: TimetableBlock[];
  exams: SyncedExamCountdown[];
  showExams: boolean;
  density?: MonthDensityMode;
  onSelectDay: (iso: string) => void;
  onOpenDayView?: (iso: string) => void;
  onQuickAddSlot?: (date: string, startMinutes: number, endMinutes?: number) => void;
  onEditBlock?: (block: TimetableBlock) => void;
  onToggleBlockComplete?: (blockId: string) => void;
  onOpenReminder?: (block: TimetableBlock) => void;
}

const WEEKDAYS = [
  { short: 'Mon', initial: 'M' },
  { short: 'Tue', initial: 'T' },
  { short: 'Wed', initial: 'W' },
  { short: 'Thu', initial: 'T' },
  { short: 'Fri', initial: 'F' },
  { short: 'Sat', initial: 'S' },
  { short: 'Sun', initial: 'S' },
] as const;

export function TimetableMonthView({
  anchorDate,
  todayIso,
  selectedDate,
  blocks,
  exams,
  showExams,
  density = 'comfortable',
  onSelectDay,
  onOpenDayView,
  onQuickAddSlot,
  onEditBlock,
  onToggleBlockComplete,
  onOpenReminder,
}: TimetableMonthViewProps) {
  const cells = useMemo(() => getMonthGridDates(anchorDate, 1), [anchorDate]);

  const examsByDate = useMemo(() => {
    const map = new Map<string, SyncedExamCountdown[]>();
    if (!showExams) return map;
    for (const exam of exams) {
      const list = map.get(exam.examDate) ?? [];
      list.push(exam);
      map.set(exam.examDate, list);
    }
    return map;
  }, [exams, showExams]);

  const desktopCellMinHeight =
    density === 'compact'
      ? 'sm:min-h-[80px]'
      : density === 'detailed'
        ? 'sm:min-h-[156px]'
        : 'sm:min-h-[112px]';

  const maxVisibleBlocks =
    density === 'compact' ? 0 : density === 'detailed' ? 5 : 2;

  const selectedDayBlocks = useMemo(
    () => getBlocksForDate(blocks, selectedDate),
    [blocks, selectedDate]
  );
  const selectedDayActiveBlocks = useMemo(
    () => selectedDayBlocks.filter((b) => b.category !== 'sleep'),
    [selectedDayBlocks]
  );
  const selectedDaySummary = useMemo(
    () => computeDayAllocations(selectedDayBlocks),
    [selectedDayBlocks]
  );
  const selectedDayExams = examsByDate.get(selectedDate) ?? [];
  const isSelectedToday = selectedDate === todayIso;

  return (
    <div className="space-y-4">
      {/* 7-Column Responsive Month Calendar Grid */}
      <div className="overflow-hidden rounded-2xl border border-border bg-surface-card shadow-[var(--shadow-tier-1)]">
        {/* Weekday Header Row */}
        <div className="grid grid-cols-7 border-b border-border bg-surface-inset/50">
          {WEEKDAYS.map((day, idx) => (
            <div
              key={`${day.short}-${idx}`}
              className="border-r border-border-subtle py-2 text-center text-[11px] font-semibold uppercase tracking-wider text-foreground-muted last:border-r-0"
            >
              <span className="sm:hidden">{day.initial}</span>
              <span className="hidden sm:inline">{day.short}</span>
            </div>
          ))}
        </div>

        {/* 42-Cell Calendar Matrix */}
        <div className="grid grid-cols-7">
          {cells.map((cell) => {
            const dayNum = parseIsoDate(cell.iso).getDate();
            const isToday = cell.iso === todayIso;
            const isSelected = cell.iso === selectedDate;
            const dayBlocks = getBlocksForDate(blocks, cell.iso).filter(
              (b) => b.category !== 'sleep'
            );
            const dayExams = examsByDate.get(cell.iso) ?? [];

            return (
              <button
                key={cell.iso}
                type="button"
                aria-label={`${formatFullDateLabel(cell.iso)}, ${dayBlocks.length} blocks${dayExams.length > 0 ? `, ${dayExams.length} exam` : ''}`}
                aria-pressed={isSelected}
                onClick={() => onSelectDay(cell.iso)}
                onDoubleClick={() => onOpenDayView?.(cell.iso)}
                className={cn(
                  'group relative flex min-h-[60px] flex-col items-center justify-between border-b border-r border-border-subtle p-1.5 text-left transition-colors last:border-r-0 sm:items-stretch sm:justify-start sm:p-2',
                  desktopCellMinHeight,
                  'hover:bg-surface-inset/45 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  !cell.inMonth && 'bg-surface-inset/25 text-foreground-subtle',
                  isSelected && 'bg-primary-tint/35 ring-1 ring-inset ring-primary/50',
                  isToday && !isSelected && 'bg-primary-tint/15'
                )}
              >
                {/* Day Number Header */}
                <div className="flex w-full items-center justify-center sm:mb-1.5 sm:justify-between">
                  <span
                    className={cn(
                      'inline-flex h-6 w-6 items-center justify-center rounded-full font-mono text-xs font-bold tabular-nums',
                      isToday
                        ? 'bg-primary text-on-primary'
                        : isSelected
                          ? 'bg-foreground/10 text-foreground'
                          : cell.inMonth
                            ? 'text-foreground'
                            : 'text-foreground-subtle'
                    )}
                  >
                    {dayNum}
                  </span>

                  {dayExams.length > 0 && (
                    <span
                      title={dayExams.map((e) => `${e.code} ${e.title}`).join(', ')}
                      className="hidden items-center gap-0.5 rounded-full bg-destructive-tint px-1.5 py-0.5 font-mono text-[10px] font-bold text-on-destructive-tint sm:inline-flex"
                    >
                      <GraduationCap className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>{dayExams[0]?.code}</span>
                    </span>
                  )}
                </div>

                {/* MOBILE (<640px): Crisp zero-partial-text category dots + exam indicator */}
                <div className="mt-1 flex min-h-[14px] flex-wrap items-center justify-center gap-1 sm:hidden">
                  {dayExams.length > 0 && (
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full bg-destructive ring-2 ring-destructive-tint"
                    />
                  )}
                  {dayBlocks.slice(0, 4).map((b) => (
                    <span
                      key={b.id}
                      aria-hidden="true"
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        CATEGORY_DOT_CLASSES[b.category],
                        b.completed && 'opacity-40'
                      )}
                    />
                  ))}
                  {dayBlocks.length > 4 && (
                    <span className="font-mono text-[9px] font-bold leading-none text-foreground-subtle">
                      +
                    </span>
                  )}
                </div>

                {/* DESKTOP (sm+): Compact / Comfortable / Detailed block preview */}
                <div className="hidden sm:block">
                  {density === 'compact' ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {dayBlocks.slice(0, 8).map((b) => (
                        <span
                          key={b.id}
                          title={`${formatMinutes24h(b.startMinutes)} ${b.title}`}
                          className={cn(
                            'h-2 w-2 rounded-full',
                            CATEGORY_DOT_CLASSES[b.category],
                            b.completed && 'opacity-40'
                          )}
                        />
                      ))}
                      {dayBlocks.length > 8 && (
                        <span className="font-mono text-[10px] font-semibold text-foreground-subtle">
                          +{dayBlocks.length - 8}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {dayBlocks.slice(0, maxVisibleBlocks).map((b) => (
                        <div
                          key={b.id}
                          className={cn(
                            'flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-tight',
                            CATEGORY_PILL_CLASSES[b.category],
                            b.completed && 'line-through opacity-50'
                          )}
                        >
                          <span
                            className={cn(
                              'h-1.5 w-1.5 shrink-0 rounded-full',
                              CATEGORY_DOT_CLASSES[b.category]
                            )}
                            aria-hidden="true"
                          />
                          {density === 'detailed' && (
                            <span className="shrink-0 font-mono text-[9px] tabular-nums opacity-75">
                              {formatMinutes24h(b.startMinutes)}
                            </span>
                          )}
                          <span className="min-w-0 truncate">{b.title}</span>
                          {density === 'detailed' && b.telegramReminder.enabled && (
                            <Bell className="ml-auto h-2.5 w-2.5 shrink-0 opacity-75" aria-hidden="true" />
                          )}
                        </div>
                      ))}

                      {dayBlocks.length > maxVisibleBlocks && (
                        <div className="px-1 font-mono text-[10px] font-semibold text-foreground-subtle">
                          +{dayBlocks.length - maxVisibleBlocks} more
                        </div>
                      )}
                    </div>
                  )}

                  {dayBlocks.length > 0 && (
                    <div className="mt-2 font-mono text-[10px] tabular-nums text-foreground-subtle">
                      {dayBlocks.length} {dayBlocks.length === 1 ? 'block' : 'blocks'}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Inline Selected-Day Agenda Sheet — smooth browsing without forced view jumps */}
      <section
        aria-label={`Agenda for ${formatFullDateLabel(selectedDate)}`}
        className="overflow-hidden rounded-2xl border border-border bg-surface-card shadow-[var(--shadow-tier-1)]"
      >
        {/* Agenda Header */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border-subtle bg-surface-inset/35 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-foreground sm:text-base">
              {formatFullDateLabel(selectedDate)}
            </h2>
            {isSelectedToday && (
              <span className="rounded-full bg-primary-tint px-2 py-0.5 text-[11px] font-semibold text-on-primary-tint">
                Today
              </span>
            )}
            <span className="font-mono text-xs tabular-nums text-foreground-muted">
              {selectedDayActiveBlocks.length}{' '}
              {selectedDayActiveBlocks.length === 1 ? 'block' : 'blocks'}
              {selectedDaySummary.focusMinutes > 0 &&
                ` · ${formatDurationCompact(selectedDaySummary.focusMinutes)} focus`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onQuickAddSlot && (
              <button
                type="button"
                onClick={() => onQuickAddSlot(selectedDate, 9 * 60, 10 * 60)}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-semibold text-on-primary transition-colors hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Block time</span>
              </button>
            )}
            {onOpenDayView && (
              <button
                type="button"
                onClick={() => onOpenDayView(selectedDate)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface-card px-2.5 text-xs font-semibold text-foreground transition-colors hover:border-border-hover hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>Day timeline</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Exam Highlight on Selected Date */}
        {selectedDayExams.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle bg-destructive-tint/45 px-4 py-2 text-xs text-on-destructive-tint">
            <GraduationCap className="h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {selectedDayExams.map((exam) => (
                <span key={exam.id} className="font-semibold">
                  <span className="font-mono">{exam.code}</span> {exam.title} ({exam.board})
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Day Block List — zero clipped text, full readable titles */}
        {selectedDayActiveBlocks.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center sm:flex-row sm:gap-4 sm:text-left">
            <AntMascot
              mood="curious"
              app="flow"
              propVariant="timer"
              size={60}
              interactive
              ariaLabel=""
              className="shrink-0"
            />
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-foreground">
                No time blocks on {formatFullDateLabel(selectedDate)}
              </p>
              <p className="text-xs text-foreground-muted">
                Tap another date above or add a block to start planning this day.
              </p>
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {selectedDayActiveBlocks.map((block) => {
              const supportsPomodoro = categorySupportsPomodoro(block.category);
              return (
                <li
                  key={`${block.id}-${selectedDate}`}
                  className={cn(
                    'flex items-start gap-3 px-4 py-3 transition-colors hover:bg-surface-inset/40',
                    block.completed && 'bg-surface-inset/25 opacity-70'
                  )}
                >
                  {onToggleBlockComplete ? (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={Boolean(block.completed)}
                      aria-label={`Mark "${block.title}" complete`}
                      onClick={() => onToggleBlockComplete(block.id)}
                      className={cn(
                        'mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors',
                        block.completed
                          ? 'border-success bg-success text-on-success'
                          : 'border-border-hover bg-surface-card text-transparent hover:border-primary'
                      )}
                    >
                      <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                    </button>
                  ) : (
                    <span
                      className={cn(
                        'mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full',
                        CATEGORY_DOT_CLASSES[block.category]
                      )}
                      aria-hidden="true"
                    />
                  )}

                  <button
                    type="button"
                    onClick={() => onEditBlock?.(block)}
                    className="min-w-0 flex-1 text-left focus-visible:outline-none"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          'h-2 w-2 shrink-0 rounded-full',
                          CATEGORY_DOT_CLASSES[block.category]
                        )}
                        aria-hidden="true"
                      />
                      <span
                        className={cn(
                          'text-sm font-semibold leading-snug text-foreground',
                          block.completed && 'line-through text-foreground-muted'
                        )}
                      >
                        {block.title}
                      </span>
                      {block.priority && (
                        <span
                          className={cn(
                            'rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none',
                            PRIORITY_BADGE_CLASSES[block.priority]
                          )}
                        >
                          {block.priority}
                        </span>
                      )}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-foreground-muted">
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        {formatMinutes24h(block.startMinutes)}–{formatMinutes24h(block.endMinutes)}
                      </span>
                      <span>{getCategoryLabel(block.category)}</span>
                      {block.pomodorosPlanned && block.pomodorosPlanned > 0 && (
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                          <Timer className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {block.pomodorosPlanned}×25m
                        </span>
                      )}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    {supportsPomodoro && !block.completed && (
                      <Link
                        href={buildPomodoroHandoffUrl({
                          title: block.title,
                          pomodoros: block.pomodorosPlanned,
                        })}
                        title="Start in Pomodoro"
                        aria-label={`Start Pomodoro for ${block.title}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-primary-tint-border bg-primary-tint/60 text-on-primary-tint transition-colors hover:bg-primary-tint"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      </Link>
                    )}
                    {onOpenReminder && (
                      <button
                        type="button"
                        onClick={() => onOpenReminder(block)}
                        aria-label={`Telegram reminder for ${block.title}`}
                        title={
                          block.telegramReminder.enabled
                            ? `Telegram alert ${block.telegramReminder.leadMinutes}m before`
                            : 'Add Telegram reminder'
                        }
                        className={cn(
                          'inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors',
                          block.telegramReminder.enabled
                            ? 'border-primary-tint-border bg-primary-tint/50 text-primary'
                            : 'border-border bg-surface-card text-foreground-muted hover:text-foreground'
                        )}
                      >
                        <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
