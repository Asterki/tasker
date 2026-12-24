/**
 * Tasks view — a sortable, filterable, nestable list with debounced live search.
 *
 * The landing scope (`scheduled`) shows every dated task grouped by the day it
 * sits on, so the app opens with the whole plan rather than just today.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, Ref } from 'react';
import type { Priority, SavedView, Task } from '../domain/types';
import { formatDate, relativeDayLabel, todayISO } from '../domain/date';
import { useProjectMap, useTaskChildren, useTasker } from '../state/store';
import { createId } from '../db/database';
import { useDebouncedValue } from '../state/hooks';
import { DEFAULT_FILTERS, FilterBar, type FilterState, type GroupKey } from '../components/FilterBar';
import { PromptDialog } from '../components/PromptDialog';
import { useCelebration } from '../components/Celebration';
import { QuickAdd } from '../components/QuickAdd';
import { TaskTree } from '../components/TaskTree';
import type { TaskScope } from '../state/navigation';

interface TasksViewProps {
  title: string;
  subtitle?: string;
  scope: TaskScope;
  projectId?: string | null;
  categoryId?: string | null;
  place?: string | null;
  onOpenTask: (task: Task) => void;
  searchInputRef?: Ref<HTMLInputElement>;
  quickAddInputRef?: Ref<HTMLInputElement>;
  focusTarget?: 'quickadd' | 'search' | null;
  onFocusHandled?: () => void;
  /** Landing view only, and only when a keyboard is welcome. */
  autoFocusQuickAdd?: boolean;
}

const PRIORITY_GROUP_LABEL: Record<Priority, string> = {
  1: 'P1 · Urgent',
  2: 'P2 · High',
  3: 'P3 · Medium',
  4: 'P4 · None',
};

function byDate(a: Task, b: Task): number {
  if (a.date === b.date) {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    if (a.time === b.time) return a.priority - b.priority;
    if (!a.time) return -1;
    if (!b.time) return 1;
    return a.time < b.time ? -1 : 1;
  }
  if (!a.date) return 1;
  if (!b.date) return -1;
  return a.date < b.date ? -1 : 1;
}

function sortTasks(tasks: Task[], sort: FilterState['sort']): Task[] {
  const copy = [...tasks];
  switch (sort) {
    case 'date':
      return copy.sort(byDate);
    case 'priority':
      return copy.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        return byDate(a, b);
      });
    case 'created':
      return copy.sort((a, b) => b.createdAt - a.createdAt);
    case 'alpha':
      return copy.sort((a, b) => a.title.localeCompare(b.title));
    case 'manual':
    default:
      return copy.sort((a, b) => a.order - b.order);
  }
}

interface TaskGroup {
  key: string;
  label: string;
  /** Used to order the groups themselves. */
  sortKey: string;
  tasks: Task[];
}

export function TasksView({
  title,
  subtitle,
  scope,
  projectId,
  categoryId,
  place,
  onOpenTask,
  searchInputRef,
  quickAddInputRef,
  focusTarget,
  onFocusHandled,
  autoFocusQuickAdd,
}: TasksViewProps) {
  const {
    tasks,
    projects,
    categories,
    settings,
    updateSettings,
    addTag,
    moveTaskTo,
    updateTask,
    toggleComplete,
    deleteTasks,
    restoreTrash,
  } = useTasker();
  const projectMap = useProjectMap();
  const childrenMap = useTaskChildren();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [tagPromptOpen, setTagPromptOpen] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const { offerUndo } = useCelebration();
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null);
  const dragIdRef = useRef<string | null>(null);
  const dropRef = useRef<{ id: string; position: 'before' | 'after' } | null>(null);
  dragIdRef.current = dragId;
  dropRef.current = dropTarget;
  const debouncedSearch = useDebouncedValue(filters.search, 200);
  const searchRef = useRef<HTMLInputElement>(null);
  const quickRef = useRef<HTMLInputElement>(null);

  // Reset per-project filters when the scope changes.
  useEffect(() => {
    setTagFilter(null);
    setSelectedIds(new Set());
    setSelecting(false);
  }, [projectId, scope, categoryId, place]);

  // The shell asks the view to focus a field after a shortcut or button press.
  useEffect(() => {
    if (!focusTarget) return;
    const target = focusTarget === 'search' ? searchRef : quickRef;
    target.current?.focus();
    onFocusHandled?.();
  }, [focusTarget, onFocusHandled]);

  // Pointer-driven manual reordering (works with touch as well as mouse).
  useEffect(() => {
    if (!dragId) return;

    function targetAt(event: PointerEvent) {
      const node = document.elementFromPoint(event.clientX, event.clientY);
      const row = node?.closest<HTMLElement>('[data-task-id]');
      const id = row?.dataset.taskId;
      if (!row || !id || id === dragIdRef.current) return null;
      const rect = row.getBoundingClientRect();
      const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      return { id, position } as const;
    }

    function handleMove(event: PointerEvent) {
      const next = targetAt(event);
      setDropTarget((current) =>
        current?.id === next?.id && current?.position === next?.position ? current : next,
      );
    }

    function handleUp() {
      const source = dragIdRef.current;
      const target = dropRef.current;
      if (source && target && source !== target.id) {
        moveTaskTo(source, target.id, target.position);
      }
      dragIdRef.current = null;
      dropRef.current = null;
      setDragId(null);
      setDropTarget(null);
    }

    window.addEventListener('pointermove', handleMove, { passive: true });
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [dragId, moveTaskTo]);

  function startReorder(taskId: string, event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    dragIdRef.current = taskId;
    dropRef.current = null;
    setDragId(taskId);
    setDropTarget(null);
  }

  const project = scope === 'project' ? projectMap.get(projectId ?? '') ?? null : null;
  const category = scope === 'category' && categoryId ? categories.find((c) => c.id === categoryId) : null;
  const categoryProjectIds = useMemo(
    () =>
      scope === 'category'
        ? new Set(projects.filter((item) => item.categoryId === categoryId).map((item) => item.id))
        : null,
    [scope, projects, categoryId],
  );

  const scoped = useMemo(() => {
    const today = todayISO();
    switch (scope) {
      case 'scheduled':
        return tasks.filter((task) => !task.completed && task.date !== null);
      case 'today':
        return tasks.filter((task) => !task.completed && task.date === today);
      case 'upcoming':
        return tasks.filter((task) => !task.completed && task.date !== null && task.date > today);
      case 'inbox':
        return tasks.filter((task) => !task.completed && task.projectId === null && task.parentId === null);
      case 'completed':
        return tasks.filter((task) => task.completed);
      case 'project':
        return tasks.filter((task) => !task.completed && task.projectId === projectId);
      case 'category':
        return tasks.filter(
          (task) => !task.completed && task.projectId !== null && categoryProjectIds?.has(task.projectId),
        );
      case 'place':
        return tasks.filter((task) => !task.completed && (task.place ?? '') === (place ?? ''));
      case 'all':
      default:
        return tasks.filter((task) => !task.completed);
    }
  }, [tasks, scope, projectId, categoryId, place, categoryProjectIds]);

  const visible = useMemo(() => {
    const needle = debouncedSearch.trim().toLowerCase();
    const filtered = scoped.filter((task) => {
      if (scope !== 'completed' && !filters.showCompleted && task.completed) return false;
      if (scope === 'completed' && !task.completed) return false;
      if (filters.priority !== 'all' && task.priority !== filters.priority) return false;
      if (tagFilter && !task.tags.includes(tagFilter)) return false;
      if (!needle) return true;
      const projectName = task.projectId ? projectMap.get(task.projectId)?.name ?? '' : '';
      return `${task.title} ${task.notes} ${task.place ?? ''} ${projectName} ${task.tags.join(' ')} ${task.lane}`
        .toLowerCase()
        .includes(needle);
    });
    return sortTasks(filtered, filters.sort);
  }, [scoped, filters, debouncedSearch, projectMap, scope, tagFilter]);

  // Only render roots; a task whose parent is also visible is nested under it.
  const roots = useMemo(() => {
    const ids = new Set(visible.map((task) => task.id));
    return visible.filter((task) => !task.parentId || !ids.has(task.parentId));
  }, [visible]);

  const groups = useMemo(
    () => groupTasks(roots, filters.groupBy, projectMap),
    [roots, filters.groupBy, projectMap],
  );

  const defaultProjectId = scope === 'project' ? projectId ?? null : null;

  function applySavedView(view: SavedView) {
    setTagFilter(null);
    setFilters({
      search: view.search,
      sort: view.sort,
      groupBy: view.groupBy,
      priority: view.priority,
      showCompleted: view.showCompleted,
    });
  }

  const viewScope =
    scope === 'project'
      ? `project:${projectId ?? ''}`
      : scope === 'category'
        ? `category:${categoryId ?? 'uncategorised'}`
        : scope === 'place'
          ? `place:${place ?? ''}`
          : `list:${scope}`;

  function saveCurrentView(name: string) {
    const view: SavedView = {
      id: createId('view'),
      name,
      scope: viewScope,
      search: filters.search,
      sort: filters.sort,
      groupBy: filters.groupBy,
      priority: filters.priority,
      showCompleted: filters.showCompleted,
    };
    updateSettings({ savedViews: [...settings.savedViews, view] });
  }

  function removeSavedView(id: string) {
    updateSettings({ savedViews: settings.savedViews.filter((view) => view.id !== id) });
  }

  const isViewActive = (view: SavedView) =>
    view.search === filters.search &&
    view.sort === filters.sort &&
    view.groupBy === filters.groupBy &&
    view.priority === filters.priority &&
    view.showCompleted === filters.showCompleted;

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const selectedTasks = tasks.filter((task) => selectedIds.has(task.id));

  function bulkComplete() {
    for (const task of selectedTasks) {
      if (!task.completed) toggleComplete(task.id);
    }
    setSelectedIds(new Set());
  }

  function bulkPriority(priority: Priority) {
    for (const task of selectedTasks) updateTask(task.id, { priority });
    setSelectedIds(new Set());
  }

  function bulkMove(projectIdValue: string | null) {
    for (const task of selectedTasks) updateTask(task.id, { projectId: projectIdValue });
    setSelectedIds(new Set());
  }

  function bulkReschedule(date: string) {
    if (!date) return;
    for (const task of selectedTasks) updateTask(task.id, { date, endDate: date });
    setSelectedIds(new Set());
  }

  function bulkDelete() {
    const count = selectedTasks.length;
    if (count === 0) return;
    const trashId = deleteTasks([...selectedIds]);
    if (trashId) offerUndo('Deleted', `${count} task${count === 1 ? '' : 's'}`, () => restoreTrash(trashId));
    setSelectedIds(new Set());
  }

  return (
    <section className="view">
      <header className="view__header">
        <div>
          {project && <span className="view__eyebrow" style={{ color: project.color }} />}
          <h1 className="view__title">{title}</h1>
          <p className="view__subtitle">
            {subtitle ??
              `${visible.length} task${visible.length === 1 ? '' : 's'}${
                category ? ` · ${category.name}` : ''
              }`}
          </p>
        </div>
        <div className="view__actions">
          <button
            type="button"
            className={`button${selecting ? ' button--active' : ''}`}
            onClick={() => {
              setSelecting((value) => !value);
              setSelectedIds(new Set());
            }}
          >
            {selecting ? 'Done' : 'Select'}
          </button>
        </div>
      </header>

      {scope !== 'completed' && (
        <QuickAdd
          projectId={defaultProjectId}
          autoFocus={autoFocusQuickAdd}
          inputRef={quickAddInputRef ?? quickRef}
          placeholder={
            project ? `Add to ${project.name}…` : 'Add a task anywhere — “Review PR @work tomorrow !1 #UNAH”'
          }
        />
      )}

      {project && project.tags.length > 0 && (
        <div className="tag-filter">
          <button
            type="button"
            className="link-button"
            onClick={() => setTagPromptOpen(true)}
          >
            + tag
          </button>
          {project.tags.map((tag) => {
            const active = tagFilter === tag.name;
            return (
              <button
                key={tag.id}
                type="button"
                className={`chip chip--toggle${active ? ' chip--on' : ''}`}
                onClick={() => setTagFilter(active ? null : tag.name)}
                aria-pressed={active}
              >
                <span className="dot" style={{ background: tag.color }} />
                {tag.name}
              </button>
            );
          })}
        </div>
      )}

      <div className="saved-views">
        {settings.savedViews
          .filter((view) => view.scope === viewScope || view.scope === 'all')
          .map((view) => {
          const active = isViewActive(view);
          return (
            <span className="saved-view" key={view.id}>
              <button
                type="button"
                className={`chip chip--toggle${active ? ' chip--on' : ''}`}
                onClick={() => applySavedView(view)}
                aria-pressed={active}
              >
                {view.name}
              </button>
              <button
                type="button"
                className="saved-view__remove"
                onClick={() => removeSavedView(view.id)}
                aria-label={`Delete saved view ${view.name}`}
              >
                ×
              </button>
            </span>
          );
        })}
        <button type="button" className="link-button" onClick={() => setSaveViewOpen(true)}>
          + Save view
        </button>
      </div>

      <FilterBar filters={filters} onChange={setFilters} resultCount={visible.length} inputRef={searchInputRef ?? searchRef} />

      {selecting && (
        <div className="bulk-bar" role="toolbar" aria-label="Bulk task actions">
          <span className="bulk-bar__count">{selectedIds.size} selected</span>
          <button
            type="button"
            className="link-button"
            onClick={() =>
              setSelectedIds(
                selectedIds.size === visible.length
                  ? new Set()
                  : new Set(visible.map((task) => task.id)),
              )
            }
          >
            {selectedIds.size === visible.length ? 'Clear' : 'Select all'}
          </button>
          <button type="button" className="button" disabled={selectedIds.size === 0} onClick={bulkComplete}>
            Complete
          </button>
          <select
            className="input bulk-bar__select"
            value=""
            disabled={selectedIds.size === 0}
            onChange={(event) => {
              if (event.target.value) bulkPriority(Number(event.target.value) as Priority);
            }}
            aria-label="Set priority"
          >
            <option value="">Priority…</option>
            {[1, 2, 3, 4].map((priority) => (
              <option key={priority} value={priority}>
                !{priority}
              </option>
            ))}
          </select>
          <select
            className="input bulk-bar__select"
            value="__placeholder"
            disabled={selectedIds.size === 0}
            onChange={(event) => {
              const value = event.target.value;
              if (value === '__placeholder') return;
              bulkMove(value === '__inbox' ? null : value);
            }}
            aria-label="Move to project"
          >
            <option value="__placeholder">Move to…</option>
            <option value="__inbox">Inbox (no project)</option>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <input
            className="input bulk-bar__select"
            type="date"
            disabled={selectedIds.size === 0}
            aria-label="Reschedule selected tasks"
            onChange={(event) => bulkReschedule(event.target.value)}
          />
          <button
            type="button"
            className="button button--danger"
            disabled={selectedIds.size === 0}
            onClick={bulkDelete}
          >
            Delete
          </button>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="empty">
          <p className="empty__title">Nothing here yet</p>
          <p className="empty__hint">
            {scope === 'completed'
              ? 'Completed tasks will appear here.'
              : 'Add a task above — try “Ship the release #Tasker tomorrow !1 @desk”.'}
          </p>
        </div>
      ) : (
        <div className="groups">
          {groups.map((group) => (
            <section className="group" key={group.key}>
              {filters.groupBy !== 'none' && (
                <header className="group__header">
                  <span className="group__title">{group.label}</span>
                  <span className="group__count">{group.tasks.length}</span>
                </header>
              )}
              <TaskTree
                tasks={group.tasks}
                childrenMap={childrenMap}
                onOpenTask={onOpenTask}
                showProject={scope !== 'project'}
                onReorderStart={
                  filters.sort === 'manual' ? (task, event) => startReorder(task.id, event) : undefined
                }
                reorder={{
                  draggingId: dragId,
                  dropTargetId: dropTarget?.id ?? null,
                  dropPosition: dropTarget?.position ?? null,
                }}
                selectable={selecting}
                selectedIds={selectedIds}
                onToggleSelect={toggleSelect}
              />
            </section>
          ))}
        </div>
      )}

      {tagPromptOpen && project && (
        <PromptDialog
          title="New tag"
          label="Tag name"
          confirmLabel="Add tag"
          onSubmit={(name) => {
            addTag(project.id, name);
            setTagPromptOpen(false);
          }}
          onCancel={() => setTagPromptOpen(false)}
        />
      )}

      {saveViewOpen && (
        <PromptDialog
          title="Save current view"
          label="View name"
          placeholder="Today urgent, Deep work…"
          confirmLabel="Save view"
          onSubmit={(name) => {
            saveCurrentView(name);
            setSaveViewOpen(false);
          }}
          onCancel={() => setSaveViewOpen(false)}
        />
      )}
    </section>
  );
}
function groupTasks(
  tasks: Task[],
  groupBy: GroupKey,
  projectMap: Map<string, { name: string; color: string }>,
): TaskGroup[] {
  if (groupBy === 'none') {
    return [{ key: 'all', label: 'All tasks', sortKey: '', tasks }];
  }

  const buckets = new Map<string, TaskGroup>();

  const push = (key: string, label: string, sortKey: string, task: Task) => {
    const existing = buckets.get(key) ?? { key, label, sortKey, tasks: [] };
    existing.tasks.push(task);
    buckets.set(key, existing);
  };

  for (const task of tasks) {
    switch (groupBy) {
      case 'day': {
        if (!task.date) push('zz-nodate', 'No date', 'zz-nodate', task);
        else {
          const relative = relativeDayLabel(task.date);
          const label = relative === task.date ? formatDate(task.date) : relative;
          push(task.date, label, task.date, task);
        }
        break;
      }
      case 'project': {
        if (!task.projectId) push('zz-inbox', 'Inbox', 'zz-inbox', task);
        else push(task.projectId, projectMap.get(task.projectId)?.name ?? 'Project', '', task);
        break;
      }
      case 'priority':
        push(`p${task.priority}`, PRIORITY_GROUP_LABEL[task.priority], `p${task.priority}`, task);
        break;
      case 'place':
        push(task.place ?? 'zz-none', task.place ? `@${task.place}` : 'No place', '', task);
        break;
      case 'lane':
        push(task.lane || 'zz-none', task.lane || 'No lane', '', task);
        break;
    }
  }

  const list = [...buckets.values()];
  const isDated = groupBy === 'day';
  return list.sort((a, b) => {
    if (isDated) return a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0;
    if (groupBy === 'priority') return a.sortKey.localeCompare(b.sortKey);
    return a.label.localeCompare(b.label);
  });
}
