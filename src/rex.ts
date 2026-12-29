import { promisify } from 'node:util';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Task } from './types';

const bundled = '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex';

function binary() {
  return process.env.TQ_REX_BIN || (existsSync(bundled) ? bundled : 'rex');
}

export async function query(...args: string[]) {
  const { stdout } = await promisify(execFile)(binary(), ['--autostart=false', ...args], { timeout: 4000 });
  return JSON.parse(stdout);
}

export function rex(...args: string[]) {
  return execFileSync(binary(), ['--autostart=false', ...args], {
    encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function location() {
  const block = process.env.REX_BLOCK;
  if (!block) throw Error('Run tq claim or submit inside a Rex block');
  const info = JSON.parse(rex('whoami', '--json'));
  if (!info.session_id || block !== info.block_id) throw Error('Could not verify Rex block');
  return { session: String(info.session_id), block };
}

export function jump(task?: Pick<Task, 'rex'> | null) {
  if (!task?.rex) throw Error('No Rex block assigned');
  rex('focus', '-s', task.rex.session, task.rex.block);
}
