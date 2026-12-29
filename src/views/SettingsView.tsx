/**
 * Settings — appearance, progress, workspace and data.
 */

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { FiBell, FiCalendar, FiLock, FiTrendingUp } from 'react-icons/fi';
import type {
  BackupFile,
  CalendarFeedSettings,
  Category,
  NotificationSettings,
  Settings,
} from '../domain/types';
import {
  deviceTimezone,
  formatDateShort,
  formatInTimezone,
  formatTime,
  isValidTimezone,
  todayISO,
} from '../domain/date';
import { completionsByDay, currentStreak, levelForXp, ACHIEVEMENTS } from '../domain/progress';
import { CATEGORY_COLORS, useTasker } from '../state/store';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Dialog } from '../components/Dialog';
import { PromptDialog } from '../components/PromptDialog';
import { useCelebration } from '../components/Celebration';
import {
  connectSync,
  disconnectSync,
  getSyncDevices,
  getSyncInfo,
  getSyncLog,
  getSyncPreview,
  getSyncStatus,
  subscribeSync,
  syncNow,
} from '../sync/engine';
import {
  NewSyncSpaceError,
  type SyncDevice,
  type SyncEvent,
  type SyncInfo,
  type SyncPreview,
  type SyncStatus,
} from '../sync/types';
import {
  getNotificationStatus,
  subscribeNotifications,
  syncNotificationsNow,
  testNotification,
  type NotificationStatus,
} from '../notifications/engine';
import { allDaySlots } from '../notifications/schedule';
import { isValidTopic, normalizeNtfyToken, normalizeNtfyUrl, ntfyTokenWarning } from '../notifications/ntfy';
import {
  getFeedStatus,
  newFeedToken,
  resetFeedSchedule,
  subscribeFeed,
  syncFeedNow,
  type FeedStatus,
} from '../feed/engine';
import { FEED_HORIZON_DAYS } from '../feed/ics';

interface SettingsViewProps {
  onOpenManual: () => void;
}

type Status = { tone: 'ok' | 'warn' | 'error'; text: string } | null;

export function SettingsView({ onOpenManual }: SettingsViewProps) {
  const {
    settings,
    categories,
    projects,
    tasks,
    places,
    updateSettings,
    createCategory,
    updateCategory,
    deleteCategory,
    restoreTrash,
    removeTrash,
    clearTrash,
    trash,
    buildBackup,
    restoreBackup,
    mergeBackup,
    resetEverything,
  } = useTasker();

  const { offerUndo } = useCelebration();
  const [status, setStatus] = useState<Status>(null);
  const [lastBackupAt, setLastBackupAt] = useState(() => {
    try {
      return Number(localStorage.getItem('tasker-last-backup-at')) || 0;
    } catch {
      return 0;
    }
  });
  const [busy, setBusy] = useState(false);
  const [pendingImport, setPendingImport] = useState<BackupFile | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [categoryDialog, setCategoryDialog] = useState<
    | { kind: 'menu'; category: Category }
    | { kind: 'create' }
    | { kind: 'rename'; category: Category }
    | { kind: 'delete'; category: Category }
    | null
  >(null);

  useEffect(() => {
    if (status) statusRef.current?.scrollIntoView({ block: 'nearest' });
  }, [status]);

  const [syncStatus, setSyncStatus] = useState<SyncStatus>(getSyncStatus);
  const [syncInfo, setSyncInfo] = useState<SyncInfo | null>(null);
  const [syncPreview, setSyncPreview] = useState<SyncPreview>({ pending: 0, items: [] });
  const [syncLog, setSyncLog] = useState<SyncEvent[]>([]);
  const [syncDevices, setSyncDevices] = useState<SyncDevice[]>([]);
  const [serverUrl, setServerUrl] = useState(
    import.meta.env.VITE_SYNC_URL ?? 'https://tasker-api.asterki.xyz',
  );
  const [passphrase, setPassphrase] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    'disconnect' | 'reset' | 'create' | 'rotate-feed' | null
  >(null);

  const [notifyStatus, setNotifyStatus] = useState<NotificationStatus>(getNotificationStatus);
  const [notifyBusy, setNotifyBusy] = useState(false);

  const [feedStatus, setFeedStatus] = useState<FeedStatus>(getFeedStatus);
  const [feedBusy, setFeedBusy] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribeSync(setSyncStatus);
    void getSyncInfo().then(setSyncInfo);
    return unsubscribe;
  }, []);

  useEffect(() => {
    void getSyncPreview().then(setSyncPreview);
    setSyncLog(getSyncLog());
    setSyncDevices(getSyncDevices());
  }, [syncStatus.lastSyncAt, syncStatus.pending, syncInfo]);

  useEffect(() => subscribeNotifications(setNotifyStatus), []);
  useEffect(() => subscribeFeed(setFeedStatus), []);

  const timezones = useMemo(() => {
    const fallback = [
      'UTC',
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'America/Mexico_City',
      'Europe/London',
      'Europe/Berlin',
      'Europe/Madrid',
      'Asia/Tokyo',
      'Asia/Kolkata',
      'Australia/Sydney',
    ];
    let supported: string[] = [];
    try {
      supported =
        (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.(
          'timeZone',
        ) ?? [];
    } catch {
      /* older browser: use the short list */
    }
    return [...new Set([deviceTimezone(), 'UTC', ...(supported.length > 0 ? supported : fallback)])].sort();
  }, []);

  const timezoneValid = isValidTimezone(settings.timezone);
  const allDayTimes = allDaySlots(settings.notifications.allDayCount);
  const notificationTargetValid =
    Boolean(normalizeNtfyUrl(settings.notifications.serverUrl)) &&
    isValidTopic(settings.notifications.topic);
  const tokenWarning = ntfyTokenWarning(settings.notifications.token);
  const feedUrl =
    syncInfo && settings.calendarFeed.token
      ? `${syncInfo.serverUrl.replace(/\/+$/, '')}/feed/${settings.calendarFeed.token}.ics`
      : '';

  function patchNotifications(partial: Partial<NotificationSettings>) {
    updateSettings({ notifications: { ...settings.notifications, ...partial } });
  }

  function patchFeed(partial: Partial<CalendarFeedSettings>) {
    updateSettings({ calendarFeed: { ...settings.calendarFeed, ...partial } });
  }

  function handleToggleFeed(enabled: boolean) {
    patchFeed({
      enabled,
      token: enabled ? settings.calendarFeed.token || newFeedToken() : settings.calendarFeed.token,
    });
  }

  async function handlePublishFeed() {
    setFeedBusy(true);
    try {
      await syncFeedNow(settings, tasks, projects, true);
      const next = getFeedStatus();
      setStatus(
        next.error
          ? { tone: 'error', text: next.error }
          : { tone: 'ok', text: 'Calendar feed published to the relay.' },
      );
    } finally {
      setFeedBusy(false);
    }
  }

  async function handleCopyFeed(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setStatus({ tone: 'ok', text: 'Calendar feed URL copied.' });
    } catch {
      setStatus({ tone: 'error', text: 'Could not copy — select the feed URL and copy it manually.' });
    }
  }

  function handleRotateFeed() {
    patchFeed({ enabled: true, token: newFeedToken() });
    setConfirmAction(null);
    setStatus({
      tone: 'ok',
      text: 'Calendar feed URL rotated. Update the subscription in your calendar app.',
    });
  }

  async function handleTestNotification() {
    setNotifyBusy(true);
    try {
      await testNotification(settings);
      setStatus({
        tone: 'ok',
        text: 'Test notification published. Check the ntfy app subscribed to your topic.',
      });
    } catch (error) {
      setStatus({
        tone: 'error',
        text: error instanceof Error ? error.message : 'Could not send the test notification.',
      });
    } finally {
      setNotifyBusy(false);
    }
  }

  async function handleRefreshNotifications() {
    setNotifyBusy(true);
    try {
      await syncNotificationsNow(settings, tasks, projects);
      const next = getNotificationStatus();
      setStatus(
        next.error
          ? { tone: 'error', text: next.error }
          : {
              tone: 'ok',
              text: `Reminder schedule refreshed · ${next.scheduled} armed for the next two days.`,
            },
      );
    } catch (error) {
      setStatus({
        tone: 'error',
        text: error instanceof Error ? error.message : 'Could not refresh the reminder schedule.',
      });
    } finally {
      setNotifyBusy(false);
    }
  }

  const handleConnect = async (allowCreate: boolean) => {
    setSyncBusy(true);
    try {
      const result = await connectSync(serverUrl, passphrase, allowCreate);
      setSyncInfo(await getSyncInfo());
      setPassphrase('');
      setConfirmCreate(false);
      setConfirmAction(null);
      setStatus({
        tone: 'ok',
        text: result.created ? 'New sync space created and linked.' : 'Connected. Your tasks are syncing.',
      });
    } catch (error) {
      setConfirmAction(null);
      if (error instanceof NewSyncSpaceError) {
        setConfirmCreate(true);
        setStatus({
          tone: 'warn',
          text: 'This passphrase has no data on the relay yet. Create a space to start syncing with it.',
        });
      } else {
        setStatus({
          tone: 'error',
          text: error instanceof Error ? error.message : 'Could not connect.',
        });
      }
    } finally {
      setSyncBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setSyncBusy(true);
    try {
      await resetFeedSchedule();
      if (settings.calendarFeed.enabled) {
        updateSettings({ calendarFeed: { ...settings.calendarFeed, enabled: false } });
      }
      await disconnectSync();
      setSyncInfo(null);
      setConfirmCreate(false);
      setStatus({
        tone: 'ok',
        text: 'Sync disconnected. Local data is untouched; the relay copy remains under the same passphrase.',
      });
    } catch (error) {
      setStatus({
        tone: 'error',
        text: error instanceof Error ? error.message : 'Could not disconnect sync.',
      });
    } finally {
      setSyncBusy(false);
      setConfirmAction(null);
    }
  };

  const patch = (partial: Partial<Settings>) => updateSettings(partial);

  const progress = settings.progress;
  const level = levelForXp(progress.xp);
  const streak = currentStreak(progress);
  const doneToday = progress.todayDate === todayISO() ? progress.todayCount : 0;
  const history = useMemo(() => completionsByDay(tasks, 14), [tasks]);
  const peak = Math.max(1, ...history.map((day) => day.count));
  const plannedToday = tasks.filter((task) => !task.completed && task.date === todayISO() && task.parentId === null).length;
  const backupScheduleDays = settings.backupReminderDays;
  const backupAgeDays = lastBackupAt ? Math.floor((Date.now() - lastBackupAt) / 86_400_000) : null;
  const backupStale =
    backupScheduleDays > 0 &&
    (lastBackupAt === 0 || (backupAgeDays !== null && backupAgeDays >= backupScheduleDays));

  function handleExport() {
    const backup = buildBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `tasker-backup-${todayISO()}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    const now = Date.now();
    try {
      localStorage.setItem('tasker-last-backup-at', String(now));
    } catch {
      /* storage can be unavailable in hardened browsers */
    }
    setLastBackupAt(now);
    setStatus({
      tone: 'ok',
      text: `Exported ${backup.tasks.length} tasks, ${backup.projects.length} projects and ${backup.categories.length} categories.`,
    });
  }

  async function handleImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as BackupFile;
      if (!parsed || parsed.app !== 'tasker' || !Array.isArray(parsed.tasks)) {
        throw new Error('This file is not a Tasker backup.');
      }
      setPendingImport(parsed);
    } catch (error) {
      setStatus({ tone: 'error', text: `Import failed: ${(error as Error).message}` });
    }
  }

  async function confirmImport(mode: 'replace' | 'merge') {
    if (!pendingImport) return;
    setBusy(true);
    try {
      if (mode === 'replace') {
        await restoreBackup(pendingImport);
        setStatus({ tone: 'ok', text: `Restored ${pendingImport.tasks.length} tasks (replaced local data).` });
      } else {
        const result = await mergeBackup(pendingImport);
        setStatus({
          tone: 'ok',
          text: `Merged backup: ${result.added} added, ${result.updated} updated, ${result.skipped} skipped.`,
        });
      }
      setPendingImport(null);
    } catch (error) {
      setStatus({ tone: 'error', text: `Import failed: ${(error as Error).message}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleReset() {
    setBusy(true);
    try {
      await resetEverything();
      setSyncInfo(null);
      setConfirmCreate(false);
      setStatus({
        tone: 'ok',
        text: 'All local data was erased. Sync was disconnected; the encrypted copy on the relay remains under the same passphrase.',
      });
    } catch (error) {
      setStatus({
        tone: 'error',
        text: error instanceof Error ? error.message : 'Could not reset local data.',
      });
    } finally {
      setBusy(false);
      setConfirmAction(null);
    }
  }

  return (
    <section className="view">
      <header className="view__header">
        <div>
          <h1 className="view__title">Settings</h1>
          <p className="view__subtitle">Appearance, progress, workspace and data</p>
        </div>
        <button type="button" className="button" onClick={onOpenManual}>
          Open manual
        </button>
      </header>

      {status && (
        <div
          ref={statusRef}
          className={`notice notice--${status.tone}`}
          role="status"
          aria-live="polite"
        >
          {status.text}
        </div>
      )}

      <div className="card">
        <h2 className="card__title">Appearance</h2>
        <div className="card__row">
          <div className="field">
            <span className="field__label">Theme</span>
            <div className="segmented" role="group" aria-label="Theme">
              {(
                [
                  ['nordic-light', 'Light'],
                  ['nordic-dark', 'Dark'],
                ] as const
              ).map(([theme, label]) => (
                <button
                  key={theme}
                  type="button"
                  className={`segmented__item${settings.theme === theme ? ' segmented__item--active' : ''}`}
                  aria-pressed={settings.theme === theme}
                  onClick={() => patch({ theme })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <h2 className="card__title">Progress</h2>
        <div className="progress-head">
          <div className="progress-level">
            <span className="progress-level__badge">{level.level}</span>
            <div>
              <strong>Level {level.level}</strong>
              <span className="muted">
                {level.into} / {level.needed} XP to level {level.level + 1}
              </span>
            </div>
          </div>
          <div className="progress-bar" aria-hidden="true">
            <span className="progress-bar__fill" style={{ width: `${Math.round(level.ratio * 100)}%` }} />
          </div>
        </div>

        <div className="stats">
          <span className="stat">
            <strong>{doneToday}</strong> done today
            {plannedToday > 0 && <span className="muted"> / {plannedToday} planned</span>}
          </span>
          <span className="stat">
            <strong>
              <FiTrendingUp aria-hidden="true" /> {streak}
            </strong>{' '}
            day streak
          </span>
          <span className="stat">
            <strong>{progress.bestStreak}</strong> best streak
          </span>
          <span className="stat">
            <strong>{progress.totalCompleted}</strong> completed all time
          </span>
          <span className="stat">
            <strong>{progress.xp}</strong> XP
          </span>
        </div>

        <div className="settings-chart" aria-label="Completions over the last 14 days">
          {history.map((day) => (
            <span
              key={day.date}
              className={`settings-chart__col${day.count > 0 ? ' settings-chart__col--filled' : ''}`}
              title={`${formatDateShort(day.date)} · ${day.count}`}
            >
              <span style={{ height: `${Math.max(4, (day.count / peak) * 100)}%` }} />
            </span>
          ))}
        </div>

        <div className="card__row">
          <label className="switch switch--boxed">
            <input
              type="checkbox"
              checked={settings.soundEnabled}
              onChange={(event) => patch({ soundEnabled: event.target.checked })}
            />
            <span>Completion chime</span>
          </label>
          <label className="switch switch--boxed">
            <input
              type="checkbox"
              checked={settings.hapticsEnabled}
              onChange={(event) => patch({ hapticsEnabled: event.target.checked })}
            />
            <span>Haptic feedback</span>
          </label>
        </div>

        <div className="hud__achievements">
          <span className="hud__section-title">
            Achievements
            <span className="hud__muted">
              {progress.unlocked.length}/{ACHIEVEMENTS.length}
            </span>
          </span>
          <div className="badge-grid">
            {ACHIEVEMENTS.map((achievement) => {
              const owned = progress.unlocked.includes(achievement.id);
              return (
                <span
                  key={achievement.id}
                  className={`badge${owned ? ' badge--owned' : ''}`}
                  title={achievement.description}
                >
                  <span aria-hidden="true">{owned ? achievement.icon : <FiLock />}</span>
                  {achievement.title}
                </span>
              );
            })}
          </div>
        </div>
      </div>

      <div className="card">
        <h2 className="card__title">Categories &amp; projects</h2>
        <p className="card__hint">
          Categories group projects; projects group tasks. Every task can nest subtasks to any depth.
        </p>
        {categories.length === 0 && <p className="muted">No categories yet.</p>}
        <ul className="settings-list">
          {categories.map((category) => (
            <li key={category.id} className="settings-list__row">
              <span className="dot" style={{ background: category.color }} />
              <span className="settings-list__label">{category.name}</span>
              <span className="muted">
                {projects.filter((project) => project.categoryId === category.id).length} projects
              </span>
              <button
                type="button"
                className="link-button"
                onClick={() => setCategoryDialog({ kind: 'menu', category })}
              >
                manage
              </button>
            </li>
          ))}
        </ul>
        <div className="card__actions">
          <button
            type="button"
            className="button"
            onClick={() => setCategoryDialog({ kind: 'create' })}
          >
            New category
          </button>
        </div>
      </div>

      <div className="card">
        <h2 className="card__title">Data</h2>
        <p className="card__hint">
          Everything is stored locally in IndexedDB. Export a JSON snapshot to back up, import it to
          restore. Import replaces the current state.
        </p>
        <div className="stats">
          <span className="stat">
            <strong>{tasks.length}</strong> tasks
          </span>
          <span className="stat">
            <strong>{projects.length}</strong> projects
          </span>
          <span className="stat">
            <strong>{categories.length}</strong> categories
          </span>
          <span className="stat">
            <strong>{places.length}</strong> places
          </span>
        </div>
        <label className="field field--inline">
          <span className="field__label">Backup reminder</span>
          <select
            className="input"
            value={settings.backupReminderDays}
            onChange={(event) => updateSettings({ backupReminderDays: Number(event.target.value) })}
          >
            <option value={0}>Off</option>
            <option value={7}>Every 7 days</option>
            <option value={14}>Every 14 days</option>
            <option value={30}>Every 30 days</option>
          </select>
        </label>
        {backupStale && (
          <div className="backup-reminder" role="status">
            <span>
              {lastBackupAt
                ? `Your last backup was ${backupAgeDays} day${backupAgeDays === 1 ? '' : 's'} ago. Export a fresh copy to keep your tasks safe.`
                : 'You have not exported a backup yet. Save a JSON copy of your workspace.'}
            </span>
            <button type="button" className="button" onClick={handleExport}>
              Back up now
            </button>
          </div>
        )}
        <div className="card__actions">
          <button type="button" className="button button--primary" onClick={handleExport}>
            Export JSON
          </button>
          <button type="button" className="button" onClick={() => fileInput.current?.click()} disabled={busy}>
            Import JSON
          </button>
          <button
            type="button"
            className="button button--danger"
            onClick={() => setConfirmAction('reset')}
            disabled={busy}
          >
            Reset app
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => void handleImport(event)}
        />
      </div>

      <div className="card">
        <h2 className="card__title">Trash</h2>
        <p className="card__hint">
          Deleted tasks, projects and categories stay here so you can restore them. Trash is
          device-local.
        </p>
        {trash.length === 0 ? (
          <p className="muted">Trash is empty.</p>
        ) : (
          <>
            <div className="trash-list">
              {trash.map((item) => (
                <div className="trash-row" key={item.id}>
                  <div className="trash-row__label">
                    {item.label}
                    <span className="trash-row__meta">
                      {' '}
                      · {item.kind} · {new Date(item.deletedAt).toLocaleDateString()}
                    </span>
                  </div>
                  <button type="button" className="link-button" onClick={() => restoreTrash(item.id)}>
                    Restore
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => removeTrash(item.id)}
                  >
                    Delete forever
                  </button>
                </div>
              ))}
            </div>
            <div className="card__actions">
              <button type="button" className="button button--danger" onClick={clearTrash}>
                Empty trash
              </button>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <h2 className="card__title">Sync</h2>
        <p className="card__hint">
          Optional end-to-end encrypted sync through your own relay. Your passphrase never leaves
          this device; only ciphertext is stored on the server. Tasks, projects, settings, XP,
          streaks and achievements all follow you. Lose the passphrase and the sync space cannot
          be recovered.
        </p>

        {syncInfo ? (
          <>
            <dl className="about">
              <div>
                <dt>Relay</dt>
                <dd>{syncInfo.serverUrl}</dd>
              </div>
              <div>
                <dt>Space</dt>
                <dd className="sync-fingerprint">{syncInfo.fingerprint}</dd>
              </div>
              <div>
                <dt>This device</dt>
                <dd className="sync-fingerprint">{syncInfo.deviceId}</dd>
              </div>
              <div>
                <dt>Last sync</dt>
                <dd>{syncInfo.lastSyncAt ? new Date(syncInfo.lastSyncAt).toLocaleString() : 'Not yet'}</dd>
              </div>
              <div>
                <dt>Last push / pull</dt>
                <dd>
                  {syncStatus.lastPushedAt ? new Date(syncStatus.lastPushedAt).toLocaleTimeString() : '—'}
                  {' / '}
                  {syncStatus.lastPulledAt ? new Date(syncStatus.lastPulledAt).toLocaleTimeString() : '—'}
                </dd>
              </div>
              <div>
                <dt>Conflicts (kept local)</dt>
                <dd>{syncStatus.conflicts}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  {syncStatus.state === 'syncing'
                    ? 'Syncing…'
                    : syncStatus.state === 'error'
                      ? 'Needs attention'
                      : 'Up to date'}
                  {syncStatus.pending > 0 ? ` · ${syncStatus.pending} queued` : ''}
                </dd>
              </div>
            </dl>
            {syncStatus.error && <p className="card__hint">{syncStatus.error}</p>}
            <div className="card__actions">
              <button
                type="button"
                className="button button--primary"
                onClick={() => void syncNow()}
                disabled={syncStatus.state === 'syncing'}
              >
                Sync now
              </button>
              <button
                type="button"
                className="button"
                onClick={() => setConfirmAction('disconnect')}
                disabled={syncBusy}
              >
                Disconnect
              </button>
            </div>
            <div className="sync-preview">
              <span className="field__label">Merge preview — queued local changes ({syncPreview.pending})</span>
              {syncPreview.items.length === 0 ? (
                <p className="muted">Nothing queued; local and remote match.</p>
              ) : (
                <ul className="sync-preview__list">
                  {syncPreview.items.map((item, index) => (
                    <li key={`${item.entityType}-${index}`}>
                      <span className="chip chip--ghost">{item.entityType}</span>{' '}
                      {item.deleted ? 'Delete ' : ''}
                      {item.label}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <details className="sync-log">
              <summary>Sync activity &amp; conflict history</summary>
              <p className="card__hint">
                Devices seen: {syncDevices.length}
                {syncDevices.length > 0
                  ? ` · ${syncDevices
                      .slice(0, 4)
                      .map((device) => `${device.id} (${new Date(device.lastSeen).toLocaleTimeString()})`)
                      .join(', ')}`
                  : ''}
              </p>
              {syncLog.length === 0 ? (
                <p className="muted">No sync activity recorded yet.</p>
              ) : (
                <ul className="sync-log__list">
                  {syncLog.slice(0, 20).map((event, index) => (
                    <li key={`${event.at}-${index}`} className={`sync-log__item sync-log__item--${event.kind}`}>
                      <span>{new Date(event.at).toLocaleString()}</span> {event.text}
                    </li>
                  ))}
                </ul>
              )}
            </details>
          </>
        ) : (
          <div className="sync-form">
            <label className="field">
              <span className="field__label">Relay URL</span>
              <input
                className="input"
                type="url"
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder="https://tasker-api.example.com"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span className="field__label">Passphrase</span>
              <input
                className="input"
                type="password"
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
                placeholder="At least 8 characters"
                autoComplete="new-password"
              />
            </label>
            <div className="card__actions">
              <button
                type="button"
                className="button button--primary"
                onClick={() => void handleConnect(false)}
                disabled={syncBusy || passphrase.trim().length < 8}
              >
                Connect
              </button>
              {confirmCreate && (
                <button
                  type="button"
                  className="button button--danger"
                  onClick={() => setConfirmAction('create')}
                  disabled={syncBusy}
                >
                  Create new space
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <h2 className="card__title">
          <FiBell aria-hidden="true" /> Notifications
        </h2>
        <p className="card__hint">
          Tasker publishes reminders straight to <a href="https://ntfy.sh" target="_blank" rel="noreferrer">ntfy</a>.
          Install the ntfy app on your phone or desktop and subscribe to the same topic. Tasks with a
          time remind you at that exact time; tasks with a date but no time use the per-day schedule
          below.
        </p>

        <div className="card__row">
          <label className="switch switch--boxed">
            <input
              type="checkbox"
              checked={settings.notifications.enabled}
              onChange={(event) => patchNotifications({ enabled: event.target.checked })}
            />
            <span>Enable ntfy reminders</span>
          </label>

          <label className="field">
            <span className="field__label">Time zone</span>
            <div className="field__row">
              <input
                className="input"
                list="tasker-timezones"
                value={settings.timezone}
                onChange={(event) => updateSettings({ timezone: event.target.value })}
                placeholder="Europe/Madrid"
                spellCheck={false}
                autoComplete="off"
              />
              <button
                type="button"
                className="button"
                onClick={() => updateSettings({ timezone: deviceTimezone() })}
              >
                Device
              </button>
            </div>
            <datalist id="tasker-timezones">
              {timezones.map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
            <span className="notification-hint">
              {timezoneValid
                ? `Now: ${formatInTimezone(Date.now(), settings.timezone)}`
                : 'Unknown zone — use an IANA name such as Europe/Madrid.'}
            </span>
          </label>

          <label className="field">
            <span className="field__label">All-day reminders</span>
            <select
              className="input"
              value={settings.notifications.allDayCount}
              onChange={(event) =>
                patchNotifications({ allDayCount: Number(event.target.value) })
              }
            >
              {[1, 2, 3, 4, 5].map((count) => (
                <option key={count} value={count}>
                  {count}× per day
                </option>
              ))}
            </select>
            <span className="notification-hint">At {allDayTimes.map(formatTime).join(', ')}</span>
          </label>
        </div>

        <div className="sync-form">
          <label className="field">
            <span className="field__label">ntfy server</span>
            <input
              className="input"
              type="url"
              value={settings.notifications.serverUrl}
              onChange={(event) => patchNotifications({ serverUrl: event.target.value })}
              placeholder="https://ntfy.sh"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span className="field__label">Topic</span>
            <input
              className="input"
              value={settings.notifications.topic}
              onChange={(event) => patchNotifications({ topic: event.target.value })}
              placeholder="tasker-8f3k2m"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span className="field__label">Access token · optional</span>
            <input
              className={`input${tokenWarning ? ' input--warn' : ''}`}
              type="password"
              value={settings.notifications.token}
              onChange={(event) => patchNotifications({ token: event.target.value })}
              onBlur={(event) =>
                patchNotifications({ token: normalizeNtfyToken(event.target.value) })
              }
              placeholder="tk_…"
              autoComplete="new-password"
            />
            {tokenWarning && <span className="field__warning">{tokenWarning}</span>}
          </label>
        </div>

        <p className="card__hint">
          The topic works like a password. Use a long random topic, or self-host ntfy and require an
          access token. Reminders are armed two days ahead and refreshed whenever Tasker opens, so
          longer-range tasks need the app to be opened occasionally. The token is included in JSON
          backups and encrypted sync. Publishing directly to <code>ntfy.sh</code> from a browser is
          blocked by ntfy.sh; use a self-hosted server for reminders.
          Deterministic sequence IDs make multi-device scheduling idempotent — devices replace the
          same scheduled message instead of creating duplicates.
        </p>

        <div className="notification-status">
          <span>
            {notifyStatus.state === 'scheduling'
              ? 'Scheduling reminders…'
              : notifyStatus.state === 'error'
                ? 'Reminder delivery needs attention'
                : !settings.notifications.enabled
                  ? 'Reminders are off'
                  : !notificationTargetValid
                    ? 'Add a valid ntfy server and topic to start'
                    : notifyStatus.scheduled > 0
                      ? `${notifyStatus.scheduled} reminder${notifyStatus.scheduled === 1 ? '' : 's'} armed for the next two days`
                      : 'No upcoming reminders in the next two days'}
          </span>
          {notifyStatus.lastSyncAt > 0 && (
            <span className="muted">
              Refreshed {new Date(notifyStatus.lastSyncAt).toLocaleTimeString()}
            </span>
          )}
        </div>
        {notifyStatus.error && <p className="notification-error">{notifyStatus.error}</p>}

        <div className="card__actions">
          <button
            type="button"
            className="button button--primary"
            onClick={() => void handleTestNotification()}
            disabled={notifyBusy || !notificationTargetValid}
          >
            Send test notification
          </button>
          <button
            type="button"
            className="button"
            onClick={() => void handleRefreshNotifications()}
            disabled={notifyBusy}
          >
            Refresh schedule
          </button>
        </div>
      </div>

      <div className="card">
        <h2 className="card__title">
          <FiCalendar aria-hidden="true" /> Calendar feed
        </h2>
        <p className="card__hint">
          Subscribe to your open tasks as an iCal calendar in Google Calendar, Apple Calendar or
          another app. The feed includes dated open tasks and expands repeating tasks{' '}
          {FEED_HORIZON_DAYS} days ahead; completed tasks are hidden. It is published through your
          Sync relay while Tasker is open, so Sync must be connected.
        </p>
        {!syncInfo && (
          <p className="card__hint">Connect Sync above to enable the calendar feed.</p>
        )}
        <div className="card__row">
          <label className="switch switch--boxed">
            <input
              type="checkbox"
              checked={settings.calendarFeed.enabled}
              disabled={!syncInfo || feedBusy}
              onChange={(event) => handleToggleFeed(event.target.checked)}
            />
            <span>Enable calendar feed</span>
          </label>
        </div>

        {settings.calendarFeed.enabled && feedUrl && (
          <>
            <label className="field">
              <span className="field__label">Feed URL</span>
              <div className="field__row">
                <input
                  className="input"
                  value={feedUrl}
                  readOnly
                  onFocus={(event) => event.currentTarget.select()}
                />
                <button
                  type="button"
                  className="button"
                  onClick={() => void handleCopyFeed(feedUrl)}
                >
                  Copy
                </button>
              </div>
              <span className="notification-hint">
                Google Calendar: Settings → Add calendar → From URL. Apple Calendar: File → New
                Calendar Subscription. Anyone with this URL can read your task titles — treat it
                like a password and rotate it if it leaks.
              </span>
            </label>

            <div className="notification-status">
              <span>
                {feedStatus.state === 'publishing'
                  ? 'Publishing calendar feed…'
                  : feedStatus.state === 'error'
                    ? 'Calendar feed needs attention'
                    : feedStatus.publishedAt > 0
                      ? 'Calendar feed published'
                      : 'Calendar feed is ready to publish'}
              </span>
              {feedStatus.publishedAt > 0 && (
                <span className="muted">
                  Published {new Date(feedStatus.publishedAt).toLocaleTimeString()}
                </span>
              )}
            </div>
            {feedStatus.error && <p className="notification-error">{feedStatus.error}</p>}

            <div className="card__actions">
              <button
                type="button"
                className="button button--primary"
                onClick={() => void handlePublishFeed()}
                disabled={feedBusy || !syncInfo}
              >
                Publish now
              </button>
              <button
                type="button"
                className="button"
                onClick={() => setConfirmAction('rotate-feed')}
                disabled={feedBusy}
              >
                Rotate URL
              </button>
            </div>
            <p className="card__hint">
              Turning the feed off removes it from the relay; turning it back on reuses the same URL.
              Rotating URL invalidates the old one — update your calendar subscription.
            </p>
          </>
        )}
        {!settings.calendarFeed.enabled && feedStatus.error && (
          <p className="notification-error">{feedStatus.error}</p>
        )}
      </div>

      <div className="card">
        <h2 className="card__title">About</h2>
        <dl className="about">
          <div>
            <dt>Version</dt>
            <dd>{__APP_VERSION__}</dd>
          </div>
          <div>
            <dt>Build mode</dt>
            <dd>{__APP_MODE__}</dd>
          </div>
          <div>
            <dt>Built</dt>
            <dd>{new Date(__BUILD_TIME__).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Storage</dt>
            <dd>IndexedDB (local-first)</dd>
          </div>
        </dl>
      </div>

      {categoryDialog?.kind === 'menu' && (
        <Dialog
          title={categoryDialog.category.name}
          onClose={() => setCategoryDialog(null)}
          className="modal--confirm"
          footer={
            <button type="button" className="button" onClick={() => setCategoryDialog(null)}>
              Close
            </button>
          }
        >
          <div className="dialog-menu">
            <button
              type="button"
              className="button"
              onClick={() =>
                setCategoryDialog({ kind: 'rename', category: categoryDialog.category })
              }
            >
              Rename category
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                const { category } = categoryDialog;
                const index = CATEGORY_COLORS.indexOf(category.color);
                updateCategory(category.id, {
                  color: CATEGORY_COLORS[(index + 1) % CATEGORY_COLORS.length],
                });
                setCategoryDialog(null);
              }}
            >
              Change colour
            </button>
            <button
              type="button"
              className="button button--danger"
              onClick={() =>
                setCategoryDialog({ kind: 'delete', category: categoryDialog.category })
              }
            >
              Delete category
            </button>
          </div>
        </Dialog>
      )}
      {categoryDialog?.kind === 'create' && (
        <PromptDialog
          title="New category"
          label="Category name"
          placeholder="Work, Personal"
          confirmLabel="Create category"
          onSubmit={(name) => {
            createCategory(name);
            setCategoryDialog(null);
          }}
          onCancel={() => setCategoryDialog(null)}
        />
      )}
      {categoryDialog?.kind === 'rename' && (
        <PromptDialog
          title="Rename category"
          label="Category name"
          initialValue={categoryDialog.category.name}
          confirmLabel="Save name"
          onSubmit={(name) => {
            updateCategory(categoryDialog.category.id, { name });
            setCategoryDialog(null);
          }}
          onCancel={() => setCategoryDialog(null)}
        />
      )}
      {categoryDialog?.kind === 'delete' && (
        <ConfirmDialog
          title="Delete category?"
          message={`Delete “${categoryDialog.category.name}”? Its projects move to Uncategorised.`}
          confirmLabel="Delete category"
          danger
          onConfirm={() => {
            const name = categoryDialog.category.name;
            const trashId = deleteCategory(categoryDialog.category.id);
            if (trashId) {
              offerUndo('Deleted category', `“${name}”`, () => restoreTrash(trashId));
            }
            setCategoryDialog(null);
          }}
          onCancel={() => setCategoryDialog(null)}
        />
      )}

      {pendingImport && (
        <Dialog
          title="Import backup"
          onClose={() => setPendingImport(null)}
          className="modal--confirm"
          footer={
            <>
              <button type="button" className="button" onClick={() => setPendingImport(null)} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className="button"
                onClick={() => void confirmImport('merge')}
                disabled={busy}
              >
                Merge
              </button>
              <button
                type="button"
                className="button button--danger"
                onClick={() => void confirmImport('replace')}
                disabled={busy}
              >
                Replace all
              </button>
            </>
          }
        >
          <p>
            This backup contains {pendingImport.tasks.length} tasks, {pendingImport.projects?.length ?? 0}{' '}
            projects, {pendingImport.categories?.length ?? 0} categories and {pendingImport.places?.length ?? 0}{' '}
            places.
          </p>
          <p className="card__hint">
            <strong>Merge</strong> adds missing items and keeps newer local edits; <strong>Replace all</strong>{' '}
            overwrites everything on this device.
          </p>
        </Dialog>
      )}

      {confirmAction === 'disconnect' && (
        <ConfirmDialog
          title="Disconnect sync?"
          message="Local data stays on this device. The encrypted copy on the relay remains under the same passphrase."
          confirmLabel="Disconnect"
          busy={syncBusy}
          onConfirm={() => void handleDisconnect()}
          onCancel={() => setConfirmAction(null)}
        />
      )}
      {confirmAction === 'reset' && (
        <ConfirmDialog
          title="Reset Tasker?"
          message="This erases every task, project, category and setting on this device. Sync will be disconnected; the encrypted copy on the relay remains under the same passphrase."
          confirmLabel="Reset app"
          danger
          busy={busy}
          onConfirm={() => void handleReset()}
          onCancel={() => setConfirmAction(null)}
        />
      )}
      {confirmAction === 'create' && (
        <ConfirmDialog
          title="Create a new sync space?"
          message="This passphrase has no data on the relay yet. Create a space to start syncing with it? The encrypted copy will live on the relay under this passphrase."
          confirmLabel="Create new space"
          busy={syncBusy}
          onConfirm={() => void handleConnect(true)}
          onCancel={() => setConfirmAction(null)}
        />
      )}
      {confirmAction === 'rotate-feed' && (
        <ConfirmDialog
          title="Rotate calendar feed URL?"
          message="The old feed URL stops working and any calendar subscribed to it will stop updating until you add the new URL."
          confirmLabel="Rotate URL"
          danger
          onConfirm={handleRotateFeed}
          onCancel={() => setConfirmAction(null)}
        />
      )}
    </section>
  );
}
