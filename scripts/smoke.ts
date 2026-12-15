/**
 * Assertion smoke checks for Tasker's pure domain and sync helpers.
 *
 * Run with `pnpm smoke` (tsx). No test framework: these assertions guard the
 * parser, recurrence/date rules, progress maths and sync crypto round-trip.
 */

import assert from 'node:assert/strict';

import { parseTaskInput, type ParseContext } from '../src/domain/parser';
import {
  addDays,
  addMonths,
  addYears,
  daysBetween,
  endOfWeek,
  formatTime,
  fromISODate,
  isValidISODate,
  parseTimeToken,
  spanDates,
  startOfWeek,
  timeToMinutes,
  toISODate,
  todayISO,
  weekdayOf,
  zonedDateTimeToUtc,
} from '../src/domain/date';
import {
  createRecurrence,
  describeRecurrence,
  isExhausted,
  nextOccurrence,
} from '../src/domain/recurrence';
import {
  EMPTY_PROGRESS,
  applyCompletion,
  currentStreak,
  levelForXp,
  mergeProgress,
  newlyUnlocked,
  nextCombo,
  previewGain,
  revertCompletion,
  xpForTask,
} from '../src/domain/progress';
import { compareHlc, epochHlc, formatHlc, HlcClock, parseHlc } from '../src/sync/hlc';
import { decryptPayload, deriveKeys, encryptPayload } from '../src/sync/crypto';
import type { Category, Place, Priority, Project, RecurrenceRule, Task } from '../src/domain/types';

/* ── Date helpers ───────────────────────────────────────────────────────── */

assert.equal(toISODate(fromISODate('2026-11-03')), '2026-11-03');
assert.equal(isValidISODate('2026-02-28'), true);
assert.equal(isValidISODate('2026-02-29'), false);
assert.equal(isValidISODate('2024-02-29'), true);
assert.equal(isValidISODate('2026-1-1'), false);
assert.equal(addDays('2026-12-31', 1), '2027-01-01');
assert.equal(addDays('2026-03-01', -1), '2026-02-28');
assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
assert.equal(addMonths('2026-01-15', 12), '2027-01-15');
assert.equal(addYears('2024-02-29', 1), '2025-02-28');
assert.equal(daysBetween('2026-11-01', '2026-11-03'), 2);
assert.equal(weekdayOf('2026-11-03'), 2); // Tuesday
assert.equal(startOfWeek('2026-11-03'), '2026-11-02');
assert.equal(endOfWeek('2026-11-03'), '2026-11-08');
assert.deepEqual(spanDates('2026-11-01', '2026-11-03'), ['2026-11-01', '2026-11-02', '2026-11-03']);
assert.deepEqual(spanDates(null, '2026-11-03'), []);
assert.deepEqual(spanDates('2026-11-01', '2026-11-05', 3), ['2026-11-01', '2026-11-02', '2026-11-03']);

assert.equal(parseTimeToken('3pm'), '15:00');
assert.equal(parseTimeToken('12am'), '00:00');
assert.equal(parseTimeToken('12pm'), '12:00');
assert.equal(parseTimeToken('3:30 pm'), '15:30');
assert.equal(parseTimeToken('at 7'), '07:00');
assert.equal(parseTimeToken('evening'), '18:00');
assert.equal(parseTimeToken('25:00'), null);
assert.equal(parseTimeToken('3:75'), null);
assert.equal(formatTime('15:30'), '3:30 PM');
assert.equal(formatTime('00:00'), '12 AM');
assert.equal(timeToMinutes('01:30'), 90);
assert.equal(zonedDateTimeToUtc('2026-01-15', '09:00', 'UTC'), Date.UTC(2026, 0, 15, 9, 0));

/* ── Natural-language parser ────────────────────────────────────────────── */

const category: Category = { id: 'cat-work', name: 'Work', color: '#000', order: 0, createdAt: 0 };
const project: Project = {
  id: 'proj-app',
  name: 'App',
  color: '#000',
  categoryId: category.id,
  tags: [],
  order: 0,
  createdAt: 0,
};
const deepProject: Project = { ...project, id: 'proj-deep', name: 'Deep Work', categoryId: null };
const places: Place[] = [{ id: 'place-office', name: 'Office', createdAt: 0 }];
const context: ParseContext = {
  categories: [category],
  projects: [project, deepProject],
  places,
  fallbackProjectId: project.id,
};

const today = todayISO();
const parse = (input: string, overrides: Partial<ParseContext> = {}) =>
  parseTaskInput(input, { ...context, ...overrides });

const full = parse('Create feature @Office !1 #App +urgent +ui tomorrow 3pm');
assert.equal(full.title, 'Create feature');
assert.equal(full.place, 'Office');
assert.equal(full.priority, 1);
assert.equal(full.projectId, project.id);
assert.equal(full.projectName, 'App');
assert.deepEqual(full.tags, ['urgent', 'ui']);
assert.equal(full.date, addDays(today, 1));
assert.equal(full.time, '15:00');
assert.equal(full.endTime, null);
assert.equal(full.allDay, false);
// Project implies its category when none was typed.
assert.equal(full.categoryId, category.id);

// Longest known project name wins; unknown names are surfaced for creation.
const deep = parse('Plan #Deep Work');
assert.equal(deep.projectId, deepProject.id);
assert.equal(deep.title, 'Plan');
const unknown = parse('Plan #NewProject ^Home', { fallbackProjectId: undefined });
assert.equal(unknown.projectId, null);
assert.equal(unknown.projectName, 'NewProject');
assert.equal(unknown.categoryName, 'Home');
assert.equal(unknown.categoryId, null);
// An unknown token falls back to the fallback project when one is configured.
assert.equal(parse('Plan #NewProject').projectId, project.id);
assert.equal(parse('Plan #NewProject').projectName, project.name);

// Known category without project resolves to its only child project.
const onlyChild = parse('Plan ^Work', { fallbackProjectId: undefined });
assert.equal(onlyChild.categoryId, category.id);
assert.equal(onlyChild.projectId, project.id);

// Priority variants.
assert.equal(parse('x !p2').priority, 2);
assert.equal(parse('x !4').priority, 4);
assert.equal(parse('x hello!').priority, 4);
assert.equal(parse('x hello!').title, 'x hello!');

// Fixed dates.
assert.equal(parse('x 2026-12-25').date, '2026-12-25');
assert.equal(parse('x 2026-12-25').title, 'x');
assert.equal(parse('x Dec 25 2026').date, '2026-12-25');
assert.equal(parse('x 25 Dec 2026').date, '2026-12-25');
assert.equal(parse('x 25/12/2026').date, '2026-12-25');
const year = fromISODate(today).getFullYear();
const dec25 = `${year}-12-25`;
assert.equal(parse('x 12/25').date, dec25 < today ? `${year + 1}-12-25` : dec25);
assert.equal(parse('x in 3 days').date, addDays(today, 3));
assert.equal(parse('x in 2 weeks').date, addDays(today, 14));
assert.equal(parse('x in 1 month').date, addMonths(today, 1));
assert.equal(parse('x tomorrow').date, addDays(today, 1));
assert.equal(parse('x today').date, today);

// Time ranges and named times.
const range = parse('Meet 9-11am');
assert.equal(range.time, '09:00');
assert.equal(range.endTime, '11:00');
assert.equal(range.allDay, false);
assert.equal(range.title, 'Meet');
const explicitRange = parse('Meet from 2pm to 4:30pm');
assert.equal(explicitRange.time, '14:00');
assert.equal(explicitRange.endTime, '16:30');
assert.equal(parse('Dinner tonight').time, '20:00');
assert.equal(parse('Dinner tonight').allDay, false);

// Multi-day spans.
const span = parse('Conference 2026-12-01 until 2026-12-03');
assert.equal(span.date, '2026-12-01');
assert.equal(span.endDate, '2026-12-03');
assert.equal(span.title, 'Conference');
// "until" with no start becomes the start date.
assert.equal(parse('Trip until 2026-12-05').date, '2026-12-05');
assert.equal(parse('Trip until 2026-12-05').endDate, '2026-12-05');

// Recurrence parsing.
const every2 = parse('Pay every 2 weeks');
assert.equal(every2.recurrence?.freq, 'weekly');
assert.equal(every2.recurrence?.interval, 2);
assert.ok(every2.date);
const monday = parse('Standup every monday');
assert.equal(monday.recurrence?.freq, 'weekly');
assert.deepEqual(monday.recurrence?.byWeekday, [1]);
const first = parse('Rent every 1st');
assert.equal(first.recurrence?.freq, 'monthly');
assert.deepEqual(first.recurrence?.byMonthDay, [1]);
assert.equal(parse('x every day').recurrence?.freq, 'daily');
assert.equal(parse('x monthly').recurrence?.freq, 'monthly');
assert.equal(parse('x yearly').recurrence?.freq, 'yearly');
assert.equal(parse('x annually').recurrence?.interval, 1);
assert.equal(parse('x every 2 years').recurrence?.interval, 2);

// Malformed / runaway numbers do not crash.
assert.equal(parse('').title, '');
assert.equal(parse('   ').date, null);
assert.equal(parse('x 2026-02-30').date, null);
assert.equal(parse('x 25/13/2026').date, null);

/* ── Recurrence rules ───────────────────────────────────────────────────── */

const rule = (overrides: Partial<RecurrenceRule> = {}): RecurrenceRule => ({
  freq: 'daily',
  interval: 1,
  byWeekday: [],
  byMonthDay: [],
  until: null,
  count: null,
  ...overrides,
});

assert.equal(nextOccurrence(rule(), '2026-11-03'), '2026-11-04');
assert.equal(nextOccurrence(rule({ interval: 3 }), '2026-11-03'), '2026-11-06');
assert.equal(nextOccurrence(rule({ freq: 'weekly' }), '2026-11-03'), '2026-11-10');
assert.equal(nextOccurrence(rule({ freq: 'weekly', byWeekday: [1, 3] }), '2026-11-02'), '2026-11-04');
assert.equal(nextOccurrence(rule({ freq: 'weekly', byWeekday: [1, 3] }), '2026-11-04'), '2026-11-09');
assert.equal(
  nextOccurrence(rule({ freq: 'weekly', interval: 2, byWeekday: [1, 3] }), '2026-11-02'),
  '2026-11-04',
);
assert.equal(nextOccurrence(rule({ freq: 'monthly' }), '2026-01-31'), '2026-02-28');
assert.equal(nextOccurrence(rule({ freq: 'monthly', byMonthDay: [31] }), '2026-02-28'), '2026-03-31');
assert.equal(nextOccurrence(rule({ freq: 'yearly' }), '2024-02-29'), '2025-02-28');

assert.equal(isExhausted(rule({ until: '2026-11-05' }), '2026-11-05', 1), false);
assert.equal(isExhausted(rule({ until: '2026-11-05' }), '2026-11-06', 1), true);
assert.equal(isExhausted(rule({ count: 2 }), '2026-11-05', 2), true);
assert.equal(isExhausted(rule({ count: 2 }), '2026-11-05', 1), false);

const created = createRecurrence('weekly', '2026-11-03'); // Tuesday
assert.equal(created.interval, 1);
assert.deepEqual(created.byWeekday, [2]);
assert.deepEqual(createRecurrence('monthly', '2026-11-30').byMonthDay, [30]);
assert.equal(describeRecurrence(rule()), 'Every day');
assert.equal(describeRecurrence(rule({ interval: 2 })), 'Every 2 days');
assert.equal(describeRecurrence(rule({ freq: 'weekly', byWeekday: [3, 1] })), 'Every week on Mon, Wed');
assert.equal(describeRecurrence(rule({ freq: 'monthly', byMonthDay: [15] })), 'Every month on day 15');
assert.equal(describeRecurrence(rule({ freq: 'yearly' })), 'Every year');

/* ── Progress / XP maths ────────────────────────────────────────────────── */

assert.equal(xpForTask(1), 12);
assert.equal(xpForTask(2), 8);
assert.equal(xpForTask(3), 5);
assert.equal(xpForTask(4), 3);
assert.equal(xpForTask(1) > xpForTask(2) && xpForTask(2) > xpForTask(3) && xpForTask(3) > xpForTask(4), true);

assert.deepEqual(levelForXp(0), { level: 1, into: 0, needed: 100, ratio: 0 });
assert.equal(levelForXp(99).level, 1);
assert.equal(levelForXp(100).level, 2);
assert.equal(levelForXp(100).into, 0);
assert.equal(levelForXp(100).needed, 200);
assert.equal(levelForXp(300).level, 3);
assert.equal(levelForXp(300).into, 0);
assert.equal(levelForXp(300).needed, 300);
assert.equal(levelForXp(350).ratio, 50 / 300);
assert.equal(levelForXp(-10).into, 0);

assert.equal(nextCombo({ ...EMPTY_PROGRESS }, 10_000), 1);
assert.equal(nextCombo({ ...EMPTY_PROGRESS, combo: 2, lastComboAt: 10_000 }, 15_000), 3);
assert.equal(nextCombo({ ...EMPTY_PROGRESS, combo: 2, lastComboAt: 10_000 }, 18_000), 1);
assert.equal(nextCombo({ ...EMPTY_PROGRESS, combo: 4, lastComboAt: 10_000 }, 12_000), 5);
assert.equal(nextCombo({ ...EMPTY_PROGRESS, combo: 5, lastComboAt: 10_000 }, 12_000), 5);
assert.deepEqual(previewGain({ ...EMPTY_PROGRESS, combo: 1, lastComboAt: 10_000 }, 1, 12_000), {
  xp: 24,
  multiplier: 2,
});

const task = (id: string, priority: Priority = 4, title = 'Task'): Task => ({
  id,
  title,
  notes: '',
  projectId: null,
  parentId: null,
  place: null,
  priority,
  date: null,
  time: null,
  endDate: null,
  endTime: null,
  allDay: true,
  tags: [],
  lane: '',
  recurrence: null,
  reminder: false,
  completed: false,
  completedAt: null,
  seriesId: id,
  order: 0,
  createdAt: 0,
  updatedAt: 0,
});

const firstOutcome = applyCompletion({ ...EMPTY_PROGRESS }, task('t1', 1), null, [], 1_000);
assert.equal(firstOutcome.xpGain, 12);
assert.equal(firstOutcome.multiplier, 1);
assert.equal(firstOutcome.progress.xp, 12);
assert.equal(firstOutcome.progress.totalCompleted, 1);
assert.equal(firstOutcome.progress.streak, 1);
assert.equal(firstOutcome.progress.todayCount, 1);
assert.equal(firstOutcome.leveledUp, false);
assert.equal(firstOutcome.milestone, 'First one down');
assert.deepEqual(firstOutcome.progress.unlocked, ['first']);

const secondOutcome = applyCompletion(firstOutcome.progress, task('t2', 4), null, [], 3_000);
assert.equal(secondOutcome.multiplier, 2);
assert.equal(secondOutcome.xpGain, 6);
assert.equal(secondOutcome.progress.xp, 18);
assert.equal(secondOutcome.milestone, null);

const checklistOutcome = applyCompletion(secondOutcome.progress, task('t3', 4), 'parent', ['sub'], 5_000);
assert.equal(checklistOutcome.multiplier, 3);
assert.equal(checklistOutcome.checklistBonus, 18);
assert.equal(checklistOutcome.xpGain, 27);
assert.equal(checklistOutcome.progress.checklistsCleared, 1);
assert.deepEqual(checklistOutcome.clearedParentId, 'parent');
assert.deepEqual(checklistOutcome.undo?.alsoCompletedIds, ['sub']);

// Revert only removes XP and completion counters.
const reverted = revertCompletion(checklistOutcome.progress, checklistOutcome.undo!);
assert.equal(reverted.xp, 45 - 27);
assert.equal(reverted.totalCompleted, 2);
assert.equal(reverted.todayCount, 2);
assert.equal(revertCompletion({ ...EMPTY_PROGRESS }, { ...checklistOutcome.undo!, xpGain: 50 }).xp, 0);

// Level-up is reported when XP crosses a threshold.
const nearLevel = applyCompletion({ ...EMPTY_PROGRESS, xp: 95 }, task('t4', 3), null, [], 1_000);
assert.equal(nearLevel.leveledUp, true);
assert.equal(nearLevel.level.level, 2);

// Merge is deterministic and keeps max counters/unions.
const mergedA = mergeProgress(
  {
    ...EMPTY_PROGRESS,
    xp: 100,
    totalCompleted: 5,
    streak: 4,
    bestStreak: 4,
    lastCompletionDate: '2026-11-03',
    todayCount: 2,
    todayDate: '2026-11-03',
    unlocked: ['first', 'ten'],
    updatedAt: 10,
  },
  {
    ...EMPTY_PROGRESS,
    xp: 80,
    totalCompleted: 7,
    streak: 2,
    bestStreak: 7,
    lastCompletionDate: '2026-11-02',
    todayCount: 3,
    todayDate: '2026-11-02',
    unlocked: ['ten', 'fifty'],
    updatedAt: 20,
  },
);
const mergedB = mergeProgress(
  {
    ...EMPTY_PROGRESS,
    xp: 80,
    totalCompleted: 7,
    streak: 2,
    bestStreak: 7,
    lastCompletionDate: '2026-11-02',
    todayCount: 3,
    todayDate: '2026-11-02',
    unlocked: ['ten', 'fifty'],
    updatedAt: 20,
  },
  {
    ...EMPTY_PROGRESS,
    xp: 100,
    totalCompleted: 5,
    streak: 4,
    bestStreak: 4,
    lastCompletionDate: '2026-11-03',
    todayCount: 2,
    todayDate: '2026-11-03',
    unlocked: ['first', 'ten'],
    updatedAt: 10,
  },
);
assert.equal(mergedA.xp, 100);
assert.equal(mergedA.totalCompleted, 7);
assert.equal(mergedA.bestStreak, 7);
assert.equal(mergedA.streak, 4);
assert.equal(mergedA.lastCompletionDate, '2026-11-03');
assert.equal(mergedA.todayCount, 2);
assert.deepEqual(mergedA.unlocked, ['fifty', 'first', 'ten']);
assert.deepEqual(mergedA, mergedB);

// Current streak survives yesterday/today but dies after a gap.
const now = todayISO();
assert.equal(
  currentStreak({ ...EMPTY_PROGRESS, lastCompletionDate: now, streak: 5 }),
  5,
);
assert.equal(
  currentStreak({ ...EMPTY_PROGRESS, lastCompletionDate: addDays(now, -1), streak: 5 }),
  5,
);
assert.equal(
  currentStreak({ ...EMPTY_PROGRESS, lastCompletionDate: addDays(now, -2), streak: 5 }),
  0,
);
assert.equal(currentStreak({ ...EMPTY_PROGRESS }), 0);

const ready = newlyUnlocked({
  ...EMPTY_PROGRESS,
  totalCompleted: 10,
  bestStreak: 3,
  unlocked: ['first'],
});
assert.deepEqual(ready.map((a) => a.id), ['ten', 'streak3']);

/* ── Sync HLC + crypto round-trip ───────────────────────────────────────── */

assert.equal(formatHlc(12, 3, 'dev-a'), '000000000000012-000003-dev-a');
assert.deepEqual(parseHlc('000000000000012-000003-dev-a'), { ms: 12, counter: 3, clientId: 'dev-a' });
assert.deepEqual(parseHlc(formatHlc(7, 0, 'client-with-dashes')), {
  ms: 7,
  counter: 0,
  clientId: 'client-with-dashes',
});
assert.equal(compareHlc('', ''), 0);
assert.equal(compareHlc('', 'a'), -1);
assert.equal(compareHlc('a', ''), 1);
assert.equal(compareHlc(formatHlc(1, 0, 'a'), formatHlc(2, 0, 'a')), -1);
assert.equal(compareHlc(formatHlc(1, 1, 'a'), formatHlc(1, 2, 'a')), -1);
assert.equal(compareHlc(epochHlc('a'), epochHlc('a')), 0);

const clock = new HlcClock('dev-a', epochHlc('dev-a'));
const h1 = clock.next();
const h2 = clock.next();
assert.equal(compareHlc(h1, h2), -1);
assert.equal(parseHlc(h2).counter, parseHlc(h1).counter + 1);
assert.equal(parseHlc(h1).clientId, 'dev-a');

const remoteFuture = formatHlc(Date.now() + 1_000_000, 42, 'dev-b');
clock.observe(remoteFuture);
const h3 = clock.next();
assert.equal(parseHlc(h3).ms, parseHlc(remoteFuture).ms);
assert.equal(parseHlc(h3).counter, 43);
clock.observe(formatHlc(1, 1, 'old'));
assert.equal(parseHlc(clock.next()).ms, parseHlc(remoteFuture).ms);

const keys = await deriveKeys('correct horse battery staple');
const keysAgain = await deriveKeys('correct horse battery staple');
assert.equal(keys.authKey, keysAgain.authKey);
assert.equal(keys.fingerprint, keysAgain.fingerprint);
assert.match(keys.fingerprint, /^[0-9a-f]{8}$/);
assert.notEqual(keys.authKey, await deriveKeys('different passphrase').then((k) => k.authKey));

const payload = { tasks: [task('t1', 1)], nested: { ok: true }, count: 42 };
const ciphertext = await encryptPayload(payload, keys.encKey);
const ciphertextAgain = await encryptPayload(payload, keys.encKey);
assert.notEqual(ciphertext, ciphertextAgain); // fresh IV each time
assert.deepEqual(await decryptPayload(ciphertext, keys.encKey), payload);
await assert.rejects(() => decryptPayload('not-a-payload', keys.encKey));
const other = await deriveKeys('wrong passphrase');
await assert.rejects(() => decryptPayload(ciphertext, other.encKey));

console.log('smoke checks passed');
