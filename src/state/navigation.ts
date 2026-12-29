/** Navigation model shared by the shell, the rail and the bottom tab bar. */

export type ViewKey = 'tasks' | 'calendar' | 'roadmap' | 'settings';

export type TaskScope =
  | 'scheduled'
  | 'all'
  | 'today'
  | 'upcoming'
  | 'inbox'
  | 'completed'
  | 'project'
  | 'category'
  | 'place';

export interface NavSelection {
  view: ViewKey;
  scope: TaskScope;
  projectId: string | null;
  categoryId: string | null;
  place: string | null;
}

/**
 * The landing view: every open task grouped by day, with undated work first so
 * it stays visible until it gets a date.
 */
export const INITIAL_SELECTION: NavSelection = {
  view: 'tasks',
  scope: 'all',
  projectId: null,
  categoryId: null,
  place: null,
};
