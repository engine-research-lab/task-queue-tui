import { basename } from 'node:path';
import { project } from './agents';
import { query, rex } from './rex';
import * as db from './db';

type Target = { session: string; block: string };
export type Candidate = Target & {
  pid: number; label: string; project: string; state: string;
};

type Foreground = {
  pid: number; cwd: string; name: string; script?: string; invoked_path?: string; path?: string;
};
type ProgramStatus = { state: string; app?: string; effective_app?: string };

const excluded = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'nu',
  'pwsh', 'powershell', 'login', 'ssh', 'mosh', 'tmux', 'screen', 'tq']);

export function describeProgram(fg: Foreground, records: ProgramStatus[]) {
  const executable = basename(fg.invoked_path || fg.path || fg.name);
  const name = basename(fg.script || executable).replace(/\.[cm]?js$/, '');
  if ([fg.name, executable, name].some(part => excluded.has(part))) return;
  const reported = records.find(r => r.app || r.effective_app);
  const agent = reported?.app || reported?.effective_app || name;
  if (!agent || excluded.has(agent)) return;
  const state = records.find(r => !['idle', 'done'].includes(r.state))?.state
    || (records.length ? 'idle' : 'unknown');
  return { agent, state };
}

async function inspect(target: Target, label: string): Promise<Candidate | undefined> {
  const call = (method: string) => query('block', 'call', '-s', target.session, '-b', target.block, method);
  const fg = (await call('process')).foreground;
  if (!fg?.pid || !fg.cwd) return;
  const program = describeProgram(fg, (await call('program_status')).records);
  if (!program) return;
  return { ...target, pid: fg.pid, project: project(fg.cwd), label: program.agent + ' / ' + label, state: program.state };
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
  // Put programs reporting status first. Keep other clients available for manual selection.
  const candidates: Candidate[] = groups.flat();
  return candidates.sort((a, b) => Number(a.state === 'unknown') - Number(b.state === 'unknown'));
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
