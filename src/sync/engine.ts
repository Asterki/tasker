/**
 * The sync engine: connect, poll, push, pull and merge.
 *
 * Everything here is optional. With no saved config the engine does nothing and
 * the app stays purely local. When connected, domain writes are recorded by
 * `recorder.ts`, and this module moves them to the relay in the background.
 */

import {
  db,
  clearSyncStores,
  clearOutboxForEntity,
  deleteEntitySilently,
  getVersion,
  listOutbox,
  normalizeProject,
  normalizeSettings,
  normalizeTask,
  putOutbox,
  putVersion,
  readEntity,
  readSyncState,
  removeOutbox,
  writeEntitySilently,
  writeSyncState,
  type EntityKind,
  type OutboxRecord,
} from '../db/database';
import type { Place, Project, Settings, Task } from '../domain/types';
import { mergeProgress } from '../domain/progress';
import { decryptPayload, deriveKeys, encryptPayload } from './crypto';
import { compareHlc, epochHlc, HlcClock } from './hlc';
import { configureRecorder, entityPayload } from './recorder';
import {
  NewSyncSpaceError,
  type ChangesPage,
  type RemoteChange,
  type RemoteEntity,
  type SnapshotPage,
  type SyncConfig,
  type SyncDevice,
  type SyncEvent,
  type SyncInfo,
  type SyncPreview,
  type SyncStatus,
} from './types';

const ENTITY_KINDS: EntityKind[] = ['task', 'category', 'project', 'place', 'settings'];
const BATCH = 200;
const POLL_MS = 20_000;
const TIMEOUT_MS = 20_000;

const idleStatus: SyncStatus = {
  configured: false,
  state: 'off',
  pending: 0,
  lastSyncAt: 0,
  lastPulledAt: 0,
  lastPushedAt: 0,
  conflicts: 0,
  error: null,
};

const LOG_KEY = 'tasker-sync-log';
const DEVICES_KEY = 'tasker-sync-devices';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

function recordEvent(kind: SyncEvent['kind'], text: string): void {
  const list = readJson<SyncEvent[]>(LOG_KEY, []);
  list.push({ at: Date.now(), kind, text });
  writeJson(LOG_KEY, list.slice(-60));
}

export function getSyncLog(): SyncEvent[] {
  return readJson<SyncEvent[]>(LOG_KEY, []).slice().reverse();
}

function noteDevice(clientId: string | undefined): void {
  if (!clientId) return;
  const devices = readJson<Record<string, number>>(DEVICES_KEY, {});
  devices[clientId] = Date.now();
  writeJson(DEVICES_KEY, devices);
}

export function getSyncDevices(): SyncDevice[] {
  const devices = readJson<Record<string, number>>(DEVICES_KEY, {});
  return Object.entries(devices)
    .map(([id, lastSeen]) => ({ id, lastSeen }))
    .sort((a, b) => b.lastSeen - a.lastSeen);
}

export async function getSyncPreview(): Promise<SyncPreview> {
  const outbox = await listOutbox();
  const items = outbox.slice(-24).map((row) => {
    const payload = row.payload as { title?: string; name?: string } | null;
    const label = row.deleted
      ? row.entityId
      : payload?.title ?? payload?.name ?? (row.entityType === 'settings' ? 'Settings' : row.entityId);
    return { entityType: row.entityType, label, deleted: row.deleted };
  });
  return { pending: outbox.length, items };
}

let passPulled = 0;
let passConflicts = 0;

let status: SyncStatus = { ...idleStatus };
let runtime: { config: SyncConfig; clock: HlcClock } | null = null;
let applyHandler: (() => void) | null = null;
let syncPromise: Promise<void> | null = null;
let pollTimer: number | null = null;
let bound = false;
let failures = 0;
let retryAt = 0;

const listeners = new Set<(status: SyncStatus) => void>();

/* ── Status ───────────────────────────────────────────────────────────────── */

function publish(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  for (const listener of listeners) listener({ ...status });
}

export function getSyncStatus(): SyncStatus {
  return { ...status };
}

export function subscribeSync(listener: (status: SyncStatus) => void): () => void {
  listeners.add(listener);
  listener({ ...status });
  return () => {
    listeners.delete(listener);
  };
}

export function registerApplyHandler(handler: (() => void) | null): void {
  applyHandler = handler;
}

export async function getSyncInfo(): Promise<SyncInfo | null> {
  const config = await readSyncState<SyncConfig>('app');
  if (!config?.enabled) return null;
  return {
    serverUrl: config.serverUrl,
    fingerprint: config.fingerprint,
    lastSyncAt: config.lastSyncAt,
    deviceId: config.clientId.slice(0, 8),
  };
}

async function pendingCount(): Promise<number> {
  return (await listOutbox()).length;
}

/* ── HTTP ─────────────────────────────────────────────────────────────────── */

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

async function request<T>(
  serverUrl: string,
  authKey: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${authKey}`);
  if (init.body) headers.set('content-type', 'application/json');

  try {
    const response = await fetch(`${serverUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers,
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = text;
      try {
        detail = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        /* keep the raw body */
      }
      throw new HttpError(response.status, detail || `Request failed (${response.status})`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('Sync server timed out.');
    }
    throw new Error('Could not reach the sync server.');
  } finally {
    window.clearTimeout(timer);
  }
}

/* ── Connect / disconnect ─────────────────────────────────────────────────── */

export async function connectSync(
  rawUrl: string,
  passphrase: string,
  allowCreate: boolean,
): Promise<{ created: boolean }> {
  const serverUrl = rawUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(serverUrl)) {
    throw new Error('Enter the full relay URL, starting with http:// or https://.');
  }
  if (passphrase.trim().length < 8) {
    throw new Error('Use a passphrase of at least 8 characters.');
  }

  const keys = await deriveKeys(passphrase.trim());
  const head = await request<{ exists: boolean; head: number }>(
    serverUrl,
    keys.authKey,
    '/v1/sync/head',
  );
  if (!head.exists && !allowCreate) throw new NewSyncSpaceError();

  if (runtime) await disconnectSync();
  stopLoop();

  const config: SyncConfig = {
    key: 'app',
    serverUrl,
    clientId: crypto.randomUUID(),
    authKey: keys.authKey,
    encKey: keys.encKey,
    fingerprint: keys.fingerprint,
    cursor: 0,
    enabled: true,
    lastSyncAt: 0,
    lastHlc: '',
  };

  await writeSyncState('app', config);
  runtime = { config, clock: new HlcClock(config.clientId, null) };
  noteDevice(config.clientId);
  recordEvent('lifecycle', head.exists ? 'Connected to an existing sync space.' : 'Created a new sync space.');
  configureRecorder(config, runtime.clock);
  publish({ configured: true, state: 'syncing', pending: 0, lastSyncAt: 0, error: null });

  try {
    // Joining an existing space: seed at the epoch so remote history wins.
    // Creating a space: seed with real timestamps so these rows are canonical.
    await seedLocal(config, head.exists ? () => epochHlc(config.clientId) : () => runtime!.clock.next());
    await writeSyncState('app', config);
    if (head.exists) await snapshotPull(config);
    await pushPending(config);
    await pullAll(config);
    config.lastSyncAt = Date.now();
    await writeSyncState('app', config);
    publish({
      state: 'idle',
      pending: await pendingCount(),
      lastSyncAt: config.lastSyncAt,
      error: null,
    });
    startLoop();
    return { created: !head.exists };
  } catch (error) {
    publish({
      state: 'error',
      error: error instanceof Error ? error.message : 'Could not start syncing.',
    });
    startLoop();
    throw error;
  }
}

export async function disconnectSync(): Promise<void> {
  stopLoop();
  configureRecorder(null, null);
  runtime = null;
  syncPromise = null;
  failures = 0;
  retryAt = 0;
  await clearSyncStores();
  recordEvent('lifecycle', 'Disconnected sync on this device.');
  publish({ ...idleStatus });
}

/**
 * Queues every local entity at the epoch HLC. The relay only accepts a change
 * when it is newer than what it already holds, so an old local copy can never
 * outrank a newer remote one.
 */
async function seedLocal(config: SyncConfig, nextHlc: () => string): Promise<void> {
  const groups: Array<{ kind: EntityKind; values: unknown[] }> = [
    { kind: 'task', values: await db.tasks.all() },
    { kind: 'category', values: await db.categories.all() },
    { kind: 'project', values: await db.projects.all() },
    { kind: 'place', values: await db.places.all() },
    { kind: 'settings', values: [await db.settings.get()] },
  ];

  for (const group of groups) {
    for (const value of group.values) {
      const id = group.kind === 'settings' ? 'app' : (value as { id?: string }).id;
      if (!id) continue;
      if (await getVersion(group.kind, id)) continue;

      const hlc = nextHlc();
      const record: OutboxRecord = {
        changeId: crypto.randomUUID(),
        entityType: group.kind,
        entityId: id,
        hlc,
        deleted: false,
        payload: entityPayload(group.kind, value),
      };
      await putOutbox(record);
      await putVersion({ entityType: group.kind, entityId: id, hlc, deleted: false });
      config.lastHlc = hlc;
    }
  }
}

/* ── Loop ─────────────────────────────────────────────────────────────────── */

function wake(): void {
  if (typeof document !== 'undefined' && document.hidden) return;
  void syncNow();
}

function bindEvents(): void {
  if (bound) return;
  bound = true;
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', wake);
}

function unbindEvents(): void {
  if (!bound) return;
  bound = false;
  window.removeEventListener('online', wake);
  window.removeEventListener('focus', wake);
  document.removeEventListener('visibilitychange', wake);
}

export function startLoop(): void {
  stopLoop();
  if (!runtime) return;
  bindEvents();
  pollTimer = window.setInterval(() => {
    if (document.hidden) return;
    void syncNow();
  }, POLL_MS);
}

export function stopLoop(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  unbindEvents();
}

export async function loadSyncRuntime(): Promise<void> {
  const config = await readSyncState<SyncConfig>('app');
  if (!config?.enabled) {
    publish({ ...idleStatus });
    return;
  }

  runtime = { config, clock: new HlcClock(config.clientId, config.lastHlc) };
  noteDevice(config.clientId);
  configureRecorder(config, runtime.clock);
  publish({
    configured: true,
    state: 'idle',
    pending: await pendingCount(),
    lastSyncAt: config.lastSyncAt,
    error: null,
  });
  startLoop();
  void syncNow();
}

export function syncNow(): Promise<void> {
  if (!runtime) return Promise.resolve();
  if (syncPromise) return syncPromise;
  if (Date.now() < retryAt) return Promise.resolve();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    publish({ state: 'idle', error: 'Offline — changes are queued.' });
    return Promise.resolve();
  }

  syncPromise = withLock(async () => {
    if (!runtime) return;
    publish({ state: 'syncing', error: null });
    passPulled = 0;
    passConflicts = 0;
    try {
      const pushed = await pushPending(runtime.config);
      const changed = await pullAll(runtime.config);
      const now = Date.now();
      runtime.config.lastSyncAt = now;
      await writeSyncState('app', runtime.config);
      failures = 0;
      retryAt = 0;
      if (pushed > 0 || passPulled > 0 || passConflicts > 0) {
        if (pushed > 0) recordEvent('push', `Pushed ${pushed} local change${pushed === 1 ? '' : 's'}.`);
        if (passPulled > 0) recordEvent('pull', `Applied ${passPulled} remote change${passPulled === 1 ? '' : 's'}.`);
      }
      publish({
        state: 'idle',
        pending: await pendingCount(),
        lastSyncAt: now,
        lastPushedAt: pushed > 0 ? now : status.lastPushedAt,
        lastPulledAt: passPulled > 0 ? now : status.lastPulledAt,
        conflicts: status.conflicts + passConflicts,
        error: null,
      });
      if (changed) applyHandler?.();
    } catch (error) {
      failures += 1;
      retryAt = Date.now() + Math.min(300_000, 5_000 * 2 ** Math.min(failures - 1, 6));
      const message = error instanceof Error ? error.message : 'Sync failed.';
      recordEvent('error', message);
      publish({
        state: 'error',
        error: message,
      });
    }
  }).finally(() => {
    syncPromise = null;
  });

  return syncPromise;
}

async function withLock(task: () => Promise<void>): Promise<void> {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) {
    await task();
    return;
  }
  await navigator.locks.request('tasker-sync', { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    await task();
  });
}

/* ── Push / pull ──────────────────────────────────────────────────────────── */

async function pushPending(config: SyncConfig): Promise<number> {
  let pushed = 0;
  for (let round = 0; round < 50; round += 1) {
    const pending = await listOutbox();
    if (pending.length === 0) return pushed;
    const batch = pending.slice(0, BATCH);

    const changes = await Promise.all(
      batch.map(async (row) => ({
        changeId: row.changeId,
        entityType: row.entityType,
        entityId: row.entityId,
        hlc: row.hlc,
        deleted: row.deleted,
        payload: row.deleted ? '' : await encryptPayload(row.payload, config.encKey),
      })),
    );

    await request(config.serverUrl, config.authKey, '/v1/sync/push', {
      method: 'POST',
      body: JSON.stringify({ clientId: config.clientId, changes }),
    });
    await removeOutbox(batch.map((row) => row.changeId));
    pushed += batch.length;
    if (pending.length <= BATCH) return pushed;
  }
  return pushed;
}

async function pullAll(config: SyncConfig): Promise<boolean> {
  let changed = false;
  try {
    for (;;) {
      const page = await request<ChangesPage>(
        config.serverUrl,
        config.authKey,
        `/v1/sync/changes?since=${config.cursor}&limit=${BATCH}`,
      );
      for (const change of page.changes) {
        if (await applyRemote(config, change)) changed = true;
      }
      config.cursor = Math.max(config.cursor, page.cursor);
      await writeSyncState('app', config);
      if (!page.hasMore) break;
    }
  } catch (error) {
    if (error instanceof HttpError && error.status === 410) {
      // The relay purged history past our cursor; start again from a snapshot.
      changed = await snapshotPull(config);
    } else {
      throw error;
    }
  }
  return changed;
}

async function snapshotPull(config: SyncConfig): Promise<boolean> {
  let changed = false;
  let afterType = '';
  let afterId = '';
  let head = config.cursor;

  for (;;) {
    const query = new URLSearchParams({ limit: String(BATCH) });
    if (afterType && afterId) {
      query.set('afterType', afterType);
      query.set('afterId', afterId);
    }
    const page = await request<SnapshotPage>(
      config.serverUrl,
      config.authKey,
      `/v1/sync/snapshot?${query.toString()}`,
    );
    head = page.head;

    for (const entity of page.entities) {
      if (await applyRemote(config, entity)) changed = true;
    }

    if (!page.next) break;
    afterType = page.next.type;
    afterId = page.next.id;
  }

  config.cursor = Math.max(config.cursor, head);
  await writeSyncState('app', config);
  return changed;
}

/* ── Merge ────────────────────────────────────────────────────────────────── */

async function applyRemote(
  config: SyncConfig,
  change: RemoteChange | RemoteEntity,
): Promise<boolean> {
  if (!ENTITY_KINDS.includes(change.entityType)) return false;
  runtime?.clock.observe(change.hlc);
  if ('clientId' in change && change.clientId) noteDevice(change.clientId);

  const stored = await getVersion(change.entityType, change.entityId);
  if (stored && compareHlc(change.hlc, stored.hlc) <= 0) {
    if (stored.hlc !== change.hlc) {
      passConflicts += 1;
      recordEvent(
        'conflict',
        `Kept local ${change.entityType} ${change.entityId.slice(0, 8)} over an older remote change.`,
      );
    }
    return false;
  }

  if (change.deleted) {
    passPulled += 1;
    await deleteEntitySilently(change.entityType, change.entityId);
    await putVersion({
      entityType: change.entityType,
      entityId: change.entityId,
      hlc: change.hlc,
      deleted: true,
    });
    return true;
  }

  let payload: unknown;
  try {
    payload = await decryptPayload<unknown>(change.payload, config.encKey);
  } catch {
    // A payload from a different passphrase can never decrypt; skip it rather
    // than blocking every later change behind a poison record.
    console.warn('Skipping a sync change that could not be decrypted.');
    return false;
  }
  const mergedSettings = await writeMerged(change.entityType, change.entityId, payload);
  await putVersion({
    entityType: change.entityType,
    entityId: change.entityId,
    hlc: change.hlc,
    deleted: false,
  });
  // If the merge added local-only achievements or counters, publish the union
  // back so the other device receives it too.
  if (mergedSettings) {
    await enqueueSettings(mergedSettings);
    recordEvent('merge', `Merged progress for settings with another device.`);
  }
  passPulled += 1;
  return true;
}

async function enqueueSettings(settings: Settings): Promise<void> {
  if (!runtime) return;
  const hlc = runtime.clock.next();
  await clearOutboxForEntity('settings', 'app');
  await putOutbox({
    changeId: crypto.randomUUID(),
    entityType: 'settings',
    entityId: 'app',
    hlc,
    deleted: false,
    payload: entityPayload('settings', settings),
  });
  await putVersion({ entityType: 'settings', entityId: 'app', hlc, deleted: false });
  runtime.config.lastHlc = hlc;
  await writeSyncState('app', runtime.config);
}

async function writeMerged(kind: EntityKind, id: string, payload: unknown): Promise<Settings | null> {
  if (kind === 'settings') {
    const local = await db.settings.get();
    const remote = normalizeSettings(payload as Partial<Settings>);
    const merged = normalizeSettings({
      ...local,
      ...remote,
      progress: mergeProgress(local.progress, remote.progress),
    });
    await writeEntitySilently('settings', merged);
    return JSON.stringify(merged.progress) === JSON.stringify(remote.progress) ? null : merged;
  }

  if (kind === 'task') {
    const local = await readEntity<Task>('task', id);
    const remote = normalizeTask({ ...(payload as Task), id });
    if (local) remote.tags = unionStrings(local.tags, remote.tags);
    await writeEntitySilently('task', remote);
    return null;
  }

  if (kind === 'project') {
    const local = await readEntity<Project>('project', id);
    const remote = normalizeProject({ ...(payload as Project), id });
    if (local) remote.tags = unionTags(local.tags, remote.tags);
    await writeEntitySilently('project', remote);
    return null;
  }

  await writeEntitySilently(kind, { ...(payload as Place), id });
  return null;
}

function unionStrings(a: string[], b: string[]): string[] {
  const seen = new Set(a);
  return [...a, ...b.filter((value) => !seen.has(value))];
}

function unionTags(a: Project['tags'], b: Project['tags']): Project['tags'] {
  const seen = new Set(a.map((tag) => tag.id));
  return [...a, ...b.filter((tag) => !seen.has(tag.id))];
}
