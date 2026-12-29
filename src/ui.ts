import { basename } from 'node:path';
import { discover, start, type Candidate } from './connect';
import { jump } from './rex';
import { project } from './agents';
import blessed from 'blessed';
import type { Task } from './types';
import { typeLabel, ENERGY_NAMES, ALL_ENERGY_LEVELS } from './types';
import * as db from './db';
import type { ThemeColors } from './theme';
import { getTheme, nextTheme } from './theme';

// Parse CLI args
const cliTheme = process.argv.find(a => a.startsWith('--theme='));
const initThemeName = cliTheme ? cliTheme.split('=')[1] : 'grey';
const typesArg = process.argv.find(a => a.startsWith('--types='));
const DEFAULT_TYPES = ['thinking', 'build', 'design', 'admin'];
const DEFAULT_TYPE_INDEX = 2;

function parseTaskTypes(): string[] {
  if (!typesArg) return DEFAULT_TYPES;

  const seen = new Set<string>();
  const parsed = typesArg
    .split('=')
    .slice(1)
    .join('=')
    .split(',')
    .map(t => t.trim())
    .filter(t => t.length > 0 && t.length <= 20)
    .filter(t => {
      const key = t.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  return parsed.length > 0 ? parsed : DEFAULT_TYPES;
}

const taskTypes: string[] = parseTaskTypes();

// Current theme colors - module-level, swapped on theme change
const initTheme = getTheme(initThemeName);
let C: ThemeColors = initTheme.colors;
let currentTheme = initTheme.name;

type Mode = 'queue' | 'focus' | 'add' | 'edit' | 'history' | 'agents' | 'connect';
let candidates: Candidate[] = [];
let links: db.Link[] = [];
let pickerIndex = 0;
let pickerStep: 'choose' | 'pickup' | 'confirm' = 'choose';
const pickups = ['auto', 'single', 'demand'] as const;
const pickupNames = ['Auto-pickup', 'Single task', 'On demand'];
let pickupIndex = 0;

let scanning = false;
let sending = false;
async function scan() {
  mode = 'connect';
  scanning = true;
  refresh();
  try {
    candidates = await discover();
    links = db.connections();
  } catch (error) { candidates = []; throw error; } finally { scanning = false; }
  if (mode !== 'connect') return;
  for (const link of links) {
    if (!candidates.some(c => c.block === link.block))
      candidates.push({...link, state: 'unavailable'});
  }
  pickerStep = 'choose';
  pickerIndex = Math.min(pickerIndex, Math.max(0, candidates.length - 1));
  mode = 'connect';
}

function selectedLink(c: Candidate) {
  return links.find(l => l.block === c.block);
}

function pickerRow(c: Candidate) {
  const link = selectedLink(c);
  let status = c.state;
  if (link) {
    const running = agentRows.some(t => t.status === 'running' && t.rex?.block === c.block);
    const state = link.pid !== c.pid || c.state === 'unavailable' ? 'unavailable'
      : link.paused ? 'paused' : running ? 'running' : !link.seen ? 'sent'
      : Date.now() - link.seen > 20000 ? 'check agent' : link.requested ? 'assigned' : 'waiting';
    status = link.pickup + ' / ' + state;
  }
  return trunc(plain(status.padEnd(22) + c.label + '  ' + c.block.slice(-6) + '  ' + c.project), iw(4));
}

function renderPicker() {
  if (scanning || sending) {
    ui.pullBtn.setContent(scanning ? '\nFinding agents in Rex...' : '\nChecking agent and sending prompt...');
    ui.taskList.setItems([]);
    ui.detailLine.setContent('');
    return;
  }
  const c = candidates[pickerIndex];
  const choosing = pickerStep === 'choose';
  const confirm = pickerStep === 'confirm';
  const rows = choosing ? candidates.map(pickerRow) : confirm
    ? [plain(c.label + '  ' + c.block.slice(-6) + '  /  ' + pickupNames[pickupIndex]), plain(c.project)]
    : ['Auto-pickup   Take the next task and repeat', 'Single task   Wait for one task, then stop', 'On demand     Wait for your assignment'];
  ui.pullBtn.setContent('\n' + (choosing ? 'CONNECT AGENT   /   Local Rex' : confirm ? 'Is this an agent with an empty, idle prompt?' : plain(c.label)));
  ui.taskList.setItems(rows.length ? rows : ['No eligible programs in local Rex panes']);
  ui.taskList.select(choosing ? pickerIndex : confirm ? 0 : pickupIndex);
  ui.detailLine.setContent(plain(confirm ? 'Y sends queue instructions to this terminal. Esc cancels.'
    : choosing && c && selectedLink(c)?.pickup === 'demand' ? 'Assign: ' + (agentRows[agentIndex]?.name || 'Select a ready task first')
    : c?.project || 'Start a terminal agent in Rex, then press R.'));
}

async function pickerKey(name: string) {
  const c = candidates[pickerIndex];
  const link = c && selectedLink(c);
  const delta = name === 'up' || name === 'k' ? -1 : name === 'down' || name === 'j' ? 1 : 0;
  if (name === 'escape' || name === 'q') {
    if (pickerStep === 'choose') mode = 'agents';
    else pickerStep = 'choose';
  } else if (pickerStep === 'confirm') {
    if (name !== 'y') return;
    pickerStep = 'choose';
    sending = true;
    refresh();
    try { await start(c, pickups[pickupIndex]); }
    finally { sending = false; }
    mode = 'agents';
    toast('Prompt sent. C to check pickup.');
  } else if (pickerStep === 'pickup') {
    pickupIndex = Math.max(0, Math.min(2, pickupIndex + delta));
    if (name === 'enter') pickerStep = 'confirm';
  } else if (delta) {
    pickerIndex = Math.max(0, Math.min(candidates.length - 1, pickerIndex + delta));
  } else if (name === 'r') await scan();
  else if (link && (name === 'd' || name === 'p' || name === 'a')) {
    if (name === 'a' && (c.state === 'unavailable' || c.pid !== link.pid)) throw Error('Reconnect the agent first');
    db.control(link.token, name === 'd' ? 'disconnect' : name === 'p' ? 'pause' : 'assign', agentRows[agentIndex]?.id);
    links = db.connections();
    if (name === 'a') { mode = 'agents'; toast('Task reserved'); }
  } else if (c && name === 'enter') {
    if (link) { jump({rex: link}); return; }
    if (!['idle','unknown'].includes(c.state)) throw Error('Agent unavailable. Refresh when idle.');
    pickupIndex = 0;
    pickerStep = 'pickup';
  }
}

let agentRows: Task[] = [];
let agentIndex = 0;
let addingAgent = false;
function plain(text: string) { return text.replace(/[{}\x00-\x1f\x7f]/g, ' '); }


let mode: Mode = 'queue';
let sel = 0, hsel = 0, editId: string | null = null, elapsed = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let toaster: ReturnType<typeof setTimeout> | null = null;
let an = '', ae = 1, at = Math.min(DEFAULT_TYPE_INDEX, taskTypes.length - 1);
let ef = 0, ee = 1, et = Math.min(DEFAULT_TYPE_INDEX, taskTypes.length - 1);
let editName = '';
let lastDeleted: Task | null = null;

function p2(n: number) { return n < 10 ? '0' + n : '' + n; }
function ft(s: number) { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60; return h > 0 ? `${p2(h)}:${p2(m)}:${p2(sec)}` : `${p2(m)}:${p2(sec)}`; }
let visible: Task[] = [];
let revision: string | undefined;
let pending: Task | undefined;
const currentProject = project();
function display(text: string) { return blessed.escape(text.replace(/[\x00-\x1f\x7f]/g, ' ')); }
function cw() { return process.stdout.columns || 80; }
function iw(inset: number) { return Math.max(20, cw() - inset); }
function trunc(s: string, max: number) {
  if (max <= 0) return '';
  if (s.length <= max) return s;
  if (max <= 3) return s.slice(0, max);
  return s.slice(0, max - 3) + '...';
}
function fitPair(left: string, right: string, width: number, minPad = 1) {
  if (right.length >= width) return { left: '', pad: '', right: trunc(right, width) };
  const fittedLeft = trunc(left, width - right.length - minPad);
  return {
    left: fittedLeft,
    pad: ' '.repeat(Math.max(0, width - fittedLeft.length - right.length)),
    right,
  };
}

// Shortcuts for color tags
function fg(c: string) { return `{${c}-fg}`; }
function close(c: string) { return `{/${c}-fg}`; }

function pf() { return fg(C.primary); }
function pc() { return close(C.primary); }
function df() { return fg(C.dim); }
function dc() { return close(C.dim); }
function gf() { return fg(C.gray); }
function gc() { return close(C.gray); }
function of() { return fg(C.orange); }
function oc() { return close(C.orange); }

// ─── Content builders ──────────────────────────────────────

function sc() {
  const width = iw(2);
  const title = mode === 'agents' ? 'Agents' : mode === 'history' ? 'History' : 'Tasks';
  const count = mode === 'agents' ? db.listAgents().length : visible.length;
  const completed = db.getStats().today;
  const right = completed ? completed + ' done today' : '';
  const parts = fitPair(mode === 'history' ? title : title + '  ' + count, right, width);
  return `${pf()}${parts.left}${pc()}${parts.pad}${gf()}${parts.right}${gc()}`;
}

function sp() { return `${df()}${'-'.repeat(Math.max(0, cw()))}${dc()}`; }

function pb() {
  if (!visible.length) return '';
  return '\n' + gf() + (pending ? 'Send to agents?   Y Send   Esc Cancel' : 'Up next') + gc();
}

function tl(t: Task) {
  const label = t.project ? basename(t.project) : '';
  const parts = fitPair(t.name, trunc(label, Math.floor(iw(4) / 3)), iw(4));
  return display(parts.left + parts.pad + parts.right);
}

function hl(t: Task) {
  const completed = (t.completed_at ?? t.created_at).slice(0, 10);
  const parts = fitPair(t.name, completed, iw(4));
  return display(parts.left + parts.pad + parts.right);
}

function dl() {
  if (mode === 'add') return '';
  const t = visible[sel];
  if (!t) return '';
  const hint = pending ? (pending.project || currentProject)
    : (t.origin ? 'O Source   ' : '') + 'G Send to agents   ' + typeLabel(t.task_type) + ' · ' + t.energy_level;
  return gf() + display(trunc(hint, iw(4))) + gc();
}

function hd() {
  const done = db.getCompleted(100);
  if (done.length === 0 || hsel >= done.length) return `${gf()}No completed tasks yet${gc()}`;
  const t = done[hsel];
  const when = t.completed_at ? t.completed_at.slice(0, 10) : 'unknown date';
  return `${gf()}COMPLETED:${done.length}  ${when}  TYPE:${typeLabel(t.task_type)}  ENERGY:${ENERGY_NAMES[t.energy_level]}${gc()}`;
}

function fc() {
  const width = iw(2);
  const items = mode === 'connect'
    ? pickerStep === 'choose' ? ['Enter Select', 'R Refresh', 'P Pause/Resume', 'A Assign', 'D Disconnect', 'Esc Back']
      : pickerStep === 'confirm' ? ['Y Send', 'Esc Cancel'] : ['Up/Down', 'Enter Select', 'Esc Back']
    : mode === 'agents'
    ? ['C Connect', 'A Add', 'Enter Jump', 'F Approve', 'Q Back']
    : mode === 'focus'
    ? ['[F]inish', '[R]eturn', '[SPACE] Swap', '[Q]uit focus']
    : mode === 'add'
      ? addingAgent ? ['Enter Queue', 'Esc Cancel'] : ['[ENTER] Add', '[UP/DOWN] Energy', '[LEFT/RIGHT] Type', '[ESC] Cancel']
      : mode === 'edit'
        ? ['[TAB] Field', '[LEFT/RIGHT] Change', '[ENTER] Save', '[ESC] Cancel']
        : mode === 'history'
          ? ['[UP/DOWN] History', '[H] Queue', '[Q] Queue', '[ESC] Queue']
          : ['[X] Agents', '[A]dd', '[UP/DOWN]', '[E]dit', '[D]elete', '[U]ndo', '[H]istory', '[J/K] Reorder', '[SPACE] Pull', '[T]heme', '[Q]uit'];
  const full = items.join('  ');
  const compact = mode === 'queue'
    ? 'A Add  Enter Focus  X Agents  E Edit  D Delete  U Undo  H History  Q Quit'
    : full;
  return `${gf()}${trunc(mode === 'queue' ? compact : full, width)}${gc()}`;
}

// ─── Add bar ───────────────────────────────────────────────

function abc(): string {
  if (addingAgent) return 'Agent task > ' + plain(an) + '_';
  const en = ALL_ENERGY_LEVELS[ae], ty = taskTypes[at];
  const cur = '_';
  const inputWidth = Math.max(10, iw(4) - 2);
  const namePart = an.length > 0
    ? `${pf()}${trunc(an, inputWidth)}${cur}${pc()}`
    : `${pf()}${cur}${pc()}${df()}  type task name...${dc()}`;
  return (
    `${pf()}>${pc()} ${namePart}\n` +
    `${df()}ENERGY:${dc()} ${pf()}${ENERGY_NAMES[en]}${pc()}` +
    `  ${df()}TYPE:${dc()} ${pf()}${typeLabel(ty)}${pc()}`
  );
}

// ─── Focus mode ────────────────────────────────────────────

function fh(act: Task) {
  const ts = `[${ft(elapsed)}]`, label = 'ACTIVE TASK';
  const parts = fitPair(label, ts, iw(4));
  return `${pf()}${parts.left}${pc()}${parts.pad}${of()}${parts.right}${oc()}`;
}
function fti() { return `${of()}ELAPSED: ${ft(elapsed)}${oc()}`; }
function fa() { return `  ${pf()}[F]${pc()}${gf()}inish${gc()}  ${pf()}[R]${pc()}${gf()}eturn${gc()}  ${pf()}[SPACE]${pc()}${gf()} Swap${gc()}`; }
function fs(act: Task) {
  let s = '';
  if (act.definition_of_done) s += `\n  ${df()}Definition of done:${dc()}\n  ${pf()}${act.definition_of_done}${pc()}\n`;
  if (act.sub_steps && act.sub_steps.length > 0) {
    s += `\n  ${df()}Steps:${dc()}\n`;
    act.sub_steps.forEach((step, i) => { s += `  ${gf()}[${p2(i + 1)}]${gc()} ${pf()}${step}${pc()}\n`; });
  }
  return s;
}

// ─── Edit form (overlay) ───────────────────────────────────

function efc() {
  if (!editId) return '';
  const task = db.getTask(editId);
  if (!task) return '';
  const nameValue = display(editName);
  const ns = ef === 0 ? `${pf()}${trunc(nameValue, iw(4) - 12)}_${pc()}` : `${df()}${trunc(nameValue, iw(4) - 12)}${dc()}`;
  const es = ef === 1 ? `${pf()}< ${ENERGY_NAMES[ALL_ENERGY_LEVELS[ee]]} >${pc()}` : `${df()}  ${ENERGY_NAMES[ALL_ENERGY_LEVELS[ee]]}  ${dc()}`;
  const ts = ef === 2 ? `${pf()}< ${typeLabel(taskTypes[et])} >${pc()}` : `${df()}  ${typeLabel(taskTypes[et])}  ${dc()}`;
  return (
    `  ${df()}--- EDIT TASK -----------------------------------${dc()}\n` +
    `  Name:   ${ns}\n` +
    `  Energy: ${es}\n` +
    `  Type:   ${ts}\n` +
    `  ${gf()}[TAB] Next  type to rename  [ENTER] Save  [ESC] Cancel${gc()}`
  );
}

// ─── UI refs ───────────────────────────────────────────────

interface R {
  screen: blessed.Widgets.Screen;
  statusBar: blessed.Widgets.BlessedElement;
  statusLine: blessed.Widgets.BlessedElement;
  sep1: blessed.Widgets.BlessedElement;
  sep2: blessed.Widgets.BlessedElement;
  footer: blessed.Widgets.BlessedElement;
  pullBtn: blessed.Widgets.BlessedElement;
  queueBox: blessed.Widgets.BlessedElement;
  taskList: blessed.Widgets.ListElement;
  detailLine: blessed.Widgets.BlessedElement;
  addBar: blessed.Widgets.BlessedElement;
  focusBox: blessed.Widgets.BlessedElement;
  focusHeader: blessed.Widgets.BlessedElement;
  focusName: blessed.Widgets.BlessedElement;
  focusTimer: blessed.Widgets.BlessedElement;
  focusSteps: blessed.Widgets.BlessedElement;
  focusActions: blessed.Widgets.BlessedElement;
  editBox: blessed.Widgets.BlessedElement;
}
let ui: R = null!;

// ─── Theme application ─────────────────────────────────────

function applyThemeStyles(): void {
  ui.taskList.style!.item!.fg = C.primary;
  (ui.taskList.style!.selected as any).fg = C.primary;
  ui.screen.cursor.color = C.primary;
}

// ─── Refresh ───────────────────────────────────────────────

function refresh() {
  if (mode === 'queue' || mode === 'agents' || mode === 'history') revision = db.revision();
  if (mode === 'queue' || mode === 'add') {
    const id = visible[sel]?.id;
    visible = db.getQueued();
    const index = visible.findIndex(t => t.id === id);
    sel = index < 0 ? Math.min(sel, Math.max(0, visible.length - 1)) : index;
    if (pending && (pending.id !== visible[sel]?.id || pending.name !== visible[sel]?.name)) pending = undefined;
  }
  ui.statusBar.setContent(sc());
  ui.sep1.setContent(sp());
  ui.sep2.setContent(sp());
  ui.footer.setContent(fc());

  if (mode === 'focus') {
    const act = db.getActive();
    if (!act) { mode = 'queue'; refresh(); return; }
    ui.queueBox.hide(); ui.editBox.hide(); ui.focusBox.show(); ui.pullBtn.setContent('');
    ui.focusHeader.setContent(fh(act));
    ui.focusName.setContent(`${pf()}${display(trunc(act.name, iw(4)))}${pc()}`);
    ui.focusTimer.setContent(fti());
    ui.focusSteps.setContent(fs(act));
    ui.focusActions.setContent(fa());
  } else if (mode === 'edit') {
    ui.queueBox.hide(); ui.focusBox.hide(); ui.editBox.show(); ui.pullBtn.setContent('');
    ui.editBox.setContent(efc());
  } else if (mode === 'connect') {
    ui.focusBox.hide(); ui.editBox.hide(); ui.addBar.hide(); ui.queueBox.show();
    (ui.queueBox as any).bottom = 4;
    renderPicker();
  } else if (mode === 'agents') {
    ui.focusBox.hide(); ui.editBox.hide(); ui.addBar.hide(); ui.queueBox.show();
    (ui.queueBox as any).bottom = 4;
    const previous = agentRows[agentIndex]?.id;
    agentRows = db.listAgents();
    agentIndex = Math.max(0, agentRows.findIndex(t => t.id === previous));
    ui.pullBtn.setContent('\nAGENTS   /   [A] Add to current project');
    ui.taskList.setItems(agentRows.length ? agentRows.map(t =>
      trunc(plain(t.status.toUpperCase().padEnd(9) + t.name), iw(4))) : ['No agent tasks']);
    ui.taskList.select(agentIndex);
    const row = agentRows[agentIndex];
    ui.detailLine.setContent(row ? trunc(plain(row.id + '  ' + (row.result || row.project || '')), iw(4)) : '');
  } else if (mode === 'history') {
    ui.focusBox.hide(); ui.editBox.hide(); ui.addBar.hide();
    (ui.queueBox as any).bottom = 4;
    ui.queueBox.show();
    ui.pullBtn.setContent(`\n${pf()}COMPLETED TASKS${pc()}\n`);
    ui.detailLine.setContent(hd());

    const done = db.getCompleted(100);
    if (done.length === 0) {
      ui.taskList.setItems([`${df()}(no completed tasks yet)${dc()}`]);
    } else {
      if (hsel >= done.length) hsel = Math.max(0, done.length - 1);
      ui.taskList.setItems(done.map(t => hl(t)));
      ui.taskList.select(hsel);
    }
  } else if (mode === 'add') {
    ui.queueBox.show(); ui.focusBox.hide(); ui.editBox.hide();
    (ui.queueBox as any).bottom = 6;
    ui.pullBtn.setContent('');
    ui.addBar.show();
    ui.addBar.setContent(abc());
    ui.detailLine.setContent('');
    const q = visible;
    if (q.length === 0) {
      ui.taskList.setItems([
        `${df()}Add your first task below.${dc()}`,
        `${df()}Press ENTER to save it, then SPACE to focus.${dc()}`,
      ]);
    } else {
      if (sel >= q.length) sel = Math.max(0, q.length - 1);
      ui.taskList.setItems(q.map(t => tl(t)));
      ui.taskList.select(sel);
    }
  } else {
    ui.focusBox.hide(); ui.editBox.hide(); ui.addBar.hide();
    (ui.queueBox as any).bottom = 4;
    ui.queueBox.show(); ui.pullBtn.setContent(pb());
    ui.detailLine.setContent(dl());

    const q = visible;
    if (q.length === 0) {
      ui.taskList.setItems([
        `${gf()}No tasks. Press A to add one.${gc()}`,
      ]);
    } else {
      if (sel >= q.length) sel = Math.max(0, q.length - 1);
      ui.taskList.setItems(q.map(t => tl(t)));
      ui.taskList.select(sel);
    }
  }
  ui.screen.render();
}

function toast(msg: string) {
  ui.statusLine.setContent(`${pf()}${display(trunc(msg, iw(4)))}${pc()}`);
  if (toaster) clearTimeout(toaster);
  toaster = setTimeout(() => { ui.statusLine.setContent(''); ui.screen.render(); }, 2500);
  ui.screen.render();
}

function goQueue() { if (timer) { clearInterval(timer); timer = null; } elapsed = 0; mode = 'queue'; refresh(); }

function goFocus() {
  const act = db.getActive();
  if (!act) { goQueue(); return; }
  mode = 'focus'; elapsed = 0;
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    elapsed++;
    if (!db.getActive()) { goQueue(); return; }
    ui.focusTimer.setContent(fti());
    ui.focusHeader.setContent(fh(db.getActive()!));
    ui.screen.render();
  }, 1000);
  refresh();
}

function cycleTheme(): void {
  const next = nextTheme(currentTheme);
  currentTheme = next.name;
  C = next.colors;
  applyThemeStyles();
  toast(`Theme: ${next.label}`);
  refresh();
}

// ─── Build ─────────────────────────────────────────────────

export function buildUI() {
  const screen = blessed.screen({
    smartCSR: true, title: 'Task Queue',
    cursor: { artificial: true, blink: true, shape: 'underline', color: C.primary },
    fastCSR: true, useBCE: true, forceUnicode: true,
  });

  const statusBar = tx(screen, { top: 0, left: 1, right: 1, height: 1 });
  const sep1 = tx(screen, { top: 1, left: 0, right: 0, height: 1 });
  const pullBtn = tx(screen, { top: 2, left: 2, right: 2, height: 3 });
  const queueBox = bx(screen, { top: 5, left: 0, right: 0, bottom: 4 });
  const taskList = blessed.list({
    parent: queueBox, top: 0, left: 2, right: 2, bottom: 0,
    keys: false, vi: false, tags: true, mouse: false,
    style: {
      selected: { fg: C.primary, bold: false, inverse: true },
      item: { fg: C.primary },
    },
  });
  const detailLine = tx(screen, { left: 2, right: 2, bottom: 4, height: 1 });
  const addBar = blessed.text({
    parent: screen, left: 2, right: 2, bottom: 4, height: 2,
    fg: C.primary, tags: true, hidden: true,
  });
  const sep2 = tx(screen, { bottom: 2, left: 0, right: 0, height: 1 });
  const footer = tx(screen, { bottom: 1, left: 1, right: 1, height: 1 });
  const statusLine = tx(screen, { bottom: 0, left: 1, right: 1, height: 1 });

  // Focus mode
  const focusBox = bx(screen, { top: 2, left: 2, right: 2, bottom: 2, hidden: true });
  const focusHeader = tx(focusBox, { top: 0, left: 0, right: 0, height: 1 });
  const focusName = tx(focusBox, { top: 2, left: 0, right: 0, height: 2 });
  const focusTimer = tx(focusBox, { top: 4, left: 0, right: 0, height: 2 });
  const focusSteps = blessed.text({
    parent: focusBox, top: 6, left: 0, right: 0, bottom: 3,
    fg: C.primary, tags: true, scrollable: true,
    scrollbar: { style: { fg: C.dim } },
  });
  const focusActions = tx(focusBox, { bottom: 0, left: 0, right: 0, height: 3 });

  // Edit overlay
  const editBox = bx(screen, { top: 2, left: 2, right: 2, bottom: 2, hidden: true, tags: true });

  ui = { screen, statusBar, statusLine, sep1, sep2, footer, pullBtn, queueBox, taskList, detailLine, addBar, focusBox, focusHeader, focusName, focusTimer, focusSteps, focusActions, editBox };
  applyThemeStyles();
  if (db.getActive()) goFocus();
  else goQueue();

  // ── Keyboard ────────────────────────────────────────

  screen.on('keypress', async (ch: string, key: any) => {
    if (!key) return;
    const { name, shift } = key;

    if (sending) return;
    if (scanning && mode === 'connect') {
      if (name === 'escape' || name === 'q') { mode = 'agents'; refresh(); }
      return;
    }
    if (mode === 'queue' && pending) {
      const task = pending;
      pending = undefined;
      if (name === 'y') {
        const sent = db.delegate(task.id, task.project || currentProject, task.name);
        if (sent) {
          mode = 'agents';
          agentRows = [sent]; agentIndex = 0;
        } else toast('Task changed. Try again.');
      }
      refresh(); return;
    }
    // Global theme toggle
    if (name === 't' && shift && mode !== 'add' && mode !== 'edit') {
      cycleTheme();
      return;
    }

    if (mode === 'connect' || ((mode === 'agents' || mode === 'queue') && name === 'c')) {
      try {
        if (mode === 'connect') await pickerKey(name);
        else { agentRows = db.listAgents(); pickerIndex = 0; if (!scanning) await scan(); }
      } catch (error) {
        toast(plain(error instanceof Error && !error.message.includes('Command failed') ? error.message : 'Rex unavailable. Check your local server.'));
      }
      refresh(); return;
    }
    if (mode === 'agents') {
      const row = agentRows[agentIndex];
      if (name === 'escape' || name === 'q' || name === 'x') { goQueue(); return; }
      if (name === 'a') { addingAgent = true; mode = 'add'; an = ''; refresh(); return; }
      if ((name === 'up' || name === 'k') && agentIndex > 0) agentIndex--;
      if ((name === 'down' || name === 'j') && agentIndex + 1 < agentRows.length) agentIndex++;
      try {
        if (name === 'enter') jump(row);
        if (name === 'f' && row?.status === 'review') db.transition(row.id, 'approve');
      } catch { toast('Cannot open or update assignment'); }
      refresh(); return;
    }
    if (mode === 'add' && addingAgent) {
      if (name === 'escape' || name === 'enter') {
        if (name === 'enter' && an.trim()) db.enqueueAgent(an.trim(), project());
        addingAgent = false; an = ''; mode = 'agents'; refresh(); return;
      }
    }
    if (mode === 'add') {
      if (name === 'escape') { goQueue(); return; }
      if (name === 'enter') {
        if (!an.trim()) { toast('Task name required'); return; }
        db.addTask(an.trim(), ALL_ENERGY_LEVELS[ae], taskTypes[at], { project: currentProject });
        an = ''; toast('Task added'); goQueue(); return;
      }
      if (name === 'up') { ae = (ae + 1) % 3; refresh(); return; }
      if (name === 'down') { ae = (ae - 1 + 3) % 3; refresh(); return; }
      if (name === 'right') { at = (at + 1) % taskTypes.length; refresh(); return; }
      if (name === 'left') { at = (at - 1 + taskTypes.length) % taskTypes.length; refresh(); return; }
      if (name === 'backspace') { an = an.slice(0, -1); refresh(); return; }
      if (ch && ch.length === 1 && ch.charCodeAt(0) >= 32) { an += ch; refresh(); }
      return;
    }

    if (mode === 'edit') {
      if (name === 'escape') { editId = null; editName = ''; goQueue(); return; }
      if (name === 'enter') {
        if (!editId) return;
        const trimmedName = editName.trim();
        if (!trimmedName) { toast('Task name required'); return; }
        const updated = db.updateTask(editId, { name: trimmedName, energy_level: ALL_ENERGY_LEVELS[ee], task_type: taskTypes[et] });
        editId = null; editName = ''; toast(updated ? 'Task updated' : 'Task moved or deleted. Edit skipped.'); goQueue(); return;
      }
      if (name === 'tab') { ef = (ef + 1) % 3; refresh(); return; }
      if (ef === 0) {
        if (name === 'backspace') { editName = editName.slice(0, -1); refresh(); return; }
        if (ch && ch.length === 1 && ch.charCodeAt(0) >= 32) { editName += ch; refresh(); return; }
      }
      if (name === 'left' || name === 'right') {
        const d = name === 'left' ? -1 : 1;
        if (ef === 1) ee = (ee + d + 3) % 3;
        else if (ef === 2) et = (et + d + taskTypes.length) % taskTypes.length;
        refresh(); return;
      }
      return;
    }

    if (mode === 'history') {
      if (name === 'q' || name === 'escape' || name === 'h') { goQueue(); return; }
      if (name === 'up' || (name === 'k' && !shift)) { if (hsel > 0) { hsel--; refresh(); } return; }
      if (name === 'down' || (name === 'j' && !shift)) { if (hsel < db.getCompleted(100).length - 1) { hsel++; refresh(); } return; }
      return;
    }

    if (mode === 'focus') {
      if (name === 'q' || name === 'escape') { db.returnActive(); toast('Returned to queue'); goQueue(); return; }
      if (name === 'f') { db.finishActive(); if (timer) { clearInterval(timer); timer = null; } toast('Task completed!'); goQueue(); return; }
      if (name === 'r') { db.returnActive(); if (timer) { clearInterval(timer); timer = null; } toast('Returned to queue'); goQueue(); return; }
      if (name === 'space' || name === 'enter') {
        if (db.getQueued().length === 0) { toast('No tasks to swap with'); return; }
        const swapped = db.swapFirst();
        if (swapped) { toast(`Swapped to: ${swapped.name}`); goFocus(); }
        return;
      }
      return;
    }

    if (name === 'x') { mode = 'agents'; refresh(); return; }
    const selected = visible[sel];
    if (name === 'g' && selected) { pending = selected; refresh(); return; }
    if (name === 'o' && selected?.origin) {
      try { jump({rex: selected.origin}); } catch { toast('Source terminal unavailable'); }
      return;
    }
    // Queue mode
    if (name === 'k' && shift) {
      const q = visible;
      if (q.length > 0 && sel < q.length && db.reorderTask(q[sel].id, 'up')) { refresh(); }
      return;
    }
    if (name === 'j' && shift) {
      const q = visible;
      if (q.length > 0 && sel < q.length && db.reorderTask(q[sel].id, 'down')) { refresh(); }
      return;
    }
    if (name === 'up' || (name === 'k' && !shift)) { if (sel > 0) { sel--; ui.taskList.select(sel); refresh(); } return; }
    if (name === 'down' || (name === 'j' && !shift)) { if (sel < visible.length - 1) { sel++; ui.taskList.select(sel); refresh(); } return; }
    if (name === 'space' || name === 'enter') { const p = db.pullNext(name === 'enter' ? selected?.id : undefined); if (p) { toast(`Pulled: ${p.name}`); goFocus(); } else toast('No tasks to pull'); return; }
    if (name === 'a') { mode = 'add'; ae = 1; at = Math.min(DEFAULT_TYPE_INDEX, taskTypes.length - 1); an = ''; refresh(); return; }
    if (name === 'h') { mode = 'history'; hsel = 0; refresh(); return; }
    if (name === 'u') {
      if (!lastDeleted) { toast('Nothing to undo'); return; }
      const restored = db.restoreTask(lastDeleted);
      if (restored) { lastDeleted = null; toast(`Restored: ${restored.name}`); refresh(); }
      else { toast('Could not restore task'); }
      return;
    }
    if (name === 'e') {
      const q = visible;
      if (q.length === 0 || sel >= q.length) return;
      const t = q[sel]; editId = t.id; ef = 0;
      editName = t.name;
      ee = ALL_ENERGY_LEVELS.indexOf(t.energy_level);
      et = taskTypes.indexOf(t.task_type);
      if (et < 0) et = 0;
      mode = 'edit'; refresh(); return;
    }
    if (name === 'd') {
      const q = visible;
      if (q.length === 0 || sel >= q.length) return;
      if (!db.deleteTask(q[sel].id)) {
        toast('Task moved or deleted. Delete skipped.'); refresh(); return;
      }
      lastDeleted = { ...q[sel], sub_steps: [...q[sel].sub_steps] };
      toast('Deleted. Press U to undo');
      if (sel >= db.getQueued().length) sel = Math.max(0, db.getQueued().length - 1);
      refresh(); return;
    }
    if (name === 'q') { process.exit(0); }
  });

  const poll = setInterval(() => {
    if (['queue','history','agents'].includes(mode) && revision !== db.revision()) refresh();
    if (mode === 'connect' && !scanning && !sending && pickerStep === 'choose') {
      links = db.connections();
      refresh();
    }
  }, 450);
  screen.on('destroy', () => clearInterval(poll));
  screen.on('resize', () => refresh());
  return { screen };
}

function tx(parent: any, opts: Record<string, unknown>) { return blessed.text({ parent, fg: C.primary, tags: true, ...opts } as any); }
function bx(parent: any, opts: Record<string, unknown>) { return blessed.box({ parent, ...opts } as any); }
