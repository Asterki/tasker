/**
 * Calendar feed publisher.
 *
 * While Tasker is open and Sync is connected, the browser rebuilds the iCal
 * snapshot from local data and uploads it to the user's sync relay. Calendar
 * apps subscribe to the public feed URL and pull it on their own schedule.
 */

import { readSyncState } from '../db/database';
import type { Project, Settings, Task } from '../domain/types';
import { subscribeSync } from '../sync/engine';
import type { SyncConfig } from '../sync/types';
import { buildCalendarFeed } from './ics';

const DEBOUNCE_MS = 900;
const TIMEOUT_MS = 20_000;
const REFRESH_MS = 60 * 60 * 1000;

export interface FeedStatus {
  state: 'off' | 'idle' | 'publishing' | 'error';
  enabled: boolean;
  publishedAt: number;
  error: string | null;
}

interface FeedInput {
  settings: Settings;
  tasks: Task[];
  projects: Project[];
}

const initialStatus: FeedStatus = {
  state: 'off',
  enabled: false,
  publishedAt: 0,
  error: null,
};

let status: FeedStatus = { ...initialStatus };
let current: FeedInput | null = null;
let debounceTimer: number | null = null;
let running = false;
let rerun = false;
let rerunForce = false;
let bound = false;
let lastPublished: { token: string; serverUrl: string; ics: string } | null = null;
const revoked = new Set<string>();
const listeners = new Set<(status: FeedStatus) => void>();

export function newFeedToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function publish(patch: Partial<FeedStatus>): void {
  status = { ...status, ...patch };
  for (const listener of listeners) listener({ ...status });
}

export function getFeedStatus(): FeedStatus {
  return { ...status };
}

export function subscribeFeed(listener: (status: FeedStatus) => void): () => void {
  listeners.add(listener);
  listener({ ...status });
  return () => {
    listeners.delete(listener);
  };
}

function errorText(error: unknown): string {
  if ((error as { name?: string } | null)?.name === 'AbortError') {
    return 'Calendar feed publish timed out.';
  }
  if (error instanceof Error) return error.message;
  return 'Could not publish the calendar feed.';
}

async function feedRequest(
  config: SyncConfig,
  token: string,
  method: 'PUT' | 'DELETE',
  body?: string,
): Promise<void> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(
      `${config.serverUrl.replace(/\/+$/, '')}/v1/feed/${token}`,
      {
        method,
        headers: {
          authorization: `Bearer ${config.authKey}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body,
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      const text = await response.text();
      let detail = text;
      try {
        detail = (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        /* keep the raw body */
      }
      throw new Error(detail || `Calendar feed request failed (${response.status}).`);
    }
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError') {
      throw new Error('Calendar feed publish timed out.');
    }
    if (error instanceof TypeError) throw new Error('Could not reach the sync relay.');
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

async function reconcile(
  { settings, tasks, projects }: FeedInput,
  force: boolean,
): Promise<string | null> {
  const feed = settings.calendarFeed;
  const config = await readSyncState<SyncConfig>('app');
  const syncReady = Boolean(config?.enabled);

  if (!feed.enabled) {
    lastPublished = null;
    if (feed.token && syncReady && config && !revoked.has(feed.token)) {
      await feedRequest(config, feed.token, 'DELETE');
      revoked.add(feed.token);
    }
    return null;
  }

  if (!syncReady || !config) return 'Connect Sync to publish the calendar feed.';
  const token = feed.token;
  if (!token) return null;
  revoked.delete(token);

  if (
    lastPublished &&
    (lastPublished.token !== token || lastPublished.serverUrl !== config.serverUrl)
  ) {
    const old = lastPublished;
    const oldConfig =
      old.serverUrl === config.serverUrl ? config : { ...config, serverUrl: old.serverUrl };
    await feedRequest(oldConfig, old.token, 'DELETE');
    lastPublished = null;
  }

  const ics = buildCalendarFeed(tasks, projects, settings);
  if (
    !force &&
    lastPublished &&
    lastPublished.token === token &&
    lastPublished.serverUrl === config.serverUrl &&
    lastPublished.ics === ics
  ) {
    return null;
  }

  await feedRequest(config, token, 'PUT', JSON.stringify({ ics }));
  lastPublished = { token, serverUrl: config.serverUrl, ics };
  publish({ publishedAt: Date.now() });
  return null;
}

async function run(force: boolean): Promise<void> {
  if (running) {
    rerun = true;
    rerunForce = rerunForce || force;
    return;
  }
  const input = current;
  if (!input) return;

  running = true;
  let forceThis = force;
  try {
    do {
      rerun = false;
      const snapshot = current ?? input;
      publish({
        enabled: snapshot.settings.calendarFeed.enabled,
        state: 'publishing',
        error: null,
      });
      try {
        const error = await reconcile(snapshot, forceThis);
        forceThis = false;
        if (error) {
          publish({ state: 'error', error });
        } else {
          publish({
            enabled: snapshot.settings.calendarFeed.enabled,
            state: snapshot.settings.calendarFeed.enabled ? 'idle' : 'off',
            error: null,
          });
        }
      } catch (error) {
        forceThis = false;
        publish({ state: 'error', error: errorText(error) });
      }
      if (rerun) forceThis = rerunForce;
      rerunForce = false;
    } while (rerun);
  } finally {
    running = false;
    rerunForce = false;
  }
}

function bind(): void {
  if (bound) return;
  bound = true;

  window.addEventListener('online', () => {
    if (status.enabled) void run(false);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && status.enabled) void run(false);
  });
  window.setInterval(() => {
    if (status.enabled) void run(false);
  }, REFRESH_MS);
  subscribeSync((sync) => {
    if (!current) return;
    if (sync.configured && current.settings.calendarFeed.enabled) {
      void run(false);
    } else if (!sync.configured && status.enabled) {
      lastPublished = null;
      publish({ state: 'idle', error: null });
    }
  });
}

export function requestFeedSync(settings: Settings, tasks: Task[], projects: Project[]): void {
  current = { settings, tasks, projects };
  bind();
  if (status.enabled !== settings.calendarFeed.enabled) {
    publish({ enabled: settings.calendarFeed.enabled });
  }
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void run(false);
  }, DEBOUNCE_MS);
}

export async function syncFeedNow(
  settings: Settings,
  tasks: Task[],
  projects: Project[],
  force = false,
): Promise<void> {
  current = { settings, tasks, projects };
  bind();
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  await run(force);
}

export async function resetFeedSchedule(): Promise<void> {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  const token = current?.settings.calendarFeed.token ?? '';
  const config = await readSyncState<SyncConfig>('app');
  if (token && config?.enabled) {
    try {
      await feedRequest(config, token, 'DELETE');
      revoked.add(token);
    } catch {
      /* best effort: disconnect/reset must still proceed */
    }
  }
  lastPublished = null;
  publish({ ...initialStatus });
}
