import * as db from './db';
import { location, jump } from './rex';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

export function project(cwd = process.cwd()) {
  try {
    return realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim());
  } catch { return realpathSync(cwd); }
}

export async function command([cmd, id, ...rest]: string[]) {
  switch (cmd) {
    case 'capture': {
      const name = [id, ...rest].join(' ').trim();
      if (!name || /[\x00-\x1f\x7f]/.test(name)) throw Error('Enter a single line of text');
      const {REX_SESSION: session, REX_BLOCK: block} = process.env;
      const origin = session && block ? {session, block, cwd: process.cwd()} : undefined;
      return db.addTask(name, 'medium', 'thinking', { project: project(), origin });
    }
    case 'add': {
      const name = [id, ...rest].join(' ').trim();
      if (!name) throw Error('Usage: tq add "task"');
      return db.enqueueAgent(name, project());
    }
    case 'list': return db.listAgents();
    case 'claim': {
      const cwd = project();
      const here = location();
      for (;;) {
        const task = db.claim(cwd, here, rest[0]);
        if (task || id !== '--wait') return task;
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
    case 'submit': return db.transition(id, cmd, location(), rest.join(' '));
    case 'approve':
    case 'requeue': return db.transition(id, cmd);
    case 'jump': jump(db.getTask(id)); return { focused: id };
    default: throw Error('Unknown command. See tq --help');
  }
}
