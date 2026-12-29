import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import * as db from '../src/db.ts';

test('concurrent Rex claims, ownership, review and manual isolation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tq-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  process.env.TASKQUEUE_DB_PATH = join(dir, 'tasks.json');
  db.addTask('manual', 'low', 'build');
  const task = db.enqueueAgent('agent', dir);
  db.enqueueAgent('second', dir);
  assert.equal(db.claim('elsewhere', {session:'s', block:'a'}), null);
  const claims = await Promise.all(['a','b'].map(async block => {
    const script = `import {claim} from './src/db.ts';
      console.log(JSON.stringify(claim(process.argv[1], {session:'s',block:process.argv[2]})))`;
    const result = await promisify(execFile)(process.execPath, ['--import','tsx','--input-type=module','-e',script,dir,block]);
    return JSON.parse(result.stdout);
  }));
  assert.equal(claims.filter(Boolean).length, 1);
  const owner = claims.find(Boolean).rex;
  assert.equal(db.claim(dir, owner).id, task.id);
  assert.throws(() => db.transition(task.id,'submit',{session:'s',block:'other'},'bad'));
  assert.throws(() => db.transition(task.id,'approve'));
  db.transition(task.id,'submit',owner,'tested');
  assert.equal(db.pullNext().name,'manual');
  assert.equal(db.transition(task.id,'approve').result,'tested');
  assert.equal(db.transition(db.claim(dir,owner).id,'requeue').rex,undefined);
});

for (const mode of ['auto','single','demand']) {
  test(mode + ' pickup, pause, submission and disconnect', t => {
    const project = mkdtempSync(join(tmpdir(), 'tq-link-'));
    t.after(() => rmSync(project, {recursive:true, force:true}));
    process.env.TASKQUEUE_DB_PATH = join(project, 'tasks.json');
    const target = {project, session:'s', block:'b', pid:42, label:'codex'};
    const {token} = db.connect(target, mode);
    const claim = () => db.claim(project, target, token);
    assert.throws(() => db.connect(target, mode));
    assert.throws(() => db.claim('different', target, token));
    assert.throws(() => db.claim(project, target));
    db.enqueueAgent('one', project);
    const second = db.enqueueAgent('two', project);
    if (mode === 'demand') {
      assert.equal(claim(), null);
      db.control(token, 'assign', second.id);
    }
    db.control(token, 'pause');
    assert.equal(claim(), null);
    db.control(token, 'pause');
    const first = claim();
    assert.equal(first.name, mode === 'demand' ? 'two' : 'one');
    db.transition(first.id, 'submit', target, 'done');
    if (mode === 'auto') assert.equal(claim().id, second.id);
    if (mode === 'demand') assert.equal(claim(), null);
    if (mode !== 'single') db.control(token, 'disconnect');
    assert.deepEqual(db.connections(), []);
    assert.throws(claim);
  });
}

test('stale queue actions cannot delegate changed text or modify claimed work', t => {
  const project = mkdtempSync(join(tmpdir(), 'tq-stale-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  process.env.TASKQUEUE_DB_PATH = join(project, 'tasks.json');
  const task = db.addTask('draft', 'medium', 'build');
  db.updateTask(task.id, { name: 'approved' });
  assert.equal(db.delegate(task.id, project, 'draft'), null);
  db.delegate(task.id, project, 'approved');
  const owner = { session: 'session', block: 'agent' };
  assert.equal(db.claim(project, owner).id, task.id);
  assert.equal(db.deleteTask(task.id), false);
  assert.equal(db.updateTask(task.id, { name: 'stale' }), null);
  assert.equal(db.transition(task.id, 'submit', owner, 'done').name, 'approved');
});
