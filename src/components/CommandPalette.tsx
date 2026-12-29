/**
 * Command palette: quick jump to any view, project, category, place or task,
 * plus a few workspace actions. Opened with Ctrl/Cmd+K.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { FiCommand, FiPlus, FiDownload } from 'react-icons/fi';
import type { NavSelection } from '../state/navigation';
import { INITIAL_SELECTION } from '../state/navigation';
import { useTasker } from '../state/store';
import type { Task } from '../domain/types';
import { todayISO } from '../domain/date';
import { Dialog } from './Dialog';

interface CommandPaletteProps {
  onClose: () => void;
  onNavigate: (selection: NavSelection) => void;
  onOpenTask: (task: Task) => void;
  onOpenManual: () => void;
  onNewTask: () => void;
}

interface PaletteItem {
  id: string;
  label: string;
  meta: string;
  action: () => void;
}

export function CommandPalette({
  onClose,
  onNavigate,
  onOpenTask,
  onOpenManual,
  onNewTask,
}: CommandPaletteProps) {
  const { tasks, projects, categories, places, buildBackup } = useTasker();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const allItems = useMemo<PaletteItem[]>(() => {
    const go = (selection: NavSelection) => () => onNavigate(selection);
    const items: PaletteItem[] = [
      { id: 'nav-today', label: 'Today', meta: 'Go to', action: go({ ...INITIAL_SELECTION, scope: 'today' }) },
      { id: 'nav-inbox', label: 'Inbox', meta: 'Go to', action: go({ ...INITIAL_SELECTION, scope: 'inbox' }) },
      { id: 'nav-scheduled', label: 'Scheduled tasks', meta: 'Go to', action: go({ ...INITIAL_SELECTION, scope: 'scheduled' }) },
      { id: 'nav-all', label: 'All tasks', meta: 'Go to', action: go({ ...INITIAL_SELECTION, scope: 'all' }) },
      { id: 'nav-completed', label: 'Completed', meta: 'Go to', action: go({ ...INITIAL_SELECTION, scope: 'completed' }) },
      { id: 'nav-calendar', label: 'Calendar', meta: 'Go to', action: go({ ...INITIAL_SELECTION, view: 'calendar' }) },
      { id: 'nav-roadmap', label: 'Roadmap', meta: 'Go to', action: go({ ...INITIAL_SELECTION, view: 'roadmap' }) },
      { id: 'nav-settings', label: 'Settings', meta: 'Go to', action: go({ ...INITIAL_SELECTION, view: 'settings' }) },
      { id: 'action-new', label: 'New task', meta: 'Action', action: onNewTask },
      {
        id: 'action-export',
        label: 'Export JSON backup',
        meta: 'Action',
        action: () => {
          const backup = buildBackup();
          const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = `tasker-backup-${todayISO()}.json`;
          anchor.click();
          URL.revokeObjectURL(url);
          localStorage.setItem('tasker-last-backup-at', String(Date.now()));
        },
      },
      { id: 'action-manual', label: 'User manual', meta: 'Action', action: onOpenManual },
    ];

    for (const project of projects) {
      items.push({
        id: `project-${project.id}`,
        label: project.name,
        meta: 'Project',
        action: go({ ...INITIAL_SELECTION, scope: 'project', projectId: project.id }),
      });
    }
    for (const category of categories) {
      items.push({
        id: `category-${category.id}`,
        label: category.name,
        meta: 'Category',
        action: go({ ...INITIAL_SELECTION, scope: 'category', categoryId: category.id }),
      });
    }
    for (const place of places) {
      items.push({
        id: `place-${place.id}`,
        label: `@${place.name}`,
        meta: 'Place',
        action: go({ ...INITIAL_SELECTION, scope: 'place', place: place.name }),
      });
    }
    for (const task of tasks) {
      if (task.completed) continue;
      items.push({
        id: `task-${task.id}`,
        label: task.title,
        meta: task.date ? `Task · ${task.date}` : 'Task',
        action: () => onOpenTask(task),
      });
    }
    return items;
  }, [tasks, projects, categories, places, buildBackup, onNavigate, onOpenTask, onOpenManual, onNewTask]);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return allItems.slice(0, 18);
    return allItems
      .filter((item) => `${item.label} ${item.meta}`.toLowerCase().includes(needle))
      .slice(0, 40);
  }, [allItems, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    node?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function run(item: PaletteItem | undefined) {
    if (!item) return;
    onClose();
    item.action();
  }

  return (
    <Dialog title="Command palette" onClose={onClose} initialFocusRef={inputRef} className="palette">
      <div className="palette__search">
        <FiCommand aria-hidden="true" />
        <input
          ref={inputRef}
          className="palette__input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Jump to a view, project or task…"
          aria-label="Search commands"
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActive((index) => Math.min(results.length - 1, index + 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((index) => Math.max(0, index - 1));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              run(results[active]);
            }
          }}
        />
      </div>

      <div className="palette__list" ref={listRef} role="listbox" aria-label="Commands">
        {results.length === 0 && <p className="muted palette__empty">No matching views, projects or tasks.</p>}
        {results.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={index === active}
            data-active={index === active ? 'true' : undefined}
            className={`palette__item${index === active ? ' palette__item--active' : ''}`}
            onMouseEnter={() => setActive(index)}
            onClick={() => run(item)}
          >
            <span className="palette__item-icon" aria-hidden="true">
              {item.id === 'action-new' ? <FiPlus /> : item.id === 'action-export' ? <FiDownload /> : null}
            </span>
            <span className="palette__item-label">{item.label}</span>
            <span className="palette__item-meta">{item.meta}</span>
          </button>
        ))}
      </div>

      <div className="palette__hint">
        <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
        <span><kbd>Enter</kbd> open</span>
        <span><kbd>Esc</kbd> close</span>
      </div>
    </Dialog>
  );
}
