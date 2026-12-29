/**
 * Builds the iCalendar (RFC 5545) snapshot published for calendar subscriptions.
 *
 * Only open tasks with a date are included. Repeating tasks expand their next
 * occurrences across a rolling horizon so subscribed calendars can show future
 * events before Tasker materialises them.
 */

import {
  addDays,
  daysBetween,
  isValidISODate,
  zonedDateTimeToUtc,
} from '../domain/date';
import { isExhausted, nextOccurrence } from '../domain/recurrence';
import type { Project, Settings, Task } from '../domain/types';

export const FEED_HORIZON_DAYS = 60;

interface Occurrence {
  task: Task;
  date: string;
  endDate: string | null;
  uid: string;
}

function todayInZone(nowMs: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(nowMs));
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${pick('year')}-${pick('month')}-${pick('day')}`;
  } catch {
    const date = new Date(nowMs);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
}

function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;

  const parts: string[] = [];
  let current = '';
  let bytes = 0;
  let limit = 75;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > limit) {
      parts.push(current);
      current = '';
      bytes = 0;
      limit = 74;
    }
    current += char;
    bytes += size;
  }
  if (current) parts.push(current);
  return parts.join('\r\n ');
}

function formatUtc(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function formatDateValue(iso: string): string {
  return iso.replace(/-/g, '');
}

function shiftEnd(task: Task, startDate: string): string | null {
  if (!task.endDate) return null;
  const span = Math.max(0, daysBetween(task.date ?? startDate, task.endDate));
  return addDays(startDate, span);
}

function expandOccurrences(
  tasks: Task[],
  today: string,
  horizonEnd: string,
): Occurrence[] {
  const seriesCounts = new Map<string, number>();
  for (const task of tasks) {
    if (!task.seriesId) continue;
    seriesCounts.set(task.seriesId, (seriesCounts.get(task.seriesId) ?? 0) + 1);
  }

  const occurrences: Occurrence[] = [];
  const open = tasks.filter(
    (task) => !task.completed && typeof task.date === 'string' && isValidISODate(task.date),
  );

  for (const task of open) {
    const date = task.date as string;
    const recurring = Boolean(task.recurrence);
    const seriesId = task.seriesId ?? task.id;

    if (!recurring) {
      occurrences.push({ task, date, endDate: shiftEnd(task, date), uid: `${task.id}@tasker` });
      continue;
    }

    occurrences.push({
      task,
      date,
      endDate: shiftEnd(task, date),
      uid: `${seriesId}-${date.replace(/-/g, '')}@tasker`,
    });

    const rule = task.recurrence;
    if (!rule) continue;
    let cursor = date;
    let used = seriesCounts.get(seriesId) ?? 1;

    for (let step = 0; step < 10_000; step += 1) {
      const next = nextOccurrence(rule, cursor);
      if (isExhausted(rule, next, used)) break;
      cursor = next;
      used += 1;
      if (cursor > horizonEnd) break;
      if (cursor < today) continue;
      occurrences.push({
        task,
        date: cursor,
        endDate: shiftEnd(task, cursor),
        uid: `${seriesId}-${cursor.replace(/-/g, '')}@tasker`,
      });
    }
  }

  occurrences.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const timeA = a.task.allDay ? '' : (a.task.time ?? '');
    const timeB = b.task.allDay ? '' : (b.task.time ?? '');
    if (timeA !== timeB) return timeA < timeB ? -1 : 1;
    return a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0;
  });

  return occurrences;
}

function eventLines(
  occ: Occurrence,
  projectName: string | null,
  timeZone: string,
): string[] {
  const { task } = occ;
  const stamp = task.updatedAt || task.createdAt || Date.now();
  const lines: string[] = [
    'BEGIN:VEVENT',
    `UID:${occ.uid}`,
    `DTSTAMP:${formatUtc(stamp)}`,
    `LAST-MODIFIED:${formatUtc(stamp)}`,
    `SEQUENCE:${Math.max(0, Math.floor((stamp - 1577836800000) / 1000))}`,
  ];
  if (task.createdAt > 0) lines.push(`CREATED:${formatUtc(task.createdAt)}`);

  const allDay = task.allDay || !task.time;
  if (allDay) {
    const lastDay =
      occ.endDate && occ.endDate >= occ.date ? occ.endDate : occ.date;
    lines.push(`DTSTART;VALUE=DATE:${formatDateValue(occ.date)}`);
    lines.push(`DTEND;VALUE=DATE:${formatDateValue(addDays(lastDay, 1))}`);
  } else {
    const startMs = zonedDateTimeToUtc(occ.date, task.time as string, timeZone);
    let endMs: number;
    const endDate = occ.endDate ?? occ.date;
    if (task.endTime) {
      endMs = zonedDateTimeToUtc(endDate, task.endTime, timeZone);
      if (endMs <= startMs) endMs = startMs + 3_600_000;
    } else if (occ.endDate && occ.endDate > occ.date) {
      endMs = zonedDateTimeToUtc(occ.endDate, task.time as string, timeZone);
      if (endMs <= startMs) endMs = startMs + 3_600_000;
    } else {
      endMs = startMs + 3_600_000;
    }
    lines.push(`DTSTART:${formatUtc(startMs)}`);
    lines.push(`DTEND:${formatUtc(endMs)}`);
  }

  lines.push(`SUMMARY:${escapeText(task.title.trim() || 'Untitled task')}`);
  const description: string[] = [];
  if (task.notes.trim()) description.push(task.notes.trim());
  if (projectName) description.push(`Project: ${projectName}`);
  if (task.place) description.push(`Place: ${task.place}`);
  if (task.tags.length > 0) description.push(`Tags: ${task.tags.join(', ')}`);
  if (description.length > 0) {
    lines.push(`DESCRIPTION:${escapeText(description.join('\n'))}`);
  }
  if (task.place) lines.push(`LOCATION:${escapeText(task.place)}`);
  lines.push('STATUS:CONFIRMED');
  lines.push('TRANSP:TRANSPARENT');
  lines.push('END:VEVENT');
  return lines;
}

export function buildCalendarFeed(
  tasks: Task[],
  projects: Project[],
  settings: Settings,
  nowMs = Date.now(),
): string {
  const timeZone = settings.timezone;
  const today = todayInZone(nowMs, timeZone);
  const horizonEnd = addDays(today, FEED_HORIZON_DAYS);
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const occurrences = expandOccurrences(tasks, today, horizonEnd);

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tasker//Tasker Calendar Feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Tasker',
    'X-PUBLISHED-TTL:PT1H',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
  ];

  for (const occ of occurrences) {
    const projectName = occ.task.projectId
      ? (projectNames.get(occ.task.projectId) ?? null)
      : null;
    lines.push(...eventLines(occ, projectName, timeZone));
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}
