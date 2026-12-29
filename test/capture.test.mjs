import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as db from '../src/db.ts';
import { command, project } from '../src/agents.ts';

test('capture saves a personal task with the originating Rex location', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tq-capture-'));
  const previous = {
    db: process.env.TASKQUEUE_DB_PATH,
    session: process.env.REX_SESSION,
    block: process.env.REX_BLOCK,
  };
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    if (previous.db === undefined) delete process.env.TASKQUEUE_DB_PATH;
    else process.env.TASKQUEUE_DB_PATH = previous.db;
    if (previous.session === undefined) delete process.env.REX_SESSION;
    else process.env.REX_SESSION = previous.session;
    if (previous.block === undefined) delete process.env.REX_BLOCK;
    else process.env.REX_BLOCK = previous.block;
  });

  process.env.TASKQUEUE_DB_PATH = join(dir, 'tasks.json');
  process.env.REX_SESSION = 'session:test';
  process.env.REX_BLOCK = 'block:test';
  const task = await command(['capture', 'remember', 'this']);

  assert.equal(task.name, 'remember this');
  assert.equal(task.status, 'queued');
  assert.equal(task.project, project());
  assert.deepEqual(task.origin, {
    session: 'session:test', block: 'block:test', cwd: process.cwd(),
  });
  assert.equal(db.getTask(task.id)?.id, task.id);
  await assert.rejects(command(['capture', 'two\nlines']), /single line/);
});
