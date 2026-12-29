import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import type { Task, EnergyLevel, TaskStats } from './types';

import { randomUUID } from 'node:crypto';
import { lockSync } from 'proper-lockfile';

// Serialize the whole read/modify/rename cycle, including legacy repairs.
function locked<A extends unknown[], R>(fn: (...args: A) => R) {
  return (...args: A): R => {
    const file = getDbPath();
    ensureDir(file);
    const deadline = Date.now() + 3000;
    let unlock;
    while (!unlock) {
      try { unlock = lockSync(file, { realpath: false }); }
      catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ELOCKED' || Date.now() >= deadline) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
      }
    }
    try { return fn(...args); } finally { unlock(); }
  };
}

function getDbPath(): string {
  return process.env.TASKQUEUE_DB_PATH ?? path.join(os.homedir(), '.taskqueue', 'tasks.json');
}

function ensureDir(filePath: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function writeTasks(filePath: string, tasks: unknown): void {
  ensureDir(filePath);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(tasks, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    try { fs.unlinkSync(tmpPath); } catch { /* No temporary file was left behind. */ }
    throw error;
  }
}

function backupInvalidFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.renameSync(filePath, `${filePath}.corrupt-${stamp}`);
}

function maxQueuedPosition(tasks: Task[]): number {
  return Math.max(
    -1,
    ...tasks
      .filter(t => t.status === 'queued' && Number.isFinite(t.position))
      .map(t => t.position),
  );
}

function normalizeTasks(tasks: Task[]): { tasks: Task[]; changed: boolean } {
  let changed = false;
  let hasActive = false;

  for (const task of tasks) {
    if (!Number.isFinite(task.position)) {
      task.position = maxQueuedPosition(tasks) + 1;
      changed = true;
    }

    if (task.status === 'active') {
      if (hasActive) {
        task.status = 'queued';
        task.completed_at = null;
        changed = true;
      } else {
        hasActive = true;
      }
    }
  }

  const queued = tasks
    .filter(t => t.status === 'queued')
    .sort((a, b) => a.position - b.position);

  queued.forEach((task, position) => {
    if (task.position !== position) {
      task.position = position;
      changed = true;
    }
  });

  return { tasks, changed };
}

function isTask(value: unknown): value is Task {
  if (value === null || typeof value !== 'object') return false;
  const task = value as Partial<Task>;
  return typeof task.id === 'string' && task.id.length > 0
    && typeof task.name === 'string'
    && (task.energy_level === 'low' || task.energy_level === 'medium' || task.energy_level === 'high')
    && typeof task.task_type === 'string'
    && (task.status === 'queued' || task.status === 'active' || task.status === 'completed'
      || (typeof task.project === 'string' && (task.status === 'ready'
        || ((task.status === 'running' || task.status === 'review')
          && typeof task.rex?.session === 'string' && typeof task.rex.block === 'string'))))
    && typeof task.created_at === 'string'
    && (task.completed_at === null || typeof task.completed_at === 'string');
}

function prepareTasks(values: Task[]): { tasks: Task[]; changed: boolean } {
  let changed = false;
  const ids = new Set<string>();
  const tasks = values.map(task => {
    const prepared = {
      ...task,
      definition_of_done: typeof task.definition_of_done === 'string' ? task.definition_of_done : '',
      sub_steps: Array.isArray(task.sub_steps) ? task.sub_steps.filter(step => typeof step === 'string') : [],
    };
    if (prepared.definition_of_done !== task.definition_of_done || prepared.sub_steps.length !== (task.sub_steps?.length ?? -1)) changed = true;
    if (!Number.isFinite(prepared.position)) { prepared.position = 0; changed = true; }
    if (ids.has(prepared.id)) { prepared.id = uid(); changed = true; }
    ids.add(prepared.id);
    return prepared;
  });
  const normalized = normalizeTasks(tasks);
  return { tasks: normalized.tasks, changed: changed || normalized.changed };
}

function load(): Task[] {
  const dbPath = getDbPath();
  let cache: Task[];
  ensureDir(dbPath);
  try {
    const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf-8')) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(isTask)) {
      backupInvalidFile(dbPath);
      cache = [];
    } else {
      const normalized = prepareTasks(parsed as Task[]);
      cache = normalized.tasks;
      if (normalized.changed) writeTasks(dbPath, cache);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      cache = [];
    } else if (error instanceof SyntaxError) {
      backupInvalidFile(dbPath);
      cache = [];
    } else {
      throw error;
    }
  }

  return cache;
}

function save(tasks: Task[]): void {
  const dbPath = getDbPath();
  const normalized = prepareTasks(tasks);
  writeTasks(dbPath, normalized.tasks);
}

function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** Get queued tasks sorted by position */
export const getQueued = locked(function(): Task[] {
  return load().filter(t => t.status === 'queued').sort((a, b) => a.position - b.position);
});

/** Get the active task */
export const getActive = locked(function(): Task | null {
  return load().find(t => t.status === 'active') ?? null;
});

/** Get completed tasks, newest first */
export const getCompleted = locked(function(limit: number = 50): Task[] {
  return load().filter(t => t.status === 'completed')
    .sort((a, b) => new Date(b.completed_at ?? b.created_at).getTime() - new Date(a.completed_at ?? a.created_at).getTime())
    .slice(0, limit);
});

/** Add a new queued task */
export const addTask = locked(function(name: string, energy_level: EnergyLevel, task_type: string,
  context: Pick<Task, 'project' | 'origin'> = {}): Task {
  const tasks = load();
  const task: Task = {
    id: uid(), name, energy_level, task_type, project: context.project, origin: context.origin,
    definition_of_done: '', sub_steps: [],
    status: 'queued', position: maxQueuedPosition(tasks) + 1,
    created_at: new Date().toISOString(), completed_at: null,
  };
  tasks.push(task);
  save(tasks);
  return task;
});

/** Pull first queued task into active */
export const pullNext = locked(function(id?: string): Task | null {
  const tasks = load();
  const active = tasks.find(t => t.status === 'active');
  if (active) return active;
  const next = tasks.filter(t => t.status === 'queued' && (!id || t.id === id)).sort((a, b) => a.position - b.position)[0];
  if (!next) return null;
  next.status = 'active';
  save(tasks);
  return next;
});

/** Finish the active task */
export const finishActive = locked(function(): Task | null {
  const tasks = load();
  const active = tasks.find(t => t.status === 'active');
  if (!active) return null;
  active.status = 'completed';
  active.completed_at = new Date().toISOString();
  save(tasks);
  return active;
});

/** Return active task to end of queue */
export const returnActive = locked(function(): Task | null {
  const tasks = load();
  const active = tasks.find(t => t.status === 'active');
  if (!active) return null;
  const nextPosition = maxQueuedPosition(tasks) + 1;
  active.status = 'queued';
  active.completed_at = null;
  active.position = nextPosition;
  save(tasks);
  return active;
});

/**
 * Swap active task with the first queued task.
 * Active goes to position 0 in queue, first queued becomes active.
 */
export const swapFirst = locked(function(): Task | null {
  const tasks = load();
  const active = tasks.find(t => t.status === 'active');
  const next = tasks.filter(t => t.status === 'queued').sort((a, b) => a.position - b.position)[0];
  if (!active || !next) return null;

  // Swap statuses
  active.status = 'queued';
  next.status = 'active';

  // Active goes to front of queue, next was first so positions work out
  active.position = next.position;
  // next's position stays the same (it had the lowest position)

  save(tasks);
  return next;
});

/** Delete a task */
export const deleteTask = locked(function(id: string): boolean {
  const tasks = load();
  const idx = tasks.findIndex(t => t.id === id && t.status === 'queued');
  if (idx === -1) return false;
  tasks.splice(idx, 1);
  save(tasks);
  return true;
});

/** Restore a previously deleted task */
export const restoreTask = locked(function(task: Task): Task | null {
  const tasks = load();
  if (tasks.some(t => t.id === task.id)) return null;

  const restored: Task = { ...task };
  if (restored.status === 'queued') {
    const position = Number.isFinite(restored.position) ? restored.position : maxQueuedPosition(tasks) + 1;
    for (const queued of tasks.filter(t => t.status === 'queued')) {
      if (queued.position >= position) queued.position++;
    }
    restored.position = position;
  }

  tasks.push(restored);
  save(tasks);
  return restored;
});

/** Update task fields */
export const updateTask = locked(function(id: string, updates: Partial<Pick<Task, 'energy_level' | 'task_type' | 'name' | 'definition_of_done'>>): Task | null {
  const tasks = load();
  const task = tasks.find(t => t.id === id && t.status === 'queued');
  if (!task) return null;
  Object.assign(task, updates);
  save(tasks);
  return task;
});

/** Move a task up or down */
export const reorderTask = locked(function(id: string, direction: 'up' | 'down'): boolean {
  const tasks = load();
  const queued = tasks.filter(t => t.status === 'queued').sort((a, b) => a.position - b.position);
  const idx = queued.findIndex(t => t.id === id);
  if (idx === -1) return false;
  const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= queued.length) return false;
  const tmp = queued[idx].position;
  queued[idx].position = queued[swapIdx].position;
  queued[swapIdx].position = tmp;
  save(tasks);
  return true;
});

/** Clear all completed tasks */
export const clearCompleted = locked(function(): void {
  save(load().filter(t => t.status !== 'completed'));
});

/** Get task statistics */
export const getStats = locked(function(): TaskStats {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const completed = load().filter(t => t.status === 'completed');
  return {
    today: completed.filter(t => t.completed_at && t.completed_at >= todayStart).length,
    week: completed.filter(t => t.completed_at && t.completed_at >= weekStart).length,
    total: completed.length,
  };
});

/** Get a task by ID */
export const getTask = locked(function(id: string): Task | null {
  return load().find(t => t.id === id) ?? null;
});

export function revision() {
  const stat = fs.statSync(getDbPath(), {throwIfNoEntry: false});
  return stat && [stat.ino, stat.mtimeMs, stat.size].join('/');
}

export const delegate = locked(function(id: string, project: string, expectedName?: string) {
  const tasks = load();
  const task = tasks.find(t => t.id === id && t.status === 'queued');
  if (!task || (expectedName !== undefined && task.name !== expectedName)) return null;
  task.project ??= project;
  task.status = 'ready';
  tasks.splice(tasks.indexOf(task), 1);
  tasks.push(task);
  save(tasks);
  return task;
});

export const listAgents = locked(function(): Task[] {
  return load().filter(t => ['ready', 'running', 'review'].includes(t.status));
});

export const enqueueAgent = locked(function(name: string, project: string): Task {
  const tasks = load();
  const task: Task = {
    id: uid(), name, project, status: 'ready', task_type: 'build', energy_level: 'medium',
    definition_of_done: '', sub_steps: [], position: 0,
    created_at: new Date().toISOString(), completed_at: null,
  };
  tasks.push(task);
  save(tasks);
  return task;
});

type Location = NonNullable<Task['rex']>;

export type Pickup = 'auto' | 'single' | 'demand';
export type Link = Location & {
  project: string; pid: number; label: string; token: string; pickup: Pickup;
  paused: boolean; requested?: string; seen?: number;
};

function linksPath() { return getDbPath() + '.agents.json'; }

function links(): Link[] {
  return fs.existsSync(linksPath()) ? JSON.parse(fs.readFileSync(linksPath(), 'utf8')) : [];
}

export const connections = locked(links);

export const connect = locked(function(target: Location & {pid: number; label: string; project: string}, pickup: Pickup) {
  const all = links();
  if (all.some(l => l.block === target.block)) throw Error('Already linked. Disconnect first.');
  if (load().some(t => t.status === 'running' && t.rex?.block === target.block))
    throw Error('Finish the current task first');
  const link: Link = { ...target, pickup, paused: false, token: randomUUID() };
  writeTasks(linksPath(), [...all, link]);
  return link;
});

export const control = locked(function(token: string, action: 'disconnect' | 'pause' | 'assign', id?: string) {
  const all = links();
  const link = all.find(l => l.token === token);
  if (!link) throw Error('Connection expired');
  if (action === 'disconnect') all.splice(all.indexOf(link), 1);
  if (action === 'pause') link.paused = !link.paused;
  if (action === 'assign') {
    const task = load().find(t => t.id === id);
    if (!task || task.status !== 'ready' || task.project !== link.project || link.pickup !== 'demand'
        || link.paused || all.some(l => l.requested === id) || link.requested)
      throw Error('Choose a ready task and an available on-demand agent');
    link.requested = id;
  }
  writeTasks(linksPath(), all);
});

export const claim = locked(function(project: string, rex: Location, token?: string): Task | null {
  const all = links();
  const link = all.find(l => l.block === rex.block);
  if (link || token) {
    if (!link || link.token !== token || link.session !== rex.session || link.project !== project)
      throw Error('Connection ended or project mismatch. Stop pickup.');
    if (!link.seen || Date.now() - link.seen > 10000) {
      link.seen = Date.now();
      writeTasks(linksPath(), all);
    }
    if (link.paused) return null;
  }
  const tasks = load();
  const owned = tasks.find(t => t.status === 'running' && t.rex?.block === rex.block);
  if (owned && owned.project !== project) throw Error('This block already owns another project task');
  if (owned) return owned;
  if (tasks.some(t => t.project === project && t.status === 'running')) return null;
  const task = tasks.find(t => t.project === project && t.status === 'ready'
    && (link?.pickup === 'demand' ? t.id === link.requested : !all.some(l => l.requested === t.id)));
  if (!task) return null;
  task.status = 'running';
  task.rex = rex;
  save(tasks);
  if (link?.requested) {
    delete link.requested;
    writeTasks(linksPath(), all);
  }
  return task;
});

export const transition = locked(function(id: string, action: 'submit' | 'approve' | 'requeue', rex?: Location, result?: string): Task {
  const tasks = load();
  const t = tasks.find(t => t.id === id);
  if (!t || !['running', 'review'].includes(t.status)) throw Error('No matching assignment');
  if (action === 'submit') {
    if (t.status !== 'running' || !rex || rex.block !== t.rex?.block || rex.session !== t.rex.session || !result?.trim())
      throw Error('Submit a summary from the assigned Rex block');
    const all = links();
    if (all.some(l => l.block === rex.block && l.pickup === 'single'))
      writeTasks(linksPath(), all.filter(l => l.block !== rex.block));
    t.status = 'review';
    t.result = result;
  } else if (action === 'approve') {
    if (t.status !== 'review') throw Error('Task is not ready for review');
    t.status = 'completed';
    t.completed_at = new Date().toISOString();
  } else {
    t.status = 'ready';
    delete t.rex;
    delete t.result;
  }
  save(tasks);
  return t;
});
