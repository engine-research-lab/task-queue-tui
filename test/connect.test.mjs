import test from 'node:test';
import assert from 'node:assert/strict';
import { describeProgram } from '../src/connect.ts';

const program = (name, extra = {}) => ({ name, pid: 42, cwd: '/tmp', ...extra });

test('Rex app name survives an omp binary update', () => {
  const fg = program('omp.1798526289750.55632.0.bak');
  assert.deepEqual(describeProgram(fg, [{ app: 'omp', state: 'done' }]),
    { agent: 'omp', state: 'idle' });
});

test('unlisted agents and scripts need no vendor registration', () => {
  assert.deepEqual(describeProgram(program('my-agent'), []), { agent: 'my-agent', state: 'unknown' });
  assert.equal(describeProgram(program('node', { script: '/bin/pi.mjs' }), []).agent, 'pi');
  assert.equal(describeProgram(program('new-agent'), [
    { state: 'idle' }, { state: 'blocked' }
  ]).state, 'blocked');
});

test('stale status never turns a shell, ssh or tq into an agent', () => {
  for (const fg of [program('zsh'), program('ssh'), program('node', {script: '/bin/tq'})]) {
    assert.equal(describeProgram(fg, [{ app: 'omp', state: 'idle' }]), undefined);
  }
});
