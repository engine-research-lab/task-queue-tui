import { basename } from 'node:path';
import { project } from './agents';
import { query, rex } from './rex';
import * as db from './db';

type Target = { session: string; block: string };
export type Candidate = Target & {
  pid: number; label: string; project: string; state: string;
};

async function inspect(target: Target, label: string): Promise<Candidate | undefined> {
  const call = (method: string) => query('block', 'call', '-s', target.session, '-b', target.block, method);
  const fg = (await call('process')).foreground;
  if (!fg?.pid || !fg.cwd) return;
  const name = basename(fg.script || fg.invoked_path || fg.path || fg.name).replace(/\.js$/, '');
  const agent = ['codex', 'claude'].includes(name) ? name : fg.name;
  if (!['codex', 'claude'].includes(agent)) return;
  const records: {state: string}[] = (await call('program_status')).records;
  const state = records.find(r => !['idle','done'].includes(r.state))?.state || (records.length ? 'idle' : 'unknown');
  return { ...target, pid: fg.pid, project: project(fg.cwd), label: agent + ' / ' + label, state };
}

export async function discover(): Promise<Candidate[]> {
  const [{host_id}, {sessions}] = await Promise.all([query('whoami', '--json'), query('ls', '--json')]);
  const groups = await Promise.all(sessions.map(async ({session_id, label}: {session_id: string; label: string}) => {
    const found: Candidate[] = [];
    try {
      const {blocks} = await query('block', 'ls', '-s', session_id, '--json');
      for (const b of blocks) {
        if (!host_id || b.host_id !== host_id || b.block_id === process.env.REX_BLOCK) continue;
        try {
          const candidate = await inspect({session: session_id, block: b.block_id}, label);
          if (candidate) found.push(candidate);
        } catch { /* Block closed or does not implement terminal methods. */ }
      }
    } catch { /* Session closed during discovery. */ }
    return found;
  }));
  return groups.flat();
}

export async function start(candidate: Candidate, pickup: db.Pickup) {
  const { session, block, pid, label } = candidate;
  const current = await inspect({session, block}, label.slice(label.indexOf(' / ') + 3));
  if (!current || current.pid !== pid || current.project !== candidate.project || current.label !== label)
    throw Error('Agent changed. Refresh the picker.');
  if (!['unknown','idle'].includes(current.state)) throw Error('Agent is busy or blocked');
  const link = db.connect({session, block, pid, label, project: current.project}, pickup);
  const prompt = [
    'Use the local tq queue in this project. Run tq claim --wait ' + link.token + ' and wait for its JSON task.',
    'Work only on the returned task within existing permissions, verify it, then run tq submit ID "summary and checks" with its id.',
    pickup === 'single' ? 'Stop after one task.' : 'Repeat the same claim command after each successful submission.',
    'Stop on errors or disconnect. If blocked ask me. Never approve tasks.',
  ].join(' ');
  try { rex('send', '-s', session, '-b', block, '--submit', prompt); }
  catch {
    db.control(link.token, 'disconnect');
    throw Error('Rex send failed. Check the agent before retrying.');
  }
}
