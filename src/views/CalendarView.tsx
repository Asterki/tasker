/**
 * Calendar view — day, 3-day, week and month grids showing how work is
 * distributed across days, with a day panel for inspection and quick capture.
 *
 * Column tracks are always equal-width (`minmax(0, 1fr)`) and task chips
 * truncate with an ellipsis, so a busy day never widens its column.
 */

import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { FiChevronLeft, FiChevronRight } from 'react-icons/fi';
import type { Task } from '../domain/types';
import {
  addDays,
  addMonths,
  dateRange,
  endOfWeek,
  formatDate,
  formatDateShort,
  isToday,
  monthLabel,
  monthMatrix,
  spanDates,
  startOfWeek,
  todayISO,
  WEEKDAYS_SHORT,
  weekdayOf,
} from '../domain/date';
import { useTasker } from '../state/store';
import { useMediaQuery } from '../state/hooks';
import { BottomSheet } from '../components/BottomSheet';
import { QuickAdd } from '../components/QuickAdd';
import { TaskDetail } from '../components/TaskDetail';
import { TaskRow } from '../components/TaskRow';

type CalendarMode = 'day' | 'three' | 'week' | 'month';

const MODES: { key: CalendarMode; label: string; title: string }[] = [
  { key: 'day', label: '1D', title: 'Day view' },
  { key: 'three', label: '3D', title: '3-day view' },
  { key: 'week', label: 'Week', title: 'Week view' },
  { key: 'month', label: 'Month', title: 'Month view' },
];

const COLUMNS: Record<CalendarMode, number> = {
  day: 1,
  three: 3,
  week: 7,
  month: 7,
};

/** Maximum task chips per cell before collapsing into `+N more`. */
const CHIP_LIMIT: Record<CalendarMode, number> = {
  day: 14,
  three: 10,
  week: 6,
  month: 3,
};

interface CalendarEntry {
  task: Task;
  /** True on days after the task's start date. */
  continuation: boolean;
}

export function CalendarView() {
  const { tasks } = useTasker();
  const isDesktop = useMediaQuery('(min-width: 861px)');
  const [cursor, setCursor] = useState(todayISO());
  const [mode, setMode] = useState<CalendarMode>('month');
  const [selected, setSelected] = useState(todayISO());
  const [drawerDate, setDrawerDate] = useState<string | null>(null);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);
  const gesture = useRef({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startTime: 0,
    axis: null as 'x' | 'y' | null,
  });
  const suppressClick = useRef(false);
  const snapTimer = useRef<number | null>(null);
  const [drag, setDrag] = useState({ active: false, axis: null as 'x' | 'y' | null, x: 0, y: 0 });
  const [snap, setSnap] = useState<'prev' | 'center' | 'next' | null>(null);

  // A multi-day task occupies every day it spans.
  const byDate = useMemo(() => {
    const map = new Map<string, CalendarEntry[]>();
    for (const task of tasks) {
      for (const iso of spanDates(task.date, task.endDate)) {
        const bucket = map.get(iso) ?? [];
        bucket.push({ task, continuation: iso !== task.date });
        map.set(iso, bucket);
      }
    }
    for (const bucket of map.values()) {
      bucket.sort((a, b) => {
        if (a.task.allDay !== b.task.allDay) return a.task.allDay ? -1 : 1;
        if ((a.task.time ?? '') !== (b.task.time ?? '')) return (a.task.time ?? '') < (b.task.time ?? '') ? -1 : 1;
        if (a.continuation !== b.continuation) return a.continuation ? 1 : -1;
        return a.task.priority - b.task.priority;
      });
    }
    return map;
  }, [tasks]);

  const columns = COLUMNS[mode];

  function shiftAnchor(anchor: string, direction: -1 | 1): string {
    if (mode === 'month') return addMonths(anchor, direction);
    const step = mode === 'week' ? 7 : mode === 'three' ? 3 : 1;
    return addDays(anchor, direction * step);
  }

  function daysFor(anchor: string): string[] {
    switch (mode) {
      case 'day':
        return [anchor];
      case 'three':
        return dateRange(anchor, addDays(anchor, 2));
      case 'week':
        return dateRange(startOfWeek(anchor), endOfWeek(anchor));
      case 'month':
        return monthMatrix(anchor).flat();
    }
  }

  const panes = useMemo(() => {
    const makePane = (direction: -1 | 0 | 1) => {
      const anchor = direction === 0 ? cursor : shiftAnchor(cursor, direction);
      const days = daysFor(anchor);
      const headerDates = mode === 'month' ? monthMatrix(anchor)[0] : days.slice(0, columns);
      return {
        direction,
        anchor,
        days,
        headerDates,
        currentMonth: anchor.slice(0, 7),
      };
    };
    return [makePane(-1), makePane(0), makePane(1)];
  }, [cursor, mode, columns]);

  const currentPane = panes[1];
  const first = currentPane.days[0];
  const last = currentPane.days[currentPane.days.length - 1];
  const rangeLabel =
    mode === 'month'
      ? monthLabel(cursor)
      : mode === 'day'
        ? formatDate(cursor)
        : `${formatDateShort(first)} – ${formatDateShort(last)}`;

  function stopSlide() {
    if (snapTimer.current !== null) {
      window.clearTimeout(snapTimer.current);
      snapTimer.current = null;
    }
    setSnap(null);
    setDrag({ active: false, axis: null, x: 0, y: 0 });
  }

  function snapTo(target: 'prev' | 'center' | 'next') {
    if (snapTimer.current !== null) window.clearTimeout(snapTimer.current);
    setDrag({ active: false, axis: null, x: 0, y: 0 });
    setSnap(target);
    snapTimer.current = window.setTimeout(() => {
      snapTimer.current = null;
      if (target === 'next') shift(1);
      else if (target === 'prev') shift(-1);
      else setSnap(null);
    }, 220);
  }

  function shift(direction: -1 | 1) {
    stopSlide();
    if (mode === 'month') {
      setCursor(addMonths(cursor, direction));
      setSelected(addMonths(selected, direction));
      return;
    }
    const step = mode === 'week' ? 7 : mode === 'three' ? 3 : 1;
    setCursor(addDays(cursor, direction * step));
    setSelected(addDays(selected, direction * step));
  }

  function goToday() {
    stopSlide();
    setCursor(todayISO());
    setSelected(todayISO());
  }

  function changeMode(next: CalendarMode) {
    stopSlide();
    setMode(next);
    // Anchor the new range on the day the user is looking at.
    setCursor(selected);
  }

  /** Move one step finer (-1) or broader (+1) through 1D / 3D / Week / Month. */
  function zoomMode(step: -1 | 1) {
    const index = MODES.findIndex((item) => item.key === mode);
    const next = MODES[Math.min(MODES.length - 1, Math.max(0, index + step))];
    if (next && next.key !== mode) changeMode(next.key);
  }

  function onGridPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    suppressClick.current = false;
    gesture.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: Date.now(),
      axis: null,
    };
  }

  function onGridPointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (!active.active || event.pointerId !== active.pointerId) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (!active.axis) {
      if (Math.hypot(dx, dy) < 9) return;
      active.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (active.axis === 'x') {
      setDrag({ active: true, axis: 'x', x: dx, y: 0 });
    } else {
      setDrag({ active: true, axis: 'y', x: 0, y: dy });
    }
  }

  function finishGesture(event: PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const active = gesture.current;
    if (!active.active || event.pointerId !== active.pointerId) return;
    active.active = false;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    const elapsed = Math.max(1, Date.now() - active.startTime);
    const axis = active.axis;
    if (axis && !cancelled) {
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 80);
      if (axis === 'x') {
        const threshold = Math.max(44, event.currentTarget.clientWidth * 0.16);
        const shouldAdvance = Math.abs(dx) > threshold || Math.abs(dx) / elapsed > 0.5;
        snapTo(shouldAdvance ? (dx < 0 ? 'next' : 'prev') : 'center');
        return;
      }
      const threshold = Math.max(48, event.currentTarget.clientHeight * 0.1);
      if (Math.abs(dy) > threshold || Math.abs(dy) / elapsed > 0.5) {
        // Swipe up zooms into a finer view; swipe down zooms out.
        zoomMode(dy < 0 ? -1 : 1);
      }
    }
    setDrag({ active: false, axis: null, x: 0, y: 0 });
  }

  const drawerEntries = drawerDate ? byDate.get(drawerDate) ?? [] : [];
  const drawerTask = drawerTaskId ? tasks.find((task) => task.id === drawerTaskId) ?? null : null;

  function openDay(iso: string) {
    setSelected(iso);
    if (mode !== 'three') setCursor(iso);
    setDrawerDate(iso);
    setDrawerTaskId(null);
  }

  function closeDrawer() {
    setDrawerDate(null);
    setDrawerTaskId(null);
  }

  return (
    <section className="view">
      <header className="view__header">
        <div>
          <h1 className="view__title">Calendar</h1>
          <p className="view__subtitle">{rangeLabel}</p>
        </div>
        <div className="calendar__toolbar">
          <button type="button" className="button" onClick={() => shift(-1)} aria-label="Previous period">
            <FiChevronLeft aria-hidden="true" />
          </button>
          <button type="button" className="button" onClick={goToday}>
            Today
          </button>
          <button type="button" className="button" onClick={() => shift(1)} aria-label="Next period">
            <FiChevronRight aria-hidden="true" />
          </button>
          <div className="segmented" role="group" aria-label="Calendar view">
            {MODES.map((item) => (
              <button
                key={item.key}
                type="button"
                title={item.title}
                aria-pressed={mode === item.key}
                className={
                  mode === item.key ? 'segmented__item segmented__item--active' : 'segmented__item'
                }
                onClick={() => changeMode(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className={`calendar calendar--${mode}${drag.active || snap ? ' calendar--dragging' : ''}`}>
        <div
          className="calendar__viewport"
          onPointerDown={onGridPointerDown}
          onPointerMove={onGridPointerMove}
          onPointerUp={(event) => finishGesture(event, false)}
          onPointerCancel={(event) => finishGesture(event, true)}
          onClickCapture={(event) => {
            if (suppressClick.current) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          title="Drag sideways to slide between periods; swipe up or down to change view"
        >
          <div
            className="calendar__track"
            style={{
              transform:
                snap === 'prev'
                  ? 'translate3d(0%, 0, 0)'
                  : snap === 'next'
                    ? 'translate3d(-66.666667%, 0, 0)'
                    : `translate3d(calc(-33.333333% + ${drag.x}px), ${drag.y * 0.18}px, 0)`,
              transition: snap ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
            }}
          >
            {panes.map((pane) => {
              const activePane = pane.direction === 0;
              return (
                <div
                  key={`${pane.direction}-${pane.anchor}-${mode}`}
                  className={`calendar__pane${activePane ? ' calendar__pane--active' : ''}`}
                  aria-hidden={!activePane}
                >
                  <div className="calendar__weekdays">
                    {pane.headerDates.map((iso) => (
                      <span key={iso} className="calendar__weekday">
                        {mode === 'month' || mode === 'week'
                          ? WEEKDAYS_SHORT[weekdayOf(iso)].slice(0, 3)
                          : WEEKDAYS_SHORT[weekdayOf(iso)]}
                      </span>
                    ))}
                  </div>

                  <div className="calendar__grid">
                    {pane.days.map((iso) => {
                      const entries = byDate.get(iso) ?? [];
                      const outside = mode === 'month' && iso.slice(0, 7) !== pane.currentMonth;
                      const openCount = entries.filter((entry) => !entry.task.completed).length;
                      const limit = CHIP_LIMIT[mode];
                      return (
                        <button
                          type="button"
                          key={iso}
                          tabIndex={activePane ? undefined : -1}
                          className={[
                            'calendar__cell',
                            outside ? 'calendar__cell--outside' : '',
                            isToday(iso) ? 'calendar__cell--today' : '',
                            selected === iso ? 'calendar__cell--selected' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          title={`${formatDate(iso)} · ${entries.length} task${entries.length === 1 ? '' : 's'} (${openCount} open)`}
                          aria-haspopup="dialog"
                          onClick={() => openDay(iso)}
                        >
                          <span className="calendar__date">{Number(iso.slice(8, 10))}</span>
                          <span className="calendar__items">
                            {entries.slice(0, limit).map((entry) => {
                              const time =
                                !entry.task.allDay && entry.task.time && !entry.continuation
                                  ? entry.task.time
                                  : '';
                              return (
                                <span
                                  key={`${entry.task.id}-${iso}`}
                                  title={`${time}${entry.task.title}`}
                                  className={[
                                    'calendar__item',
                                    `calendar__item--p${entry.task.priority}`,
                                    entry.task.completed ? 'calendar__item--done' : '',
                                    entry.continuation ? 'calendar__item--span' : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' ')}
                                >
                                  {time && <span className="calendar__item-time">{time}</span>}
                                  <span className="calendar__item-title">{entry.task.title}</span>
                                </span>
                              );
                            })}
                            {entries.length > limit && (
                              <span className="calendar__more">
                                <span className="calendar__more-count">+{entries.length - limit}</span>
                                <span className="calendar__more-label"> more</span>
                              </span>
                            )}
                          </span>
                          {entries.length > 0 && (
                            <span
                              className="calendar__badge"
                              aria-label={`${openCount} open of ${entries.length}`}
                            >
                              {entries.length}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <BottomSheet
        open={drawerDate !== null}
        title={drawerTask ? 'Task details' : drawerDate ? formatDate(drawerDate) : ''}
        onClose={closeDrawer}
        onBack={drawerTask ? () => setDrawerTaskId(null) : undefined}
        variant={isDesktop ? 'side' : 'bottom'}
      >
        {drawerTask ? (
          <TaskDetail
            task={drawerTask}
            onClose={() => setDrawerTaskId(null)}
            onOpenTask={(task) => setDrawerTaskId(task.id)}
          />
        ) : (
          drawerDate && (
            <div className="calendar-day-drawer">
              <header className="group__header">
                <span className="group__title">{formatDate(drawerDate)}</span>
                <span className="group__count">{drawerEntries.length}</span>
              </header>

              <QuickAdd
                defaultDate={drawerDate}
                compact
                placeholder={`Add a task on ${formatDate(drawerDate)}…`}
              />

              {drawerEntries.length === 0 ? (
                <p className="muted">No tasks scheduled for this day.</p>
              ) : (
                <ul className="task-list">
                  {drawerEntries.map((entry) => (
                    <TaskRow
                      key={`${entry.task.id}-${drawerDate}`}
                      task={entry.task}
                      onOpen={(task) => setDrawerTaskId(task.id)}
                      continuation={entry.continuation}
                    />
                  ))}
                </ul>
              )}
            </div>
          )
        )}
      </BottomSheet>
    </section>
  );
}
