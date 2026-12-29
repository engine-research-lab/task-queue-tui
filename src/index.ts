#!/usr/bin/env tsx
/**
 * Task Queue TUI - terminal-native task queue manager.
 *
 * Run: npx tsx src/index.ts
 */

import { buildUI } from './ui';
import * as fs from 'node:fs';


const args = process.argv.slice(2);

function version(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf-8')) as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function help(): string {
  return `task-queue-tui

A minimal terminal task queue for doing one task at a time.

Usage:
  tq [options]

  tq capture "task"             Save a personal task in this project
  tq add "task"                 Queue agent work for this repository
  tq list                       List agent work across projects
  tq claim [--wait]             Claim work from an existing Rex block
  tq submit ID "summary"        Send work for review
  tq jump ID                    Focus assigned Rex block
  tq approve ID | requeue ID    Complete or release work

Options:
  --theme=<grey|amber|slate>       Set color theme
  --types=<a,b,c>                  Set custom task types
  -h, --help                       Show help
  -v, --version                    Show version

Inside the TUI:
  A Add    E Edit    D Delete    U Undo delete
  X Agents    C Connect existing Rex agent
  H History    T Theme    Space Pull    Q Quit
`;
}

if (['--help', '-h'].includes(args[0])) {
  console.log(help());
  process.exit(0);
}

if (['--version', '-v'].includes(args[0])) {
  console.log(version());
  process.exit(0);
}

import { command } from './agents';
if (args.length && !args[0].startsWith('-')) {
  command(args).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else {
  buildUI().screen.render();
}
