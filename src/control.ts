// @ts-nocheck
/**
 * HunterBOSbrowser — loopback control daemon.
 *
 * This is intentionally NOT an MCP server and NOT reachable from outside the
 * sandbox. The Daytona MCP `execute_command` tool runs the `hb` CLI inside the
 * sandbox, and `hb` calls this local HTTP server on 127.0.0.1.
 *
 * Routes:
 *   GET  /health              liveness + browser status (no auth, loopback only)
 *   GET  /tools               tool catalog (Bearer local token)
 *   POST /tools/call          { "name": "...", "arguments": { ... } }
 *   POST /control             alias of /tools/call
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import { timingSafeEqual } from 'crypto';
import {
  APP_NAME,
  APP_VERSION,
  APP_EDITION,
  Config,
  publicConfig,
  resolveControlToken,
} from './config.js';
import { BrowserManager } from './browser.js';
import { getToolsList, handleToolCall } from './tools.js';

const MAX_BODY_BYTES = 4_500_000;

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

class BodyError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function readJsonBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new BodyError(413, 'Request body too large');
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BodyError(400, 'Invalid JSON body');
  }
}

export function createControlServer(cfg: Config, browserManager: BrowserManager): Server {
  const controlToken = resolveControlToken(cfg, true);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      const method = (req.method ?? 'GET').toUpperCase();

      if (url.pathname === '/health') {
        if (method !== 'GET') {
          res.setHeader('Allow', 'GET');
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
          return;
        }
        sendJson(res, 200, {
          status: 'ok',
          uptimeSec: Math.round(process.uptime()),
          toolCount: getToolsList().length,
          browser: {
            ready: browserManager.isReady(),
            activeSessions: browserManager.activeSessions,
          },
          ...publicConfig(cfg),
        });
        return;
      }

      const auth = headerValue(req.headers.authorization);
      const supplied = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
      if (!safeEqual(supplied, controlToken)) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="hunterbosbrowser-control"');
        sendJson(res, 401, { ok: false, error: 'unauthorized', message: 'Local control token required' });
        return;
      }

      if (url.pathname === '/tools') {
        if (method !== 'GET') {
          res.setHeader('Allow', 'GET');
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
          return;
        }
        const tools = getToolsList();
        sendJson(res, 200, { ok: true, count: tools.length, tools });
        return;
      }

      if (url.pathname === '/tools/call' || url.pathname === '/control') {
        if (method !== 'POST') {
          res.setHeader('Allow', 'POST');
          sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
          return;
        }
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { ok: false, error: 'invalid_request', message: 'JSON object body required' });
          return;
        }
        const name = body.name ?? body.tool;
        const args = body.arguments ?? body.args ?? {};
        if (typeof name !== 'string' || !name) {
          sendJson(res, 400, { ok: false, error: 'invalid_request', message: 'name is required' });
          return;
        }
        if (args === null || typeof args !== 'object' || Array.isArray(args)) {
          sendJson(res, 400, { ok: false, error: 'invalid_request', message: 'arguments must be an object' });
          return;
        }

        try {
          const result = await handleToolCall(name, args, cfg, browserManager);
          const isError = !!result?.isError;
          sendJson(res, 200, { ok: !isError, isError, ...result });
        } catch (err: any) {
          console.error(`Tool ${name} failed:`, err);
          const payload = {
            ok: false,
            error: { code: 'INTERNAL_ERROR', message: err?.message ?? String(err) },
          };
          sendJson(res, 500, {
            ok: false,
            isError: true,
            content: [{ type: 'text', text: JSON.stringify(payload) }],
          });
        }
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: 'not_found',
        message: `No route ${method} ${url.pathname}. Use /health, /tools, or /tools/call.`,
      });
    } catch (err: any) {
      if (err instanceof BodyError) {
        sendJson(res, err.status, { ok: false, error: 'bad_request', message: err.message });
        return;
      }
      console.error('Control server error:', err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal_error' });
    }
  });

  // Browser tool calls can be slow; keep generous timeouts for the loopback CLI.
  server.requestTimeout = 300_000;
  server.headersTimeout = 65_000;
  server.keepAliveTimeout = 65_000;

  return server;
}
