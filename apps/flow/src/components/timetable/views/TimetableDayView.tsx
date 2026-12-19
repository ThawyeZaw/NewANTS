'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Bell,
  Check,
  Clock,
  Lock,
  Moon,
  Play,
  Plus,
  Repeat,
  Timer,
} from 'lucide-react';
import { AntMascot, cn } from '@ants/ui';
import {
  DEFAULT_ZOOM_HOUR_HEIGHT,
  buildPomodoroHandoffUrl,
  categorySupportsPomodoro,
  computeDayAllocations,
  filterVisibleTimelineBlocks,
  formatDurationCompact,
  formatFullDateLabel,
  formatMinutes24h,
  getBlocksForDate,
  getCategoryLabel,
  layoutOverlappingBlocks,
  snapMinutes,
  summarizeOvernightSleep,
  type TimetableBlock,
  type TimetableHourHeight,
} from '../../../lib/timetable/engine';
import {
  CATEGORY_BLOCK_CLASSES,
  CATEGORY_DOT_CLASSES,
  PRIORITY_BADGE_CLASSES,
} from './timetableStyles';

export interface TimetableDayViewProps {
  date: string;
  todayIso: string;
  blocks: TimetableBlock[];
  showOvernightHours: boolean;
  nowMinutes: number;
  hourHeight?: TimetableHourHeight;
  onQuickAddSlot: (date: string, startMinutes: number, endMinutes?: number) => void;
  onEditBlock: (block: TimetableBlock) => void;
  onToggleBlockComplete: (blockId: string) => void;
  onOpenReminder: (block: TimetableBlock) => void;
  onToggleOvernight: () => void;
  onMoveBlock: (blockId: string, nextDate: string, nextStartMinutes: number) => void;
  onResizeBlock: (blockId: string, nextEndMinutes: number) => void;
  onWheelZoom?: (deltaPx: number) => void;
}

const TOUCH_TAP_MOVE_THRESHOLD = 8;
const TOUCH_TAP_SCROLL_THRESHOLD = 3;
const TOUCH_TAP_MAX_DURATION_MS = 500;

interface DayDragSession {
  mode: 'move' | 'resize' | 'create' | 'touch-tap-slot' | 'touch-tap-block';
  pointerId: number;
  pointerType: string;
  block?: TimetableBlock;
  originStartMinutes: number;
  originEndMinutes: number;
  grabOffsetMinutes: number;
  startX: number;
  startY: number;
  startScrollX: number;
  startScrollY: number;
  startedAt: number;
  activated: boolean;
  cancelled: boolean;
  previewStart: number;
  previewEnd: number;
}

export function TimetableDayView({
  date,
  todayIso,
  blocks,
  showOvernightHours,
  nowMinutes,
  hourHeight = DEFAULT_ZOOM_HOUR_HEIGHT,
  onQuickAddSlot,
  onEditBlock,
  onToggleBlockComplete,
  onOpenReminder,
  onToggleOvernight,
  onMoveBlock,
  onResizeBlock,
  onWheelZoom,
}: TimetableDayViewProps) {
  const startHour = showOvernightHours ? 0 : 6;
  const startMinutesOffset = startHour * 60;
  const totalVisibleHours = 24 - startHour;
  const totalHeightPx = totalVisibleHours * hourHeight;
  const pxPerMinute = hourHeight / 60;

  const hours = useMemo(
    () => Array.from({ length: totalVisibleHours }, (_, i) => startHour + i),
    [startHour, totalVisibleHours]
  );

  const fullDayBlocks = useMemo(() => getBlocksForDate(blocks, date), [blocks, date]);
  const visibleDayBlocks = useMemo(
    () => filterVisibleTimelineBlocks(fullDayBlocks, showOvernightHours),
    [fullDayBlocks, showOvernightHours]
  );
  const positionedBlocks = useMemo(
    () => layoutOverlappingBlocks(visibleDayBlocks, startMinutesOffset, 1440),
    [visibleDayBlocks, startMinutesOffset]
  );
  const summary = useMemo(() => computeDayAllocations(fullDayBlocks), [fullDayBlocks]);
  const overnightSleepSummary = useMemo(
    () => summarizeOvernightSleep(fullDayBlocks),
    [fullDayBlocks]
  );

  const columnRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DayDragSession | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    mode: 'move' | 'resize' | 'create';
    blockId?: string;
    startMinutes: number;
    endMinutes: number;
  } | null>(null);

  // Ctrl/Cmd + Wheel vertical zoom on desktop
  useEffect(() => {
    if (!onWheelZoom) return;
    const node = containerRef.current;
    if (!node) return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      onWheelZoom(event.deltaY < 0 ? 8 : -8);
    };
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  }, [onWheelZoom]);

  const resolveMinutesFromY = (clientY: number): number => {
    const col = columnRef.current;
    if (!col) return startMinutesOffset;
    const rect = col.getBoundingClientRect();
    const relY = Math.max(0, Math.min(rect.height, clientY - rect.top));
    return startMinutesOffset + relY / pxPerMinute;
  };

  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;

      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      const movedDist = Math.hypot(dx, dy);

      // Touch pointers NEVER hijack native vertical scrolling
      if (current.mode === 'touch-tap-slot' || current.mode === 'touch-tap-block') {
        const scrollDelta =
          Math.abs(window.scrollX - current.startScrollX) +
          Math.abs(window.scrollY - current.startScrollY);
        if (movedDist > TOUCH_TAP_MOVE_THRESHOLD || scrollDelta > TOUCH_TAP_SCROLL_THRESHOLD) {
          current.cancelled = true;
          dragRef.current = null;
        }
        return;
      }

      if (!current.activated && movedDist > 6) {
        current.activated = true;
      }
      if (!current.activated) return;

      const rawMin = resolveMinutesFromY(event.clientY);

      if (current.mode === 'move' && current.block) {
        const duration = Math.max(15, current.originEndMinutes - current.originStartMinutes);
        const snappedStart = snapMinutes(rawMin - current.grabOffsetMinutes, 15);
        const clampedStart = Math.max(0, Math.min(1440 - duration, snappedStart));
        current.previewStart = clampedStart;
        current.previewEnd = clampedStart + duration;
        setDragPreview({
          mode: 'move',
          blockId: current.block.id,
          startMinutes: clampedStart,
          endMinutes: clampedStart + duration,
        });
      } else if (current.mode === 'resize' && current.block) {
        const snappedEnd = snapMinutes(rawMin, 15);
        const clampedEnd = Math.max(current.originStartMinutes + 15, Math.min(1440, snappedEnd));
        current.previewEnd = clampedEnd;
        setDragPreview({
          mode: 'resize',
          blockId: current.block.id,
          startMinutes: current.originStartMinutes,
          endMinutes: clampedEnd,
        });
      } else if (current.mode === 'create') {
        const snappedCursor = snapMinutes(rawMin, 15);
        const s = Math.min(current.originStartMinutes, snappedCursor);
        const e = Math.max(current.originStartMinutes + 15, snappedCursor);
        current.previewStart = Math.max(0, s);
        current.previewEnd = Math.min(1440, Math.max(s + 15, e));
        setDragPreview({
          mode: 'create',
          startMinutes: current.previewStart,
          endMinutes: current.previewEnd,
        });
      }
    };

    const handleCancel = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      // Native touch scroll or system gesture took over — never fire quick-add modal!
      dragRef.current = null;
      setDragPreview(null);
    };

    const handleUp = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      dragRef.current = null;
      setDragPreview(null);

      if (current.cancelled) return;

      if (current.mode === 'touch-tap-slot' || current.mode === 'touch-tap-block') {
        const dx = event.clientX - current.startX;
        const dy = event.clientY - current.startY;
        const scrollDelta =
          Math.abs(window.scrollX - current.startScrollX) +
          Math.abs(window.scrollY - current.startScrollY);
        const elapsed = Date.now() - current.startedAt;
        if (
          Math.hypot(dx, dy) > TOUCH_TAP_MOVE_THRESHOLD ||
          scrollDelta > TOUCH_TAP_SCROLL_THRESHOLD ||
          elapsed > TOUCH_TAP_MAX_DURATION_MS
        ) {
          return;
        }
        if (current.mode === 'touch-tap-block' && current.block) {
          onEditBlock(current.block);
        } else if (current.mode === 'touch-tap-slot') {
          onQuickAddSlot(date, current.originStartMinutes, current.originEndMinutes);
        }
        return;
      }

      if (current.mode === 'move' && current.block) {
        if (current.activated) {
          onMoveBlock(current.block.id, date, current.previewStart);
        } else {
          onEditBlock(current.block);
        }
      } else if (current.mode === 'resize' && current.block) {
        if (current.activated) {
          onResizeBlock(current.block.id, current.previewEnd);
        } else {
          onEditBlock(current.block);
        }
      } else if (current.mode === 'create') {
        if (current.activated) {
          onQuickAddSlot(date, current.previewStart, current.previewEnd);
        } else {
          onQuickAddSlot(date, current.originStartMinutes, current.originStartMinutes + 45);
        }
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
    };
  }, [date, onEditBlock, onMoveBlock, onQuickAddSlot, onResizeBlock, pxPerMinute, startMinutesOffset]);

  const startBlockMove = (event: React.PointerEvent, block: TimetableBlock) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.stopPropagation();

    if (event.pointerType === 'touch') {
      dragRef.current = {
        mode: 'touch-tap-block',
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        block,
        originStartMinutes: block.startMinutes,
        originEndMinutes: block.endMinutes,
        grabOffsetMinutes: 0,
        startX: event.clientX,
        startY: event.clientY,
        startScrollX: window.scrollX,
        startScrollY: window.scrollY,
        startedAt: Date.now(),
        activated: false,
        cancelled: false,
        previewStart: block.startMinutes,
        previewEnd: block.endMinutes,
      };
      return;
    }

    const rawMin = resolveMinutesFromY(event.clientY);
    dragRef.current = {
      mode: 'move',
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      block,
      originStartMinutes: block.startMinutes,
      originEndMinutes: block.endMinutes,
      grabOffsetMinutes: Math.max(0, rawMin - block.startMinutes),
      startX: event.clientX,
      startY: event.clientY,
      startScrollX: window.scrollX,
      startScrollY: window.scrollY,
      startedAt: Date.now(),
      activated: false,
      cancelled: false,
      previewStart: block.startMinutes,
      previewEnd: block.endMinutes,
    };
  };

  const startBlockResize = (event: React.PointerEvent, block: TimetableBlock) => {
    if (event.pointerType === 'touch') return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.stopPropagation();
    dragRef.current = {
      mode: 'resize',
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      block,
      originStartMinutes: block.startMinutes,
      originEndMinutes: block.endMinutes,
      grabOffsetMinutes: 0,
      startX: event.clientX,
      startY: event.clientY,
      startScrollX: window.scrollX,
      startScrollY: window.scrollY,
      startedAt: Date.now(),
      activated: false,
      cancelled: false,
      previewStart: block.startMinutes,
      previewEnd: block.endMinutes,
    };
  };

  const startSlotCreate = (event: React.PointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const rawMin = resolveMinutesFromY(event.clientY);
    const snapped = Math.max(startMinutesOffset, Math.min(1425, snapMinutes(rawMin, 15)));

    if (event.pointerType === 'touch') {
      dragRef.current = {
        mode: 'touch-tap-slot',
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        originStartMinutes: snapped,
        originEndMinutes: Math.min(1440, snapped + 45),
        grabOffsetMinutes: 0,
        startX: event.clientX,
        startY: event.clientY,
        startScrollX: window.scrollX,
        startScrollY: window.scrollY,
        startedAt: Date.now(),
        activated: false,
        cancelled: false,
        previewStart: snapped,
        previewEnd: Math.min(1440, snapped + 45),
      };
      return;
    }

    dragRef.current = {
      mode: 'create',
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      originStartMinutes: snapped,
      originEndMinutes: Math.min(1440, snapped + 45),
      grabOffsetMinutes: 0,
      startX: event.clientX,
      startY: event.clientY,
      startScrollX: window.scrollX,
      startScrollY: window.scrollY,
      startedAt: Date.now(),
      activated: false,
      cancelled: false,
      previewStart: snapped,
      previewEnd: Math.min(1440, snapped + 45),
    };
  };

  const isToday = date === todayIso;
  const showNowLine = isToday && nowMinutes >= startMinutesOffset && nowMinutes <= 1440;
  const nowTopPx = (nowMinutes - startMinutesOffset) * pxPerMinute;
  const openMinutes = Math.max(0, 1440 - summary.totalMinutes);

  return (
    <div
      ref={containerRef}
      className="overflow-hidden rounded-2xl border border-border bg-surface-card shadow-[var(--shadow-tier-1)]"
    >
      {/* Clean Day Overview Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-card px-3.5 py-2.5 sm:px-4 sm:py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-bold text-foreground sm:text-base">
            {formatFullDateLabel(date)}
          </h2>
          {isToday && (
            <span className="rounded-full bg-primary-tint px-2 py-0.5 text-[11px] font-semibold text-on-primary-tint">
              Today
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-foreground-muted">
          <span className="rounded-md bg-surface-inset px-2 py-0.5 font-medium text-foreground">
            {fullDayBlocks.length} blocks
          </span>
          <span className="rounded-md bg-surface-inset px-2 py-0.5">
            {formatDurationCompact(summary.focusMinutes)} focus
          </span>
          <span className="rounded-md bg-surface-inset px-2 py-0.5">
            {openMinutes > 0 ? `${formatDurationCompact(openMinutes)} open` : '24h planned'}
          </span>
        </div>
      </div>

      {/* Collapsed Overnight Sleep Summary Strip */}
      {!showOvernightHours && (
        <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-inset/50 px-3.5 py-1.5 text-xs sm:px-4">
          <div className="flex items-center gap-2 text-foreground-muted">
            <Moon className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="font-medium text-foreground sm:hidden">
              00–06 Sleep folded
            </span>
            <span className="hidden sm:inline">
              <strong className="font-semibold text-foreground">Overnight sleep grouped</strong>
              {' · '}
              <span className="font-mono text-[11px] tabular-nums">
                00:00–06:00 collapsed
              </span>
              {' · '}
              <span className="font-mono text-[11px] tabular-nums">
                {overnightSleepSummary}
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleOvernight}
            className="shrink-0 rounded-md border border-border bg-surface-card px-2 py-0.5 text-[11px] font-semibold text-foreground transition-colors hover:border-border-hover hover:bg-surface-inset"
          >
            <span className="sm:hidden">Show 24h</span>
            <span className="hidden sm:inline">Expand 00–24h</span>
          </button>
        </div>
      )}

      {/* Full-Width Single-Day Proportional Time Grid (touch-pan-y for smooth scrolling) */}
      <div
        className="relative grid touch-pan-y grid-cols-[44px_minmax(0,1fr)] sm:grid-cols-[68px_minmax(0,1fr)]"
        style={{ height: `${totalHeightPx}px` }}
      >
        {/* Left Hour Gutter */}
        <div className="relative select-none border-r border-border-subtle bg-surface-card">
          {hours.map((hour) => {
            const topPx = (hour - startHour) * hourHeight;
            const overlapsNowBadge =
              showNowLine && Math.abs(hour * 60 - nowMinutes) <= 20;
            return (
              <div
                key={hour}
                style={{ top: `${topPx}px`, height: `${hourHeight}px` }}
                className="absolute inset-x-0"
              >
                <span
                  className={cn(
                    'absolute -top-2 right-1.5 font-mono text-[10px] font-medium tabular-nums text-foreground-subtle transition-opacity sm:right-2.5 sm:text-[11px]',
                    hour === startHour && 'top-0.5',
                    overlapsNowBadge && 'opacity-0'
                  )}
                >
                  <span className="sm:hidden">{String(hour).padStart(2, '0')}</span>
                  <span className="hidden sm:inline">{formatMinutes24h(hour * 60)}</span>
                </span>
              </div>
            );
          })}

          {showNowLine && (
            <span
              style={{ top: `${Math.max(4, nowTopPx - 9)}px` }}
              className="pointer-events-none absolute right-1 z-20 rounded bg-primary px-1 py-0.5 font-mono text-[9px] font-bold leading-none tabular-nums text-on-primary shadow-xs sm:right-1.5 sm:px-1.5 sm:text-[10px]"
            >
              {formatMinutes24h(nowMinutes)}
            </span>
          )}
        </div>

        {/* Single Day Interactive Column */}
        <div
          ref={columnRef}
          onPointerDown={startSlotCreate}
          className={cn(
            'relative cursor-pointer sm:cursor-crosshair',
            isToday ? 'bg-primary-tint/[0.08]' : 'bg-transparent'
          )}
        >
          {/* Horizontal Hour & Half-Hour Lines */}
          <div className="pointer-events-none absolute inset-0">
            {hours.map((hour) => {
              const topPx = (hour - startHour) * hourHeight;
              return (
                <React.Fragment key={hour}>
                  <div
                    style={{ top: `${topPx}px` }}
                    className="absolute inset-x-0 border-t border-border-subtle"
                  />
                  {hourHeight >= 52 && (
                    <div
                      style={{ top: `${topPx + hourHeight / 2}px` }}
                      className="absolute inset-x-0 border-t border-dashed border-border-subtle/55"
                    />
                  )}
                </React.Fragment>
              );
            })}
          </div>

          {/* Current-Time Indicator Line */}
          {showNowLine && (
            <div
              style={{ top: `${nowTopPx}px` }}
              className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
            >
              <span className="-ml-1.5 h-2.5 w-2.5 rounded-full bg-primary shadow-xs" />
              <div className="h-[2px] flex-1 bg-primary" />
            </div>
          )}

          {/* Drag-to-Create Preview Ghost (Desktop) */}
          {dragPreview && dragPreview.mode === 'create' && (
            <div
              style={{
                top: `${Math.max(0, (dragPreview.startMinutes - startMinutesOffset) * pxPerMinute)}px`,
                height: `${Math.max(20, (dragPreview.endMinutes - dragPreview.startMinutes) * pxPerMinute)}px`,
              }}
              className="pointer-events-none absolute inset-x-2 z-30 rounded-xl border-2 border-dashed border-primary bg-primary-tint/70 px-2.5 py-1 text-xs font-semibold text-on-primary-tint"
            >
              <div className="flex items-center gap-1.5 font-mono tabular-nums">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {formatMinutes24h(dragPreview.startMinutes)}–
                  {formatMinutes24h(dragPreview.endMinutes)}
                </span>
              </div>
            </div>
          )}

          {/* Move / Resize Live Drop Ghost */}
          {dragPreview && dragPreview.mode !== 'create' && (
            <div
              style={{
                top: `${Math.max(0, (dragPreview.startMinutes - startMinutesOffset) * pxPerMinute)}px`,
                height: `${Math.max(20, (dragPreview.endMinutes - dragPreview.startMinutes) * pxPerMinute)}px`,
              }}
              className="pointer-events-none absolute inset-x-2 z-30 rounded-xl border-2 border-primary bg-primary-tint/80 px-2.5 py-1 font-mono text-xs font-bold tabular-nums text-on-primary-tint shadow-[var(--shadow-tier-2)]"
            >
              {formatMinutes24h(dragPreview.startMinutes)}–
              {formatMinutes24h(dragPreview.endMinutes)}
            </div>
          )}

          {/* Empty State Overlay */}
          {positionedBlocks.length === 0 && (
            <div className="pointer-events-none absolute inset-x-4 top-10 z-10 flex justify-center">
              <div className="pointer-events-auto flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border bg-surface-card/95 px-5 py-4 text-center shadow-[var(--shadow-tier-1)]">
                <AntMascot
                  mood="curious"
                  app="flow"
                  propVariant="timer"
                  size={64}
                  interactive
                  ariaLabel=""
                />
                <p className="text-sm font-semibold text-foreground">
                  No blocks scheduled for {formatFullDateLabel(date)}
                </p>
                <p className="text-xs text-foreground-muted">
                  Tap any slot or add a block to plan this day.
                </p>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onQuickAddSlot(date, 9 * 60, 10 * 60)}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary hover:bg-primary-hover"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Block 09:00 – 10:00
                </button>
              </div>
            </div>
          )}

          {/* Positioned Proportional Day Blocks (Side-by-Side if Overlapping) */}
          {positionedBlocks.map(({ block, displayStart, displayEnd, colIndex, colCount }) => {
            const topPx = (displayStart - startMinutesOffset) * pxPerMinute;
            const heightPx = Math.max(22, (displayEnd - displayStart) * pxPerMinute);
            const isBeingDragged =
              dragPreview?.blockId === block.id && dragPreview.mode !== 'create';
            const supportsPomodoro = categorySupportsPomodoro(block.category);
            const isUltraCompact = heightPx < 34;
            const isCompact = heightPx >= 34 && heightPx < 58;
            const isTall = heightPx >= 86;
            const colWidthPct = 100 / colCount;
            const leftPct = colIndex * colWidthPct;

            return (
              <div
                key={block.id}
                role="button"
                tabIndex={0}
                aria-label={`${block.title}, ${formatMinutes24h(block.startMinutes)} to ${formatMinutes24h(block.endMinutes)}`}
                onPointerDown={(e) => startBlockMove(e, block)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onEditBlock(block);
                  }
                }}
                style={{
                  top: `${topPx + 1}px`,
                  height: `${Math.max(20, heightPx - 2)}px`,
                  left: `calc(${leftPct}% + 6px)`,
                  width: `calc(${colWidthPct}% - 12px)`,
                }}
                className={cn(
                  'group/blk absolute z-10 flex flex-col justify-between overflow-hidden rounded-[10px] border text-left transition-shadow select-none',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  CATEGORY_BLOCK_CLASSES[block.category],
                  block.completed && 'opacity-55',
                  isBeingDragged && 'opacity-35 ring-1 ring-primary',
                  isUltraCompact ? 'px-2 py-0.5' : 'px-2.5 py-1.5 sm:px-3'
                )}
              >
                <div className="flex min-w-0 items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={Boolean(block.completed)}
                      aria-label={`Mark "${block.title}" complete`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleBlockComplete(block.id);
                      }}
                      className={cn(
                        'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors',
                        block.completed
                          ? 'border-success bg-success text-on-success'
                          : 'border-current/40 bg-surface-card/75 text-transparent hover:border-primary'
                      )}
                    >
                      <Check className="h-2.5 w-2.5" strokeWidth={3} aria-hidden="true" />
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            CATEGORY_DOT_CLASSES[block.category]
                          )}
                          aria-hidden="true"
                        />
                        <p
                          className={cn(
                            'min-w-0 truncate font-semibold leading-tight',
                            isUltraCompact ? 'text-[11px]' : 'text-xs sm:text-sm',
                            block.completed && 'line-through'
                          )}
                        >
                          {block.title}
                        </p>
                        {block.priority && !isUltraCompact && (
                          <span
                            className={cn(
                              'hidden shrink-0 rounded border px-1 font-mono text-[10px] font-bold sm:inline',
                              PRIORITY_BADGE_CLASSES[block.priority]
                            )}
                          >
                            {block.priority}
                          </span>
                        )}
                      </div>

                      {!isUltraCompact && (
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] opacity-80">
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                            {formatMinutes24h(block.startMinutes)}–
                            {formatMinutes24h(block.endMinutes)}
                          </span>
                          <span className="hidden sm:inline">
                            {getCategoryLabel(block.category)}
                          </span>
                          {!isCompact && block.pomodorosPlanned && block.pomodorosPlanned > 0 && (
                            <span className="inline-flex items-center gap-0.5 font-mono tabular-nums">
                              <Timer className="h-3 w-3 shrink-0" aria-hidden="true" />
                              {block.pomodorosPlanned}×25m
                            </span>
                          )}
                          {!isCompact && block.recurrence !== 'none' && (
                            <span className="hidden items-center gap-0.5 capitalize sm:inline-flex">
                              <Repeat className="h-3 w-3" aria-hidden="true" />
                              {block.recurrence}
                            </span>
                          )}
                          {!isCompact && block.locked && (
                            <Lock className="hidden h-3 w-3 sm:inline" aria-hidden="true" />
                          )}
                        </div>
                      )}

                      {isTall && block.notes && (
                        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed opacity-80">
                          {block.notes}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Quick Inline Actions: Pomodoro Launch + Telegram Reminder */}
                  {!isUltraCompact && (
                    <div
                      className="flex shrink-0 items-center gap-1"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      {supportsPomodoro && !block.completed && (
                        <Link
                          href={buildPomodoroHandoffUrl({
                            title: block.title,
                            pomodoros: block.pomodorosPlanned,
                          })}
                          onClick={(e) => e.stopPropagation()}
                          title="Start in Pomodoro"
                          aria-label={`Start Pomodoro for ${block.title}`}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-current/25 bg-surface-card/85 px-1.5 text-[11px] font-semibold text-foreground transition-colors hover:border-primary hover:text-primary sm:px-2"
                        >
                          <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                          <span className="hidden sm:inline">Focus</span>
                        </Link>
                      )}

                      <button
                        type="button"
                        aria-label={`Configure Telegram reminder for ${block.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenReminder(block);
                        }}
                        className={cn(
                          'inline-flex h-6 items-center gap-1 rounded-md border px-1.5 font-mono text-[10px] font-semibold transition-colors',
                          block.telegramReminder.enabled
                            ? 'border-primary/40 bg-primary/15 text-primary'
                            : 'border-transparent opacity-60 hover:border-border hover:bg-surface-card hover:opacity-100'
                        )}
                      >
                        <Bell className="h-3 w-3" aria-hidden="true" />
                        {block.telegramReminder.enabled && (
                          <span className="hidden sm:inline">
                            {block.telegramReminder.leadMinutes === 0
                              ? '0m'
                              : `-${block.telegramReminder.leadMinutes}m`}
                          </span>
                        )}
                      </button>
                    </div>
                  )}
                </div>

                {/* Bottom Resize Drag Handle (Desktop) */}
                <div
                  aria-hidden="true"
                  onPointerDown={(e) => startBlockResize(e, block)}
                  className="absolute inset-x-0 bottom-0 hidden h-2 cursor-ns-resize items-center justify-center opacity-0 transition-opacity group-hover/blk:opacity-100 sm:flex"
                >
                  <span className="h-0.5 w-10 rounded-full bg-current opacity-50" />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
