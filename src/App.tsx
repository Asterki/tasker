/**
 * Tasker application shell.
 *
 * Owns navigation, keyboard shortcuts, the responsive layout (desktop rail +
 * side panel vs. mobile tab bar + bottom sheets) and the in-app user manual.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FiCalendar, FiCommand, FiInbox, FiList, FiMoreHorizontal, FiPlus, FiX } from 'react-icons/fi';
import type { IconType } from 'react-icons';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { BottomSheet } from './components/BottomSheet';
import { ConfirmDialog } from './components/ConfirmDialog';
import { Dialog } from './components/Dialog';
import { PromptDialog } from './components/PromptDialog';
import { useFocusTrap, useModalEscape } from './components/modal';
import { QuickAdd } from './components/QuickAdd';
import { TaskDetail } from './components/TaskDetail';
import { CelebrationProvider, useCelebration } from './components/Celebration';
import { CommandPalette } from './components/CommandPalette';
import { TasksView } from './views/TasksView';
import { CalendarView } from './views/CalendarView';
import { RoadmapView } from './views/RoadmapView';
import { SettingsView } from './views/SettingsView';
import { UserManual } from './docs/UserManual';
import { INITIAL_SELECTION, type NavSelection } from './state/navigation';
import { CATEGORY_COLORS, PROJECT_COLORS, useTasker } from './state/store';
import { useMediaQuery } from './state/hooks';
import type { Category, Project, Task } from './domain/types';

type FocusTarget = 'quickadd' | 'search' | null;

type MobileTab = 'tasks' | 'inbox' | 'calendar' | 'more';

const MOBILE_TABS: { key: MobileTab; label: string; icon: IconType }[] = [
  { key: 'tasks', label: 'Tasks', icon: FiList },
  { key: 'inbox', label: 'Inbox', icon: FiInbox },
  { key: 'calendar', label: 'Calendar', icon: FiCalendar },
  { key: 'more', label: 'More', icon: FiMoreHorizontal },
];


const LANDING: NavSelection = INITIAL_SELECTION;

type AppDialog =
  | { kind: 'category-menu'; category: Category }
  | { kind: 'category-create' }
  | { kind: 'category-rename'; category: Category }
  | { kind: 'category-delete'; category: Category }
  | { kind: 'project-menu'; project: Project }
  | { kind: 'project-create'; categoryId: string | null }
  | { kind: 'project-rename'; project: Project }
  | { kind: 'project-move'; project: Project }
  | { kind: 'project-delete'; project: Project }
  | { kind: 'notice'; message: string };

function MoveProjectDialog({
  project,
  categories,
  onSubmit,
  onCancel,
}: {
  project: Project;
  categories: Category[];
  onSubmit: (categoryId: string | null) => void;
  onCancel: () => void;
}) {
  const [categoryId, setCategoryId] = useState(project.categoryId ?? '');
  const selectRef = useRef<HTMLSelectElement>(null);

  if (categories.length === 0) {
    return (
      <Dialog
        title="Move project"
        onClose={onCancel}
        className="modal--confirm"
        footer={
          <button type="button" className="button" onClick={onCancel}>
            Close
          </button>
        }
      >
        <p>Create a category first.</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Move project"
      onClose={onCancel}
      className="modal--confirm"
      initialFocusRef={selectRef}
      footer={
        <>
          <button type="button" className="button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="button button--primary"
            onClick={() => onSubmit(categoryId || null)}
          >
            Move project
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">Category for “{project.name}”</span>
        <select
          ref={selectRef}
          className="input"
          value={categoryId}
          onChange={(event) => setCategoryId(event.target.value)}
        >
          <option value="">Uncategorised</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
      </label>
    </Dialog>
  );
}

function ManualModal({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalEscape(true, onClose);
  useFocusTrap(true, dialogRef);

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="User manual"
      >
        <header className="modal__header">
          <span className="modal__title">User manual</span>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close manual">
            <FiX aria-hidden="true" />
          </button>
        </header>
        <div className="modal__body">
          <UserManual />
        </div>
      </div>
    </div>
  );
}

function AppShell() {
  const { offerUndo } = useCelebration();
  const {
    ready,
    tasks,
    categories,
    projects,
    settings,
    createCategory,
    updateCategory,
    deleteCategory,
    restoreTrash,
    createProject,
    updateProject,
    deleteProject,
  } = useTasker();
  const isMobile = useMediaQuery('(max-width: 860px)');

  const [selection, setSelection] = useState<NavSelection>(LANDING);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [focusTarget, setFocusTarget] = useState<FocusTarget>(null);
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [dialog, setDialog] = useState<AppDialog | null>(null);

  const openTask = useMemo(
    () => (openTaskId ? tasks.find((task) => task.id === openTaskId) ?? null : null),
    [openTaskId, tasks],
  );

  // Reminder notifications deep-link to `/?task=<id>`. Open it once the task
  // exists, then drop the parameter so reloads do not reopen the panel.
  useEffect(() => {
    if (!ready) return;
    const params = new URLSearchParams(window.location.search);
    const taskId = params.get('task');
    if (!taskId || !tasks.some((task) => task.id === taskId)) return;
    setOpenTaskId(taskId);
    params.delete('task');
    const search = params.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`,
    );
  }, [ready, tasks]);

  // Theme is a data attribute on <html>; all colours come from CSS variables.
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
  }, [settings.theme]);

  // Close the detail panel if the underlying task disappears.
  useEffect(() => {
    if (openTaskId && ready && !tasks.some((task) => task.id === openTaskId)) setOpenTaskId(null);
  }, [openTaskId, ready, tasks]);

  const requestFocus = useCallback((target: Exclude<FocusTarget, null>) => {
    setSelection((prev) =>
      prev.view === 'tasks' && (target !== 'quickadd' || prev.scope !== 'completed')
        ? prev
        : { ...prev, view: 'tasks', scope: INITIAL_SELECTION.scope, projectId: null, categoryId: null, place: null },
    );
    setFocusTarget(target);
  }, []);

  const navigate = useCallback((next: NavSelection) => {
    setSelection(next);
    setOpenTaskId(null);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const params = new URLSearchParams(window.location.search);
    const quickadd = params.get('quickadd') === '1';
    const view = params.get('view');
    if (!quickadd && !view) return;
    params.delete('quickadd');
    params.delete('view');
    const search = params.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`,
    );
    if (quickadd) {
      setSelection(LANDING);
      if (isMobile) setMobileCreateOpen(true);
      else requestFocus('quickadd');
    } else if (view === 'calendar') {
      setSelection({ ...LANDING, view: 'calendar' });
    }
  }, [ready, isMobile, requestFocus]);

  const onOpenTask = useCallback((task: Task) => setOpenTaskId(task.id), []);

  const isMoreTabActive =
    !(selection.view === 'calendar') &&
    !(selection.view === 'tasks' && (selection.scope === INITIAL_SELECTION.scope || selection.scope === 'inbox'));

  function selectMobileTab(tab: MobileTab) {
    if (tab === 'more') {
      setMobileMoreOpen(true);
      return;
    }
    setOpenTaskId(null);
    if (tab === 'tasks') setSelection({ ...LANDING });
    else if (tab === 'inbox') setSelection({ ...LANDING, scope: 'inbox' });
    else setSelection({ ...LANDING, view: 'calendar' });
  }


  // Desktop detail panel participates in the Escape stack so it closes only
  // when it is the top-most surface.
  useModalEscape(!isMobile && openTaskId !== null, () => setOpenTaskId(null));

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  useEffect(() => {
    function isTyping(target: EventTarget | null): boolean {
      const element = target as HTMLElement | null;
      if (!element) return false;
      const tag = element.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable;
    }

    function onKeyDown(event: KeyboardEvent) {
      const modalOpen =
        manualOpen ||
        mobileCreateOpen ||
        document.querySelector('[role="dialog"][aria-modal="true"]');

      if (modalOpen) {
        if (
          manualOpen &&
          event.key === '?' &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !isTyping(event.target)
        ) {
          event.preventDefault();
          setManualOpen(false);
        }
        return;
      }

      if (event.metaKey || event.ctrlKey) {
        if (event.key.toLowerCase() === 'k') {
          event.preventDefault();
          setPaletteOpen(true);
        }
        return;
      }

      if (isTyping(event.target) || event.altKey) return;

      switch (event.key) {
        case 'n':
          event.preventDefault();
          requestFocus('quickadd');
          break;
        case '/':
          event.preventDefault();
          requestFocus('search');
          break;
        case '1':
          setSelection(LANDING);
          break;
        case '2':
          setSelection((prev) => ({ ...prev, view: 'calendar' }));
          break;
        case '3':
          setSelection((prev) => ({ ...prev, view: 'roadmap' }));
          break;
        case '4':
          setSelection((prev) => ({ ...prev, view: 'settings' }));
          break;
        case 't':
          setSelection({ ...LANDING, scope: 'today' });
          break;
        case '?':
          event.preventDefault();
          setManualOpen(true);
          break;
        default:
          break;
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [requestFocus, manualOpen, mobileCreateOpen]);

  /* ── Category + project management dialogs ──────────────────────────────── */

  const viewTitle = useMemo(() => {
    switch (selection.scope) {
      case 'scheduled':
        return 'Scheduled';
      case 'today':
        return 'Today';
      case 'upcoming':
        return 'Upcoming';
      case 'inbox':
        return 'Inbox';
      case 'completed':
        return 'Completed';
      case 'project':
        return projects.find((project) => project.id === selection.projectId)?.name ?? 'Project';
      case 'category':
        return selection.categoryId
          ? categories.find((category) => category.id === selection.categoryId)?.name ?? 'Category'
          : 'Uncategorised';
      case 'place':
        return `@${selection.place}`;
      case 'all':
      default:
        return 'All tasks';
    }
  }, [selection, projects, categories]);

  const detailBody = openTask ? (
    <TaskDetail task={openTask} onClose={() => setOpenTaskId(null)} onOpenTask={onOpenTask} />
  ) : null;

  if (!ready) {
    return (
      <div className="boot">
        <p>Loading your tasks…</p>
      </div>
    );
  }

  return (
      <div className={`app${isMobile ? ' app--mobile' : ' app--desktop'}`}>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <TopBar
          onFocusSearch={() => requestFocus('search')}
          onFocusQuickAdd={() => requestFocus('quickadd')}
          onOpenPalette={() => setPaletteOpen(true)}
        />

        <div className="app__body">
          {!isMobile && (
            <Sidebar
              selection={selection}
              onSelect={navigate}
              onCreateCategory={() => setDialog({ kind: 'category-create' })}
              onCreateProject={(categoryId) => setDialog({ kind: 'project-create', categoryId })}
              onCategoryMenu={(category) => setDialog({ kind: 'category-menu', category })}
              onProjectMenu={(project) => setDialog({ kind: 'project-menu', project })}
              onOpenManual={() => setManualOpen(true)}
            />
          )}

          <main className="workspace" id="main" tabIndex={-1}>
            {selection.view === 'tasks' && (
              <TasksView
                title={viewTitle}
                scope={selection.scope}
                projectId={selection.projectId}
                categoryId={selection.categoryId}
                place={selection.place}
                onOpenTask={onOpenTask}
                focusTarget={focusTarget}
                onFocusHandled={() => setFocusTarget(null)}
                autoFocusQuickAdd={!isMobile && selection.scope === INITIAL_SELECTION.scope}
              />
            )}
            {selection.view === 'calendar' && <CalendarView />}
            {selection.view === 'roadmap' && <RoadmapView onOpenTask={onOpenTask} />}
            {selection.view === 'settings' && <SettingsView onOpenManual={() => setManualOpen(true)} />}
          </main>

          {!isMobile && detailBody && (
            <aside className="panel" aria-label="Task details">
              <div className="panel__header">
                <span className="panel__title">Task details</span>
                <button type="button" className="icon-button" onClick={() => setOpenTaskId(null)} aria-label="Close panel">
                  <FiX aria-hidden="true" />
                </button>
              </div>
              <div className="panel__body">{detailBody}</div>
            </aside>
          )}
        </div>

        {isMobile && (
          <>
            <button type="button" className="fab" onClick={() => setMobileCreateOpen(true)} aria-label="Add task">
              <FiPlus aria-hidden="true" />
            </button>

            <nav className="tabbar" aria-label="Primary navigation">
              {MOBILE_TABS.map(({ key, label, icon: Icon }) => {
                const active =
                  key === 'tasks'
                    ? selection.view === 'tasks' && selection.scope === INITIAL_SELECTION.scope
                    : key === 'inbox'
                      ? selection.view === 'tasks' && selection.scope === 'inbox'
                      : key === 'calendar'
                        ? selection.view === 'calendar'
                        : isMoreTabActive;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`tabbar__item${active ? ' tabbar__item--active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                    aria-haspopup={key === 'more' ? 'dialog' : undefined}
                    aria-expanded={key === 'more' ? mobileMoreOpen : undefined}
                    onClick={() => selectMobileTab(key)}
                  >
                    <span className="tabbar__icon" aria-hidden="true">
                      <Icon />
                    </span>
                    {label}
                  </button>
                );
              })}
            </nav>
          </>
        )}

        {isMobile && (
          <BottomSheet open={mobileMoreOpen} title="More" onClose={() => setMobileMoreOpen(false)}>
            <button
              type="button"
              className="button more-sheet__jump"
              onClick={() => {
                setMobileMoreOpen(false);
                setPaletteOpen(true);
              }}
            >
              <FiCommand aria-hidden="true" /> Quick jump…
            </button>
            <Sidebar
              embedded
              selection={selection}
              onSelect={(next) => {
                setMobileMoreOpen(false);
                setOpenTaskId(null);
                setSelection(next);
              }}
              onCreateCategory={() => {
                setMobileMoreOpen(false);
                setDialog({ kind: 'category-create' });
              }}
              onCreateProject={(categoryId) => {
                setMobileMoreOpen(false);
                setDialog({ kind: 'project-create', categoryId });
              }}
              onCategoryMenu={(category) => {
                setMobileMoreOpen(false);
                setDialog({ kind: 'category-menu', category });
              }}
              onProjectMenu={(project) => {
                setMobileMoreOpen(false);
                setDialog({ kind: 'project-menu', project });
              }}
              onOpenManual={() => {
                setMobileMoreOpen(false);
                setManualOpen(true);
              }}
            />
          </BottomSheet>
        )}

        {paletteOpen && (
          <CommandPalette
            onClose={() => setPaletteOpen(false)}
            onNavigate={navigate}
            onOpenTask={onOpenTask}
            onOpenManual={() => setManualOpen(true)}
            onNewTask={() => {
              if (isMobile) setMobileCreateOpen(true);
              else requestFocus('quickadd');
            }}
          />
        )}

        {isMobile && (
          <BottomSheet open={mobileCreateOpen} title="New task" onClose={() => setMobileCreateOpen(false)}>
            <div className="sheet-create">
              <QuickAdd
                autoFocus
                onSubmitted={() => setMobileCreateOpen(false)}
                placeholder="What needs doing? Add @place, !1, #Project…"
              />
              <p className="muted">
                Type <code>#</code> for projects, <code>^</code> for categories, <code>@</code> for places
                and <code>!</code> for priority.
              </p>
            </div>
          </BottomSheet>
        )}

        {isMobile && (
          <BottomSheet open={!!detailBody} title="Task details" onClose={() => setOpenTaskId(null)}>
            {detailBody}
          </BottomSheet>
        )}

        {isMobile ? (
          <BottomSheet open={manualOpen} title="User manual" onClose={() => setManualOpen(false)}>
            <UserManual />
          </BottomSheet>
        ) : (
          manualOpen && <ManualModal onClose={() => setManualOpen(false)} />
        )}

        {dialog?.kind === 'category-menu' && (
          <Dialog
            title={dialog.category.name}
            onClose={() => setDialog(null)}
            className="modal--confirm"
            footer={
              <button type="button" className="button" onClick={() => setDialog(null)}>
                Close
              </button>
            }
          >
            <div className="dialog-menu">
              <button
                type="button"
                className="button"
                onClick={() => setDialog({ kind: 'category-rename', category: dialog.category })}
              >
                Rename category
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  const { category } = dialog;
                  const index = CATEGORY_COLORS.indexOf(category.color);
                  updateCategory(category.id, {
                    color: CATEGORY_COLORS[(index + 1) % CATEGORY_COLORS.length],
                  });
                  setDialog(null);
                }}
              >
                Change colour
              </button>
              <button
                type="button"
                className="button button--danger"
                onClick={() => setDialog({ kind: 'category-delete', category: dialog.category })}
              >
                Delete category
              </button>
            </div>
          </Dialog>
        )}

        {dialog?.kind === 'category-create' && (
          <PromptDialog
            title="New category"
            label="Category name"
            placeholder="Work, Personal"
            confirmLabel="Create category"
            onSubmit={(name) => {
              const category = createCategory(name);
              setSelection({ ...LANDING, scope: 'category', categoryId: category.id });
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        )}

        {dialog?.kind === 'category-rename' && (
          <PromptDialog
            title="Rename category"
            label="Category name"
            initialValue={dialog.category.name}
            confirmLabel="Save name"
            onSubmit={(name) => {
              updateCategory(dialog.category.id, { name });
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        )}

        {dialog?.kind === 'category-delete' && (
          <ConfirmDialog
            title="Delete category?"
            message={`Delete “${dialog.category.name}”? Its projects move to Uncategorised.`}
            confirmLabel="Delete category"
            danger
            onConfirm={() => {
              const name = dialog.category.name;
              const trashId = deleteCategory(dialog.category.id);
              if (trashId) {
                offerUndo('Deleted category', `“${name}”`, () => restoreTrash(trashId));
              }
              setSelection(LANDING);
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        )}

        {dialog?.kind === 'project-menu' && (
          <Dialog
            title={dialog.project.name}
            onClose={() => setDialog(null)}
            className="modal--confirm"
            footer={
              <button type="button" className="button" onClick={() => setDialog(null)}>
                Close
              </button>
            }
          >
            <p className="card__hint">
              In {categories.find((category) => category.id === dialog.project.categoryId)?.name ?? 'Uncategorised'}
            </p>
            <div className="dialog-menu">
              <button
                type="button"
                className="button"
                onClick={() => setDialog({ kind: 'project-rename', project: dialog.project })}
              >
                Rename project
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  const { project } = dialog;
                  const index = PROJECT_COLORS.indexOf(project.color);
                  updateProject(project.id, {
                    color: PROJECT_COLORS[(index + 1) % PROJECT_COLORS.length],
                  });
                  setDialog(null);
                }}
              >
                Change colour
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  if (categories.length === 0) {
                    setDialog({ kind: 'notice', message: 'Create a category first.' });
                  } else {
                    setDialog({ kind: 'project-move', project: dialog.project });
                  }
                }}
              >
                Move to category
              </button>
              <button
                type="button"
                className="button button--danger"
                onClick={() => setDialog({ kind: 'project-delete', project: dialog.project })}
              >
                Delete project
              </button>
            </div>
          </Dialog>
        )}

        {dialog?.kind === 'project-create' && (
          <PromptDialog
            title="New project"
            label={
              dialog.categoryId
                ? `Project name in “${categories.find((c) => c.id === dialog.categoryId)?.name ?? 'category'}”`
                : 'Project name'
            }
            confirmLabel="Create project"
            onSubmit={(name) => {
              const project = createProject(name, { categoryId: dialog.categoryId });
              setSelection({ ...LANDING, scope: 'project', projectId: project.id });
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        )}

        {dialog?.kind === 'project-rename' && (
          <PromptDialog
            title="Rename project"
            label="Project name"
            initialValue={dialog.project.name}
            confirmLabel="Save name"
            onSubmit={(name) => {
              updateProject(dialog.project.id, { name });
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        )}

        {dialog?.kind === 'project-move' && (
          <MoveProjectDialog
            project={dialog.project}
            categories={categories}
            onSubmit={(categoryId) => {
              updateProject(dialog.project.id, { categoryId });
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        )}

        {dialog?.kind === 'project-delete' && (
          <ConfirmDialog
            title="Delete project?"
            message={`Delete “${dialog.project.name}”? Its tasks move to the Inbox.`}
            confirmLabel="Delete project"
            danger
            onConfirm={() => {
              const name = dialog.project.name;
              const trashId = deleteProject(dialog.project.id);
              if (trashId) {
                offerUndo('Deleted project', `“${name}”`, () => restoreTrash(trashId));
              }
              setSelection(LANDING);
              setDialog(null);
            }}
            onCancel={() => setDialog(null)}
          />
        )}

        {dialog?.kind === 'notice' && (
          <Dialog
            title="Notice"
            onClose={() => setDialog(null)}
            className="modal--confirm"
            footer={
              <button type="button" className="button button--primary" onClick={() => setDialog(null)}>
                Close
              </button>
            }
          >
            <p>{dialog.message}</p>
          </Dialog>
        )}
      </div>
  );
}


export function App() {
  return (
    <CelebrationProvider>
      <AppShell />
    </CelebrationProvider>
  );
}
