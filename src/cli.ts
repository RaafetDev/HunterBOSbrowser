#!/usr/bin/env node
// @ts-nocheck
/**
 * `hb` — HunterBOSbrowser CLI for Daytona MCP.
 *
 * Runs inside the private sandbox (via Daytona MCP `execute_command`) and talks
 * only to the loopback control daemon started by `dist/index.js`. The daemon
 * is started automatically on first use (Daytona overrides container CMDs),
 * so every command works even after a sandbox restart.
 *
 * Examples:
 *   hb health
 *   hb tools --names
 *   hb tool browser_navigate '{"url":"https://example.com","sessionId":"main"}'
 *   hb tool browser_get_text '{"sessionId":"main"}'
 *   hb nav https://example.com main
 *   echo '{"sessionId":"main"}' | hb tool browser_get_html -
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import {
  APP_NAME,
  APP_VERSION,
  APP_EDITION,
  loadConfig,
  resolveControlToken,
} from './config.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const daemonEntry = fileURLToPath(new URL('./index.js', import.meta.url));
const daemonLog = process.env.HB_DAEMON_LOG || path.join(os.tmpdir(), 'hunterbos-daemon.log');

const cfg = loadConfig();
if (
  !process.env.CONTROL_TOKEN_FILE &&
  !process.env.HB_CONTROL_TOKEN_FILE &&
  !process.env.CONTROL_TOKEN &&
  !process.env.HB_CONTROL_TOKEN
) {
  cfg.controlTokenFile = path.join(appRoot, '.hunterbos', 'control-token');
}
const baseUrl = (process.env.HB_CONTROL_URL || `http://${cfg.controlHost}:${cfg.controlPort}`).replace(/\/+$/, '');

const HELP = `${APP_NAME} v${APP_VERSION} (${APP_EDITION})

Local CLI inside the private Daytona sandbox. It calls the loopback daemon
(auto-started on first use); it does not start or expose an MCP server.
Control it from Daytona MCP with the execute_command tool, e.g.:
  hb tool browser_navigate '{"url":"https://example.com","sessionId":"main"}'

Usage:
  hb health                              Show daemon/browser health (no auth)
  hb tools [--names]                     List available browser tools
  hb tool <name> [json|@file|-]          Call a browser tool (json arguments)
  hb call <name> [json|@file|-]          Alias of "tool"
  hb nav <url> [sessionId]               Shortcut for browser_navigate
  hb version | --version                 Print version
  hb help | --help                       Show this help

Environment:
  HB_CONTROL_URL          Control daemon URL (default http://127.0.0.1:${cfg.controlPort})
  CONTROL_PORT            Daemon port if not using HB_CONTROL_URL
  CONTROL_TOKEN           Explicit local control token (optional)
  CONTROL_TOKEN_FILE      Token file (default ${cfg.controlTokenFile})
  HB_DAEMON_LOG           Auto-start daemon log file (default ${daemonLog})
`;

function printUsage(exitCode = 0): never {
  (exitCode === 0 ? process.stdout : process.stderr).write(HELP);
  process.exit(exitCode);
}

function authHeaders(): Record<string, string> {
  let token: string;
  try {
    token = resolveControlToken(cfg, false);
  } catch (err: any) {
    console.error(`Error: ${err?.message ?? err}`);
    console.error('The control daemon did not create its token file. Check ' + daemonLog);
    process.exit(2);
  }
  return { Authorization: `Bearer ${token}` };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function daemonHealthy(): Promise<boolean> {
  try {
    const res = await fetch(baseUrl + '/health');
    if (!res.ok) return false;
    const data: any = await res.json();
    return data?.status === 'ok';
  } catch {
    return false;
  }
}

let daemonEnsured = false;
async function ensureDaemon(): Promise<void> {
  if (daemonEnsured) return;
  if (await daemonHealthy()) {
    daemonEnsured = true;
    return;
  }

  let logFd: number | undefined;
  try {
    fs.mkdirSync(path.dirname(daemonLog), { recursive: true });
    logFd = fs.openSync(daemonLog, 'a');
  } catch {
    logFd = undefined;
  }

  try {
    const child = spawn(process.execPath, [daemonEntry], {
      cwd: appRoot,
      env: {
        ...process.env,
        CONTROL_TOKEN_FILE: cfg.controlTokenFile,
        ...(cfg.controlToken ? { CONTROL_TOKEN: cfg.controlToken } : {}),
      },
      detached: true,
      stdio: ['ignore', logFd ?? 'ignore', logFd ?? 'ignore'],
      windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
  } catch (err: any) {
    console.error(`Error: could not start control daemon: ${err?.message ?? err}`);
    process.exit(2);
  } finally {
    if (logFd !== undefined) {
      try {
        fs.closeSync(logFd);
      } catch {
        // ignore
      }
    }
  }

  for (let attempt = 0; attempt < 80; attempt++) {
    await sleep(250);
    if (await daemonHealthy()) {
      daemonEnsured = true;
      return;
    }
  }
  console.error(`Error: control daemon did not become healthy at ${baseUrl}`);
  console.error(`See ${daemonLog} for details.`);
  process.exit(2);
}

async function request(path: string, options: RequestInit = {}, authed = true): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (authed) Object.assign(headers, authHeaders());

  let res: Response;
  try {
    res = await fetch(baseUrl + path, { ...options, headers });
  } catch (err: any) {
    console.error(`Error: cannot reach control daemon at ${baseUrl}: ${err?.message ?? err}`);
    process.exit(2);
  }
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

function readStdinSync(): string {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function parseJsonArgs(input?: string): Record<string, any> {
  let raw = input;
  if (raw === undefined) {
    raw = process.stdin.isTTY ? '' : readStdinSync();
  } else if (raw === '-') {
    raw = readStdinSync();
  } else if (raw.startsWith('@')) {
    raw = fs.readFileSync(raw.slice(1), 'utf8');
  }
  raw = (raw ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return {};
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch (err: any) {
    throw new Error(`Invalid JSON arguments: ${err?.message ?? err}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Tool arguments must be a JSON object');
  }
  return parsed;
}

function printToolResult(data: any, raw = false): void {
  if (raw) {
    console.log(JSON.stringify(data, null, 2));
  } else if (data?.content && Array.isArray(data.content) && data.content.length > 0) {
    const item = data.content[0];
    if (item?.type === 'text' && typeof item.text === 'string') {
      try {
        console.log(JSON.stringify(JSON.parse(item.text), null, 2));
      } catch {
        console.log(item.text);
      }
    } else if (item?.data) {
      console.log(JSON.stringify({ ...data, content: undefined }, null, 2));
      console.log(String(item.data));
    } else {
      console.log(JSON.stringify(data, null, 2));
    }
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
}

async function callTool(name: string, args: Record<string, any>, raw = false): Promise<void> {
  const { status, data } = await request('/tools/call', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, arguments: args }),
  });
  if (status < 200 || status >= 300) {
    console.error(`Error: control daemon returned HTTP ${status}`);
    console.error(JSON.stringify(data, null, 2));
    process.exit(1);
  }
  printToolResult(data, raw);
  if (data?.isError || data?.ok === false) process.exit(1);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  // Pull out an optional --raw anywhere after the command.
  const rawIndex = argv.indexOf('--raw');
  const raw = rawIndex >= 0;
  if (raw) argv.splice(rawIndex, 1);

  const cmd = argv[0];
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') printUsage(0);
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
    console.log(`${APP_NAME} ${APP_VERSION} (${APP_EDITION})`);
    return;
  }

  if (cmd === 'health') {
    await ensureDaemon();
    const { status, data } = await request('/health', {}, false);
    console.log(JSON.stringify(data, null, 2));
    if (status !== 200 || data?.status !== 'ok') process.exit(1);
    return;
  }

  if (cmd === 'tools' || cmd === 'list') {
    await ensureDaemon();
    const { status, data } = await request('/tools');
    if (status !== 200) {
      console.error(JSON.stringify(data, null, 2));
      process.exit(1);
    }
    if (argv.includes('--names')) {
      for (const tool of data.tools ?? []) console.log(tool.name);
    } else {
      console.log(JSON.stringify(data, null, 2));
    }
    return;
  }

  if (cmd === 'tool' || cmd === 'call' || cmd === 'run') {
    const name = argv[1];
    if (!name) {
      console.error('Usage: hb tool <name> [json|@file|-]');
      process.exit(2);
    }
    let args: Record<string, any>;
    try {
      args = parseJsonArgs(argv[2]);
    } catch (err: any) {
      console.error(`Error: ${err?.message ?? err}`);
      process.exit(2);
    }
    await ensureDaemon();
    await callTool(name, args, raw);
    return;
  }

  if (cmd === 'nav' || cmd === 'navigate') {
    const url = argv[1];
    if (!url) {
      console.error('Usage: hb nav <url> [sessionId]');
      process.exit(2);
    }
    const sessionId = argv[2] || process.env.HB_SESSION || 'default';
    await ensureDaemon();
    await callTool('browser_navigate', { url, sessionId }, raw);
    return;
  }

  console.error(`Unknown command: ${cmd}\n`);
  printUsage(2);
}

main().catch((err) => {
  console.error(`Fatal: ${err?.message ?? err}`);
  process.exit(1);
});
