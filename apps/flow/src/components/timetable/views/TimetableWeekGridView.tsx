'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Check,
  Clock,
  Lock,
  Moon,
  Plus,
  Repeat,
  Timer,
} from 'lucide-react';
import { cn } from '@ants/ui';
import {
  DEFAULT_ZOOM_HOUR_HEIGHT,
  filterVisibleTimelineBlocks,
  formatDayNumber,
  formatFullDateLabel,
  formatMinutes24h,
  formatShortWeekday,
  getBlocksForDate,
  layoutOverlappingBlocks,
  snapMinutes,
  summarizeOvernightSleep,
  type TimetableBlock,
  type TimetableHourHeight,
} from '../../../lib/timetable/engine';
import { CATEGORY_BLOCK_CLASSES, CATEGORY_DOT_CLASSES } from './timetableStyles';

export interface TimetableWeekGridViewProps {
  weekDates: string[];
  todayIso: string;
  selectedDate: string;
  blocks: TimetableBlock[];
  showOvernightHours: boolean;
  nowMinutes: number;
  hourHeight?: TimetableHourHeight;
  onSelectDate: (iso: string) => void;
  onQuickAddSlot: (date: string, startMinutes: number, endMinutes?: number) => void;
  onEditBlock: (block: TimetableBlock) => void;
  onOpenReminder: (block: TimetableBlock) => void;
  onMoveBlock: (blockId: string, nextDate: string, nextStartMinutes: number) => void;
  onResizeBlock: (blockId: string, nextEndMinutes: number) => void;
  onToggleOvernight: () => void;
  onSwitchToDay?: (date?: string) => void;
  onWheelZoom?: (deltaPx: number) => void;
}

const TOUCH_TAP_MOVE_THRESHOLD = 8;
const TOUCH_TAP_SCROLL_THRESHOLD = 3;
const TOUCH_TAP_MAX_DURATION_MS = 500;

interface DragSession {
  mode: 'move' | 'resize' | 'create' | 'touch-tap-slot' | 'touch-tap-block';
  pointerId: number;
  pointerType: string;
  block?: TimetableBlock;
  originDate: string;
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
  previewDate: string;
  previewStart: number;
  previewEnd: number;
}

export function TimetableWeekGridView({
  weekDates,
  todayIso,
  selectedDate,
  blocks,
  showOvernightHours,
  nowMinutes,
  hourHeight = DEFAULT_ZOOM_HOUR_HEIGHT,
  onSelectDate,
  onQuickAddSlot,
  onEditBlock,
  onOpenReminder,
  onMoveBlock,
  onResizeBlock,
  onToggleOvernight,
  onSwitchToDay,
  onWheelZoom,
}: TimetableWeekGridViewProps) {
  const startHour = showOvernightHours ? 0 : 6;
  const startMinutesOffset = startHour * 60;
  const totalVisibleHours = 24 - startHour;
  const totalHeightPx = totalVisibleHours * hourHeight;
  const pxPerMinute = hourHeight / 60;

  const hours = useMemo(
    () => Array.from({ length: totalVisibleHours }, (_, i) => startHour + i),
    [startHour, totalVisibleHours]
  );

  const dayColumnsRef = useRef<HTMLDivElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    mode: 'move' | 'resize' | 'create';
    blockId?: string;
    date: string;
    startMinutes: number;
    endMinutes: number;
  } | null>(null);

  const visibleBlocks = useMemo(
    () => filterVisibleTimelineBlocks(blocks, showOvernightHours),
    [blocks, showOvernightHours]
  );

  const overnightSleepSummary = useMemo(
    () => summarizeOvernightSleep(blocks),
    [blocks]
  );

  const blocksByDay = useMemo(() => {
    const map = new Map<string, TimetableBlock[]>();
    for (const iso of weekDates) {
      map.set(iso, getBlocksForDate(visibleBlocks, iso));
    }
    return map;
  }, [visibleBlocks, weekDates]);

  const positionedByDay = useMemo(() => {
    const map = new Map<string, ReturnType<typeof layoutOverlappingBlocks>>();
    for (const iso of weekDates) {
      map.set(
        iso,
        layoutOverlappingBlocks(blocksByDay.get(iso) ?? [], startMinutesOffset, 1440)
      );
    }
    return map;
  }, [blocksByDay, weekDates, startMinutesOffset]);

  // Ctrl/Cmd + Wheel smooth vertical zoom on desktop
  useEffect(() => {
    if (!onWheelZoom) return;
    const node = gridContainerRef.current;
    if (!node) return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const deltaPx = event.deltaY < 0 ? 8 : -8;
      onWheelZoom(deltaPx);
    };
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  }, [onWheelZoom]);

  const resolveMinutesFromY = (clientY: number): number => {
    const container = dayColumnsRef.current;
    if (!container) return startMinutesOffset;
    const rect = container.getBoundingClientRect();
    const relY = Math.max(0, Math.min(rect.height, clientY - rect.top));
    return startMinutesOffset + relY / pxPerMinute;
  };

  const resolveDateFromX = (clientX: number, fallbackDate: string): string => {
    const container = dayColumnsRef.current;
    if (!container) return fallbackDate;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return fallbackDate;
    const colWidth = rect.width / weekDates.length;
    const idx = Math.floor((clientX - rect.left) / colWidth);
    const clampedIdx = Math.max(0, Math.min(weekDates.length - 1, idx));
    return weekDates[clampedIdx] ?? fallbackDate;
  };

  // Global pointer tracking for desktop drag-to-move/resize/create and scroll-safe mobile taps
  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;

      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      const movedDist = Math.hypot(dx, dy);

      // Touch pointers NEVER hijack scroll into drag-to-create/move: cancel tap as soon as scroll/swipe begins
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
        const nextDate = resolveDateFromX(event.clientX, current.originDate);
        const snappedStart = snapMinutes(rawMin - current.grabOffsetMinutes, 15);
        const clampedStart = Math.max(0, Math.min(1440 - duration, snappedStart));
        current.previewDate = nextDate;
        current.previewStart = clampedStart;
        current.previewEnd = clampedStart + duration;
        setDragPreview({
          mode: 'move',
          blockId: current.block.id,
          date: nextDate,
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
          date: current.originDate,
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
          date: current.originDate,
          startMinutes: current.previewStart,
          endMinutes: current.previewEnd,
        });
      }
    };

    const handleCancel = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      // Browser took over the gesture (e.g., native touch scroll) — abort cleanly without opening any modal!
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
          onQuickAddSlot(current.originDate, current.originStartMinutes, current.originEndMinutes);
        }
        return;
      }

      if (current.mode === 'move' && current.block) {
        if (current.activated) {
          onMoveBlock(current.block.id, current.previewDate, current.previewStart);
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
          onQuickAddSlot(current.originDate, current.previewStart, current.previewEnd);
        } else {
          onQuickAddSlot(current.originDate, current.originStartMinutes, current.originStartMinutes + 45);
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
  }, [onEditBlock, onMoveBlock, onQuickAddSlot, onResizeBlock, pxPerMinute, startMinutesOffset, weekDates]);

  const startBlockMove = (event: React.PointerEvent, block: TimetableBlock) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.stopPropagation();

    if (event.pointerType === 'touch') {
      dragRef.current = {
        mode: 'touch-tap-block',
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        block,
        originDate: block.date,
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
        previewDate: block.date,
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
      originDate: block.date,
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
      previewDate: block.date,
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
      originDate: block.date,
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
      previewDate: block.date,
      previewStart: block.startMinutes,
      previewEnd: block.endMinutes,
    };
  };

  const startSlotCreate = (event: React.PointerEvent, date: string) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const rawMin = resolveMinutesFromY(event.clientY);
    const snapped = Math.max(startMinutesOffset, Math.min(1425, snapMinutes(rawMin, 15)));

    if (event.pointerType === 'touch') {
      dragRef.current = {
        mode: 'touch-tap-slot',
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        originDate: date,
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
        previewDate: date,
        previewStart: snapped,
        previewEnd: Math.min(1440, snapped + 45),
      };
      return;
    }

    dragRef.current = {
      mode: 'create',
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      originDate: date,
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
      previewDate: date,
      previewStart: snapped,
      previewEnd: Math.min(1440, snapped + 45),
    };
  };

  const todayInWeek = weekDates.includes(todayIso);
  const showNowLine = todayInWeek && nowMinutes >= startMinutesOffset && nowMinutes <= 1440;
  const nowTopPx = (nowMinutes - startMinutesOffset) * pxPerMinute;

  return (
    <div
      ref={gridContainerRef}
      className="overflow-hidden rounded-2xl border border-border bg-surface-card shadow-[var(--shadow-tier-1)]"
    >
      {/* Clean Contextual Strip — zero partial text on mobile */}
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-surface-inset/45 px-3 py-1.5 text-xs text-foreground-muted sm:px-3.5">
        <span className="sm:hidden font-medium text-foreground">
          {formatFullDateLabel(selectedDate)}
        </span>
        <span className="hidden sm:inline text-[11px]">
          Drag empty slot to create · drag blocks to reschedule · drag bottom edge to resize
        </span>
        {onSwitchToDay && (
          <button
            type="button"
            onClick={() => onSwitchToDay(selectedDate)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-semibold text-primary hover:bg-primary-tint/50"
          >
            <span>Day view</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Full 7-Day Viewport-Fit Grid (zero horizontal scrolling or clipping on mobile) */}
      <div className="w-full touch-pan-y">
        {/* Sticky 7-Day Header Row */}
        <div className="grid grid-cols-[36px_repeat(7,minmax(0,1fr))] border-b border-border bg-surface-card sm:grid-cols-[56px_repeat(7,minmax(0,1fr))]">
          <div className="flex items-center justify-center border-r border-border-subtle py-2 font-mono text-[10px] font-semibold text-foreground-subtle">
            24h
          </div>
          {weekDates.map((iso) => {
            const isToday = iso === todayIso;
            const isSelected = iso === selectedDate;
            const shortDay = formatShortWeekday(iso);
            const mobileDayInitial = shortDay.slice(0, 1);
            const dayNum = formatDayNumber(iso);
            return (
              <button
                key={iso}
                type="button"
                aria-label={`${formatFullDateLabel(iso)}${isToday ? ' (Today)' : ''}`}
                aria-pressed={isSelected}
                onClick={() => {
                  if (isSelected && onSwitchToDay) {
                    onSwitchToDay(iso);
                  } else {
                    onSelectDate(iso);
                  }
                }}
                className={cn(
                  'flex flex-col items-center justify-center gap-0.5 border-r border-border-subtle py-2 transition-colors last:border-r-0 sm:flex-row sm:gap-1.5 sm:px-1.5 sm:py-2.5',
                  isSelected && !isToday
                    ? 'bg-surface-inset/70'
                    : isToday
                      ? 'bg-primary-tint/35'
                      : 'hover:bg-surface-inset/40'
                )}
              >
                <span
                  className={cn(
                    'text-[10px] font-semibold uppercase tracking-wide sm:text-xs sm:normal-case sm:tracking-normal',
                    isToday ? 'text-primary' : 'text-foreground-muted'
                  )}
                >
                  <span className="sm:hidden">{mobileDayInitial}</span>
                  <span className="hidden sm:inline">{shortDay}</span>
                </span>
                <span
                  className={cn(
                    'inline-flex h-6 w-6 items-center justify-center rounded-full font-mono text-xs font-bold tabular-nums sm:h-6 sm:w-auto sm:px-1.5',
                    isToday
                      ? 'bg-primary text-on-primary'
                      : isSelected
                        ? 'bg-foreground/10 text-foreground'
                        : 'text-foreground'
                  )}
                >
                  {dayNum}
                </span>
              </button>
            );
          })}
        </div>

        {/* Collapsed 00:00–06:00 Overnight Sleep Summary Strip */}
        {!showOvernightHours && (
          <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-inset/50 px-3 py-1.5 text-xs sm:px-3.5">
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

        {/* Main 7-Column Time Grid */}
        <div
          className="relative grid grid-cols-[36px_repeat(7,minmax(0,1fr))] sm:grid-cols-[56px_repeat(7,minmax(0,1fr))]"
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
                      'absolute -top-2 right-1 font-mono text-[10px] font-medium tabular-nums text-foreground-subtle transition-opacity sm:right-2 sm:text-[11px]',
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
                className="pointer-events-none absolute right-0.5 z-20 rounded bg-primary px-1 py-0.5 font-mono text-[9px] font-bold leading-none tabular-nums text-on-primary shadow-xs sm:right-1 sm:px-1.5 sm:text-[10px]"
              >
                {formatMinutes24h(nowMinutes)}
              </span>
            )}
          </div>

          {/* 7 Day Columns Wrapper */}
          <div
            ref={dayColumnsRef}
            className="relative col-span-7 grid grid-cols-7"
          >
            {/* Horizontal Hour & Half-Hour Grid Lines */}
            <div className="pointer-events-none absolute inset-0">
              {hours.map((hour) => {
                const topPx = (hour - startHour) * hourHeight;
                return (
                  <React.Fragment key={hour}>
                    <div
                      style={{ top: `${topPx}px` }}
                      className="absolute inset-x-0 border-t border-border-subtle"
                    />
                    {hourHeight >= 56 && (
                      <div
                        style={{ top: `${topPx + hourHeight / 2}px` }}
                        className="absolute inset-x-0 border-t border-dashed border-border-subtle/55"
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {weekDates.map((iso) => {
              const positionedBlocks = positionedByDay.get(iso) ?? [];
              const isToday = iso === todayIso;
              const isSelected = iso === selectedDate;

              return (
                <div
                  key={iso}
                  onPointerDown={(e) => startSlotCreate(e, iso)}
                  className={cn(
                    'relative cursor-pointer border-r border-border-subtle last:border-r-0 sm:cursor-crosshair',
                    isToday
                      ? 'bg-primary-tint/[0.14]'
                      : isSelected
                        ? 'bg-surface-inset/25'
                        : 'bg-transparent'
                  )}
                >
                  {/* Current-Time Indicator Line on Today's Column */}
                  {isToday && showNowLine && (
                    <div
                      style={{ top: `${nowTopPx}px` }}
                      className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
                    >
                      <span className="-ml-1 h-2 w-2 rounded-full bg-primary shadow-xs sm:-ml-1.5 sm:h-2.5 sm:w-2.5" />
                      <div className="h-[2px] flex-1 bg-primary" />
                    </div>
                  )}

                  {/* Live Drag-to-Create Preview Ghost (Desktop) */}
                  {dragPreview &&
                    dragPreview.mode === 'create' &&
                    dragPreview.date === iso && (
                      <div
                        style={{
                          top: `${Math.max(0, (dragPreview.startMinutes - startMinutesOffset) * pxPerMinute)}px`,
                          height: `${Math.max(16, (dragPreview.endMinutes - dragPreview.startMinutes) * pxPerMinute)}px`,
                        }}
                        className="pointer-events-none absolute inset-x-1 z-30 rounded-lg border-2 border-dashed border-primary bg-primary-tint/70 px-1.5 py-0.5 text-[10px] font-semibold text-on-primary-tint"
                      >
                        <div className="flex items-center gap-1 font-mono tabular-nums">
                          <Plus className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span>
                            {formatMinutes24h(dragPreview.startMinutes)}–
                            {formatMinutes24h(dragPreview.endMinutes)}
                          </span>
                        </div>
                      </div>
                    )}

                  {/* Scheduled Time Blocks (side-by-side layout when overlapping) */}
                  {positionedBlocks.map(({ block, displayStart, displayEnd, colIndex, colCount }) => {
                    const topPx = (displayStart - startMinutesOffset) * pxPerMinute;
                    const heightPx = Math.max(16, (displayEnd - displayStart) * pxPerMinute);
                    const isBeingDragged =
                      dragPreview?.blockId === block.id && dragPreview.mode !== 'create';
                    const isCompactDesktop = heightPx < 36;
                    const isMediumDesktop = heightPx >= 36 && heightPx < 64;
                    const isTallDesktop = heightPx >= 64;
                    const colWidthPct = 100 / colCount;
                    const leftPct = colIndex * colWidthPct;

                    return (
                      <div
                        key={`${block.id}-${iso}`}
                        role="button"
                        tabIndex={0}
                        aria-label={`${block.title}, ${formatMinutes24h(block.startMinutes)} to ${formatMinutes24h(block.endMinutes)}`}
                        title={`${block.title} (${formatMinutes24h(block.startMinutes)}–${formatMinutes24h(block.endMinutes)})`}
                        onPointerDown={(e) => startBlockMove(e, block)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onEditBlock(block);
                          }
                        }}
                        style={{
                          top: `${topPx + 1}px`,
                          height: `${Math.max(14, heightPx - 2)}px`,
                          left: `calc(${leftPct}% + 2px)`,
                          width: `calc(${colWidthPct}% - 4px)`,
                        }}
                        className={cn(
                          'group/blk absolute z-10 flex flex-col justify-between overflow-hidden rounded-[6px] border text-left transition-shadow select-none sm:rounded-[8px]',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          CATEGORY_BLOCK_CLASSES[block.category],
                          block.completed && 'opacity-55',
                          isBeingDragged && 'opacity-35 ring-1 ring-primary'
                        )}
                      >
                        {/* MOBILE (<640px): Zero-partial-text proportional color block with crisp iconography */}
                        <div className="flex h-full flex-col items-center justify-center gap-0.5 px-0.5 py-0.5 sm:hidden">
                          <div className="flex items-center justify-center gap-0.5">
                            <span
                              className={cn(
                                'h-1.5 w-1.5 shrink-0 rounded-full',
                                CATEGORY_DOT_CLASSES[block.category]
                              )}
                              aria-hidden="true"
                            />
                            {block.completed && (
                              <Check className="h-2.5 w-2.5 shrink-0 text-success" aria-hidden="true" />
                            )}
                            {!block.completed && block.telegramReminder.enabled && heightPx >= 24 && (
                              <Bell className="h-2.5 w-2.5 shrink-0 opacity-85" aria-hidden="true" />
                            )}
                          </div>
                          {heightPx >= 34 && (
                            <span className="font-mono text-[9px] font-bold leading-none tabular-nums opacity-85">
                              {String(Math.floor(block.startMinutes / 60)).padStart(2, '0')}h
                            </span>
                          )}
                          {heightPx >= 54 && block.priority && (
                            <span className="font-mono text-[8px] font-bold leading-none opacity-75">
                              {block.priority}
                            </span>
                          )}
                        </div>

                        {/* TABLET & DESKTOP (sm+): Rich text & controls */}
                        <div className="hidden h-full flex-col justify-between px-1.5 py-1 sm:flex">
                          <div className="flex min-w-0 items-start justify-between gap-1">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1">
                                <span
                                  className={cn(
                                    'h-1.5 w-1.5 shrink-0 rounded-full',
                                    CATEGORY_DOT_CLASSES[block.category]
                                  )}
                                  aria-hidden="true"
                                />
                                <p
                                  className={cn(
                                    'truncate font-semibold leading-tight',
                                    isCompactDesktop ? 'text-[10px]' : 'text-[11px]',
                                    block.completed && 'line-through'
                                  )}
                                >
                                  {block.title}
                                </p>
                              </div>

                              {(isMediumDesktop || isTallDesktop) && (
                                <p className="mt-0.5 flex items-center gap-1 font-mono text-[10px] tabular-nums opacity-75">
                                  <Clock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                                  <span className="truncate">
                                    {formatMinutes24h(block.startMinutes)}–
                                    {formatMinutes24h(block.endMinutes)}
                                  </span>
                                </p>
                              )}
                            </div>

                            {/* Quick Bell Reminder Toggle */}
                            {!isCompactDesktop && (
                              <button
                                type="button"
                                aria-label={
                                  block.telegramReminder.enabled
                                    ? `Edit Telegram reminder for ${block.title}`
                                    : `Add Telegram reminder for ${block.title}`
                                }
                                title={
                                  block.telegramReminder.enabled
                                    ? `Telegram alert ${block.telegramReminder.leadMinutes}m before`
                                    : 'Add Telegram reminder'
                                }
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenReminder(block);
                                }}
                                className={cn(
                                  'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors',
                                  block.telegramReminder.enabled
                                    ? 'bg-primary/15 text-primary'
                                    : 'opacity-0 hover:bg-surface-inset group-hover/blk:opacity-100'
                                )}
                              >
                                <Bell className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>

                          {/* Rich Bottom Metadata for Tall Blocks */}
                          {isTallDesktop && (
                            <div className="mt-auto flex flex-wrap items-center gap-1 pt-1 text-[10px] opacity-80">
                              {block.priority && (
                                <span className="rounded bg-surface-card/75 px-1 font-mono font-bold text-foreground">
                                  {block.priority}
                                </span>
                              )}
                              {block.pomodorosPlanned && block.pomodorosPlanned > 0 && (
                                <span className="inline-flex items-center gap-0.5 font-mono tabular-nums">
                                  <Timer className="h-2.5 w-2.5" aria-hidden="true" />
                                  {block.pomodorosPlanned}×25m
                                </span>
                              )}
                              {block.recurrence !== 'none' && (
                                <Repeat className="h-2.5 w-2.5" aria-hidden="true" />
                              )}
                              {block.locked && (
                                <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                              )}
                            </div>
                          )}
                        </div>

                        {/* Bottom Resize Drag Handle (Desktop) */}
                        <div
                          aria-hidden="true"
                          onPointerDown={(e) => startBlockResize(e, block)}
                          className="absolute inset-x-0 bottom-0 hidden h-2 cursor-ns-resize items-center justify-center opacity-0 transition-opacity group-hover/blk:opacity-100 sm:flex"
                        >
                          <span className="h-0.5 w-7 rounded-full bg-current opacity-50" />
                        </div>
                      </div>
                    );
                  })}

                  {/* Move / Resize Live Drop Ghost */}
                  {dragPreview &&
                    dragPreview.mode !== 'create' &&
                    dragPreview.date === iso && (
                      <div
                        style={{
                          top: `${Math.max(0, (dragPreview.startMinutes - startMinutesOffset) * pxPerMinute)}px`,
                          height: `${Math.max(16, (dragPreview.endMinutes - dragPreview.startMinutes) * pxPerMinute)}px`,
                        }}
                        className="pointer-events-none absolute inset-x-1 z-30 rounded-lg border-2 border-primary bg-primary-tint/80 px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums text-on-primary-tint shadow-[var(--shadow-tier-2)]"
                      >
                        {formatMinutes24h(dragPreview.startMinutes)}–
                        {formatMinutes24h(dragPreview.endMinutes)}
                      </div>
                    )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
