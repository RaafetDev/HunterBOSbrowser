// @ts-nocheck
/**
 * HunterBOSbrowser — MCP server wiring.
 *
 * Exposes the Streamable HTTP endpoint (POST /mcp) implemented manually
 * with Express. Stateless JSON-RPC 2.0 (single and batch requests) with
 * modern and legacy MCP client compatibility.
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import { timingSafeEqual } from 'crypto';
import {
  APP_NAME,
  APP_VERSION,
  SUPPORTED_CAPTCHA_TYPES,
  Config,
  publicConfig,
} from './config.js';
import {
  BrowserManager,
  navigateWithCloudflareHandling,
  humanLikeMouseMove,
  humanLikeScroll,
  humanLikeType,
  humanLikeClick,
  randomPageInteraction
} from './browser.js';
import { validateHttpUrl, RateLimiter } from './security.js';
import { solveRecaptchaV3 } from './solvers/recaptcha-v3.js';
import { solveRecaptchaV2 } from './solvers/recaptcha-v2.js';
import { solveHCaptcha } from './solvers/hcaptcha.js';
import { solveTurnstile } from './solvers/turnstile.js';

const SUPPORTED_PROTOCOL_VERSIONS = [
  '2026-07-28',
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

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

export function createExpressApp(cfg: Config, browserManager: BrowserManager) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const originAllowed = (origin?: string): boolean => {
    if (!origin) return true; // non-browser MCP clients
    if (cfg.allowedOrigins.length === 0) return false;
    if (cfg.allowedOrigins.includes('*')) return true;
    return cfg.allowedOrigins.includes(origin.toLowerCase());
  };

  app.use(cors({
    origin: (origin, callback) => callback(null, originAllowed(origin)),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'Mcp-Session-Id', 'MCP-Protocol-Version', 'Accept'],
    exposedHeaders: ['Mcp-Session-Id', 'Retry-After'],
  }));
  app.use(express.json({ limit: cfg.maxMcpBodyBytes }));

  const rateLimiter = new RateLimiter(cfg.rateLimitPerMinute);

  // Public endpoints
  app.get('/', (_req: Request, res: Response) => {
    res.json({
      name: APP_NAME,
      version: APP_VERSION,
      description: 'Self-hosted headless browser MCP server with integrated automatic CAPTCHA solving (12 types).',
      mcp_endpoint: '/mcp',
      transport: 'streamable-http',
      tool_count: getToolsList().length,
      challenge_policy: 'auto_solve',
      health: '/health',
      supported_captchas: [...SUPPORTED_CAPTCHA_TYPES],
    });
  });

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      version: APP_VERSION,
      uptimeSec: Math.round(process.uptime()),
      browser: {
        ready: browserManager.isReady(),
        activeSessions: browserManager.activeSessions,
      },
      ...publicConfig(cfg),
    });
  });

  // JSON-RPC request handler
  async function handleJsonRpc(req: Request, res: Response) {
    // Origin check (browser clients only; non-browser clients send no Origin).
    const origin = headerValue(req.headers.origin);
    if (origin && !originAllowed(origin)) {
      res.status(403).json({ error: 'forbidden_origin', message: 'Origin not allowed' });
      return;
    }

    // Authentication
    const authHeader = headerValue(req.headers.authorization);
    const apiKeyHeader = headerValue(req.headers['x-api-key']);
    const supplied = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : (apiKeyHeader || authHeader).trim();

    if (cfg.mcpApiKey && !safeEqual(supplied, cfg.mcpApiKey)) {
      res.set('WWW-Authenticate', 'Bearer realm="mcp"');
      res.status(401).json({ error: 'unauthorized', message: 'Provide Authorization: Bearer <MCP_API_KEY>' });
      return;
    }

    // Per-client rate limit
    const clientKey = req.ip || req.socket.remoteAddress || 'unknown';
    const rl = rateLimiter.allow(clientKey);
    if (!rl.allowed) {
      res.set('Retry-After', String(rl.retryAfterSec));
      res.status(429).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Rate limit exceeded', data: { retryAfterSec: rl.retryAfterSec } },
      });
      return;
    }

    const body = req.body;
    const isArray = Array.isArray(body);
    if ((!isArray && (body === null || typeof body !== 'object')) || (isArray && body.length === 0)) {
      res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      });
      return;
    }

    const requests = isArray ? body : [body];
    const responses = [];

    for (const reqObj of requests) {
      const { jsonrpc, id, method, params } = reqObj || {};
      const isNotification = reqObj && typeof reqObj === 'object' && !('id' in reqObj);

      if (jsonrpc !== '2.0' || typeof method !== 'string') {
        responses.push({ jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid Request' } });
        continue;
      }

      try {
        if (method === 'initialize') {
          const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : SUPPORTED_PROTOCOL_VERSIONS[0];
          if (!isNotification) {
            responses.push({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion,
                capabilities: { tools: { listChanged: false } },
                serverInfo: { name: APP_NAME, title: APP_NAME, version: APP_VERSION },
                instructions: 'Headless Chromium browser automation and CAPTCHA solving MCP server. Start with browser_navigate, then reuse its sessionId for follow-up tools.',
              },
            });
          }
        } else if (method === 'ping') {
          if (!isNotification) responses.push({ jsonrpc: '2.0', id, result: {} });
        } else if (method === 'tools/list') {
          if (!isNotification) {
            responses.push({
              jsonrpc: '2.0',
              id,
              result: { tools: getToolsList() },
            });
          }
        } else if (method === 'tools/call') {
          if (isNotification) continue;
          const toolName = params?.name;
          const toolArgs = params?.arguments ?? {};
          if (typeof toolName !== 'string' || !toolName) {
            responses.push({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: name is required' } });
            continue;
          }
          if (toolArgs === null || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
            responses.push({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: arguments must be an object' } });
            continue;
          }

          try {
            const result = await handleToolCall(toolName, toolArgs, cfg, browserManager);
            responses.push({ jsonrpc: '2.0', id, result });
          } catch (err: any) {
            responses.push({
              jsonrpc: '2.0',
              id,
              result: {
                isError: true,
                content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'TOOL_ERROR', message: err?.message ?? String(err) } }) }],
              },
            });
          }
        } else if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
          // Notifications never produce a response.
        } else if (!isNotification) {
          responses.push({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          });
        }
      } catch (err: any) {
        if (!isNotification) {
          responses.push({
            jsonrpc: '2.0',
            id: id ?? null,
            error: { code: -32603, message: err?.message ?? String(err) },
          });
        }
      }
    }

    if (responses.length === 0) {
      res.status(202).end();
      return;
    }
    res.json(isArray ? responses : responses[0]);
  }

  // MCP endpoint (Streamable HTTP)
  app.post('/mcp', (req: Request, res: Response) => {
    handleJsonRpc(req, res).catch((err) => {
      console.error('MCP handler error:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message: 'Internal server error' },
        });
      }
    });
  });

  // Method not allowed for non-POST on /mcp
  app.all('/mcp', (_req: Request, res: Response) => {
    res.status(405).set('Allow', 'POST').json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32601, message: 'Method not allowed. Use POST /mcp.' },
    });
  });

  // Consistent JSON errors for body-parser / unexpected failures.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === 'entity.too.large') {
      res.status(413).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Request body too large' },
      });
      return;
    }
    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
      return;
    }
    console.error('Unhandled request error:', err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message: 'Internal server error' },
      });
    }
  });

  return app;
}

function getToolsList() {
  return [
    // ===== NAVIGATION & PAGE CONTROL =====
    {
      name: 'browser_navigate',
      description: 'Navigate to a URL and return page content. Supports Cloudflare challenge handling and session persistence.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to navigate to' },
          sessionId: { type: 'string', description: 'Optional session ID for persistence (keeps cookies/context alive between requests)' },
          waitForCloudflare: { type: 'boolean', description: 'Wait for Cloudflare challenge to complete (default: true)' },
        },
        required: ['url'],
      },
    },
    {
      name: 'browser_screenshot',
      description: 'Take a screenshot of the current page. Supports Cloudflare challenge handling and session persistence.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to navigate to' },
          fullPage: { type: 'boolean', description: 'Capture full page' },
          sessionId: { type: 'string', description: 'Optional session ID for persistence' },
        },
        required: ['url'],
      },
    },
    {
      name: 'browser_get_html',
      description: 'Get the full HTML content of the current page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID (required if not navigating)' },
          url: { type: 'string', description: 'URL to navigate to first (optional)' },
        },
      },
    },
    {
      name: 'browser_get_text',
      description: 'Get the text content of the current page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID (required if not navigating)' },
          url: { type: 'string', description: 'URL to navigate to first (optional)' },
          selector: { type: 'string', description: 'CSS selector to get text from (optional)' },
        },
      },
    },
    {
      name: 'browser_back',
      description: 'Go back to the previous page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_forward',
      description: 'Go forward to the next page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_reload',
      description: 'Reload the current page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },

    // ===== INTERACTION =====
    {
      name: 'browser_click',
      description: 'Click an element with human-like mouse movement.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector of element to click' },
        },
        required: ['sessionId', 'selector'],
      },
    },
    {
      name: 'browser_type',
      description: 'Type text into an element with human-like typing speed.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector of element to type into' },
          text: { type: 'string', description: 'Text to type' },
          clear: { type: 'boolean', description: 'Clear existing text first (default: true)' },
        },
        required: ['sessionId', 'selector', 'text'],
      },
    },
    {
      name: 'browser_fill_form',
      description: 'Fill multiple form fields at once.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          fields: { 
            type: 'object', 
            description: 'Object mapping selectors to values',
            additionalProperties: { type: 'string' }
          },
        },
        required: ['sessionId', 'fields'],
      },
    },
    {
      name: 'browser_select',
      description: 'Select an option from a dropdown.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector of select element' },
          value: { type: 'string', description: 'Value to select' },
        },
        required: ['sessionId', 'selector', 'value'],
      },
    },
    {
      name: 'browser_hover',
      description: 'Hover over an element.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector to hover over' },
        },
        required: ['sessionId', 'selector'],
      },
    },
    {
      name: 'browser_scroll',
      description: 'Scroll the page with human-like movement.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction' },
          distance: { type: 'number', description: 'Scroll distance in pixels (default: 300)' },
        },
        required: ['sessionId'],
      },
    },

    // ===== WAITING & CONDITIONAL =====
    {
      name: 'browser_wait_for_selector',
      description: 'Wait for an element to appear.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector to wait for' },
          timeout: { type: 'number', description: 'Timeout in milliseconds (default: 30000)' },
        },
        required: ['sessionId', 'selector'],
      },
    },
    {
      name: 'browser_wait_for_navigation',
      description: 'Wait for navigation to complete.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          timeout: { type: 'number', description: 'Timeout in milliseconds (default: 30000)' },
        },
        required: ['sessionId'],
      },
    },

    // ===== EXTRACTION =====
    {
      name: 'browser_extract_text',
      description: 'Extract text from elements matching a selector.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector' },
          multiple: { type: 'boolean', description: 'Extract from all matching elements (default: false)' },
        },
        required: ['sessionId', 'selector'],
      },
    },
    {
      name: 'browser_extract_html',
      description: 'Extract HTML from elements matching a selector.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector' },
          multiple: { type: 'boolean', description: 'Extract from all matching elements (default: false)' },
        },
        required: ['sessionId', 'selector'],
      },
    },
    {
      name: 'browser_extract_attribute',
      description: 'Extract attribute value from an element.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector' },
          attribute: { type: 'string', description: 'Attribute name (e.g., href, src, class)' },
        },
        required: ['sessionId', 'selector', 'attribute'],
      },
    },

    // ===== COOKIES & STORAGE =====
    {
      name: 'browser_get_cookies',
      description: 'Get all cookies for the current session.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_set_cookie',
      description: 'Set a cookie.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          name: { type: 'string', description: 'Cookie name' },
          value: { type: 'string', description: 'Cookie value' },
          domain: { type: 'string', description: 'Cookie domain' },
          path: { type: 'string', description: 'Cookie path (default: /)' },
        },
        required: ['sessionId', 'name', 'value'],
      },
    },
    {
      name: 'browser_clear_cookies',
      description: 'Clear all cookies.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },

    // ===== JAVASCRIPT =====
    {
      name: 'browser_evaluate',
      description: 'Execute JavaScript in the page context.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          script: { type: 'string', description: 'JavaScript code to execute' },
        },
        required: ['sessionId', 'script'],
      },
    },

    // ===== ADVANCED =====
    {
      name: 'browser_interact',
      description: 'Perform random human-like interactions to appear more natural.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },

    // ===== WEB SCRAPING =====
    {
      name: 'browser_scrape_links',
      description: 'Extract all links from the page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector for links (default: a)' },
          absolute: { type: 'boolean', description: 'Convert to absolute URLs (default: true)' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_scrape_images',
      description: 'Extract all images from the page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector for images (default: img)' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_scrape_tables',
      description: 'Extract table data from the page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector for tables (default: table)' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_scrape_list',
      description: 'Extract list items from the page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          selector: { type: 'string', description: 'CSS selector for lists (default: li)' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_scrape_meta',
      description: 'Extract meta tags from the page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_scrape_structured',
      description: 'Extract structured data using custom selectors.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          fields: {
            type: 'object',
            description: 'Object mapping field names to CSS selectors',
            additionalProperties: { type: 'string' }
          },
        },
        required: ['sessionId', 'fields'],
      },
    },

    // ===== NETWORK & REQUEST TRACKING =====
    {
      name: 'browser_monitor_network',
      description: 'Start/stop network monitoring to track requests and responses.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          action: { type: 'string', enum: ['start', 'stop', 'get'], description: 'Action to perform' },
        },
        required: ['sessionId', 'action'],
      },
    },
    {
      name: 'browser_get_requests',
      description: 'Get all network requests made by the page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          filter: { type: 'string', description: 'Filter by URL pattern (optional)' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_get_responses',
      description: 'Get all network responses received by the page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          filter: { type: 'string', description: 'Filter by URL pattern (optional)' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_intercept_request',
      description: 'Intercept and modify network requests.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          urlPattern: { type: 'string', description: 'URL pattern to intercept' },
          action: { type: 'string', enum: ['block', 'modify', 'log'], description: 'Action to take' },
          modifications: { type: 'object', description: 'Modifications to apply (headers, body, etc.)' },
        },
        required: ['sessionId', 'urlPattern', 'action'],
      },
    },

    // ===== ADVANCED BROWSER CONTROL =====
    {
      name: 'browser_set_viewport',
      description: 'Change the viewport size.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          width: { type: 'number', description: 'Viewport width' },
          height: { type: 'number', description: 'Viewport height' },
        },
        required: ['sessionId', 'width', 'height'],
      },
    },
    {
      name: 'browser_set_user_agent',
      description: 'Change the user agent string.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          userAgent: { type: 'string', description: 'User agent string' },
        },
        required: ['sessionId', 'userAgent'],
      },
    },
    {
      name: 'browser_enable_geolocation',
      description: 'Enable and set geolocation.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          latitude: { type: 'number', description: 'Latitude' },
          longitude: { type: 'number', description: 'Longitude' },
        },
        required: ['sessionId', 'latitude', 'longitude'],
      },
    },
    {
      name: 'browser_set_timezone',
      description: 'Set the timezone.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          timezoneId: { type: 'string', description: 'Timezone ID (e.g., America/New_York)' },
        },
        required: ['sessionId', 'timezoneId'],
      },
    },
    {
      name: 'browser_get_page_info',
      description: 'Get information about the current page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_wait_for_timeout',
      description: 'Wait for a specific amount of time.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          milliseconds: { type: 'number', description: 'Time to wait in milliseconds' },
        },
        required: ['sessionId', 'milliseconds'],
      },
    },
    {
      name: 'browser_press_key',
      description: 'Press a keyboard key.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          key: { type: 'string', description: 'Key to press (e.g., Enter, Tab, Escape)' },
        },
        required: ['sessionId', 'key'],
      },
    },
    {
      name: 'browser_drag_and_drop',
      description: 'Drag an element and drop it on another.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          sourceSelector: { type: 'string', description: 'CSS selector of element to drag' },
          targetSelector: { type: 'string', description: 'CSS selector of target element' },
        },
        required: ['sessionId', 'sourceSelector', 'targetSelector'],
      },
    },

    // ===== SECURITY & CSP BYPASS =====
    {
      name: 'browser_analyze_csp',
      description: 'Analyze the Content Security Policy (CSP) of the current page.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_bypass_csp',
      description: 'Automatically bypass Content Security Policy (CSP) restrictions.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
          technique: { 
            type: 'string', 
            enum: ['auto', 'data-uri', 'blob-uri', 'unsafe-inline', 'nonce-reuse', 'json-endpoint', 'script-src-wildcard'],
            description: 'Bypass technique to use (default: auto)' 
          },
        },
        required: ['sessionId'],
      },
    },
    {
      name: 'browser_remove_csp',
      description: 'Remove or weaken CSP headers from responses.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID' },
        },
        required: ['sessionId'],
      },
    },

    // ===== CAPTCHA =====
    {
      name: 'captcha_solve',
      description: 'Solve a CAPTCHA (12 types supported: reCAPTCHA v2/v3, hCaptcha, Turnstile).',
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'CAPTCHA type' },
          websiteURL: { type: 'string', description: 'Website URL' },
          websiteKey: { type: 'string', description: 'Website key' },
          pageAction: { type: 'string', description: 'Action for reCAPTCHA v3' },
          isInvisible: { type: 'boolean', description: 'Invisible reCAPTCHA v2' },
        },
        required: ['type', 'websiteURL', 'websiteKey'],
      },
    },
  ];
}

async function handleToolCall(
  toolName: string,
  args: any,
  cfg: Config,
  browserManager: BrowserManager
): Promise<any> {
  if (toolName === 'browser_navigate') {
    const { url, sessionId } = args;
    const check = validateHttpUrl(url, cfg);
    if (!check.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'SSRF_BLOCKED', message: check.reason } }) }],
      };
    }

    const page = await browserManager.getPage(sessionId);
    try {
      const timeoutMs = cfg.browserTimeout * 1000;
      
      // Navigate with Cloudflare challenge handling
      await navigateWithCloudflareHandling(page, url, timeoutMs);
      
      const content = await page.evaluate(() => document.body.innerText);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, url, sessionId, content: content.slice(0, 5000) }) }],
      };
    } finally {
      // Don't close context if sessionId is provided (for session persistence)
      if (!sessionId) {
        await page.context().close();
      }
    }
  }

  if (toolName === 'browser_screenshot') {
    const { url, fullPage = false, sessionId } = args;
    const check = validateHttpUrl(url, cfg);
    if (!check.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'SSRF_BLOCKED', message: check.reason } }) }],
      };
    }

    const page = await browserManager.getPage(sessionId);
    try {
      const timeoutMs = cfg.browserTimeout * 1000;
      
      // Navigate with Cloudflare challenge handling
      await navigateWithCloudflareHandling(page, url, timeoutMs);
      
      const buffer = await page.screenshot({ fullPage, type: 'png' });
      const b64 = buffer.toString('base64');
      return {
        content: [
          { type: 'text', text: JSON.stringify({ ok: true, url, sessionId, sizeBytes: buffer.length }) },
          { type: 'image', data: b64, mimeType: 'image/png' },
        ],
      };
    } finally {
      // Don't close context if sessionId is provided (for session persistence)
      if (!sessionId) {
        await page.context().close();
      }
    }
  }

  // ===== NEW TOOLS IMPLEMENTATION =====
  
  if (toolName === 'browser_get_html') {
    const { sessionId, url } = args;
    
    let page: any;
    let shouldClose = false;
    
    if (url) {
      const check = validateHttpUrl(url, cfg);
      if (!check.ok) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'SSRF_BLOCKED', message: check.reason } }) }],
        };
      }
      page = await browserManager.getPage(sessionId);
      const timeoutMs = cfg.browserTimeout * 1000;
      await navigateWithCloudflareHandling(page, url, timeoutMs);
      shouldClose = !sessionId;
    } else if (sessionId) {
      page = await browserManager.getPage(sessionId);
      shouldClose = false;
    } else {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'MISSING_PARAMS', message: 'Either url or sessionId is required' } }) }],
      };
    }
    
    try {
      const html = await page.content();
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, html: html.slice(0, 50000), truncated: html.length > 50000 }) }],
      };
    } finally {
      if (shouldClose) {
        await page.context().close();
      }
    }
  }
  
  if (toolName === 'browser_get_text') {
    const { sessionId, url, selector } = args;
    
    let page: any;
    let shouldClose = false;
    
    if (url) {
      const check = validateHttpUrl(url, cfg);
      if (!check.ok) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'SSRF_BLOCKED', message: check.reason } }) }],
        };
      }
      page = await browserManager.getPage(sessionId);
      const timeoutMs = cfg.browserTimeout * 1000;
      await navigateWithCloudflareHandling(page, url, timeoutMs);
      shouldClose = !sessionId;
    } else if (sessionId) {
      page = await browserManager.getPage(sessionId);
      shouldClose = false;
    } else {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'MISSING_PARAMS', message: 'Either url or sessionId is required' } }) }],
      };
    }
    
    try {
      let text: string;
      if (selector) {
        const elements = await page.$$(selector);
        const texts = await Promise.all(elements.map((el: any) => el.evaluate((e: any) => e.textContent)));
        text = texts.join('\n');
      } else {
        text = await page.evaluate(() => document.body.innerText);
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, text: text.slice(0, 50000), truncated: text.length > 50000 }) }],
      };
    } finally {
      if (shouldClose) {
        await page.context().close();
      }
    }
  }
  
  if (toolName === 'browser_back') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.goBack();
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, url: page.url() }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_forward') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.goForward();
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, url: page.url() }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_reload') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.reload({ waitUntil: 'networkidle', timeout: cfg.browserTimeout * 1000 });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, url: page.url() }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_click') {
    const { sessionId, selector } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await humanLikeClick(page, selector);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, selector }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_type') {
    const { sessionId, selector, text, clear = true } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      if (clear) {
        await page.click(selector, { clickCount: 3 }); // Select all
        await page.keyboard.press('Backspace');
      }
      await humanLikeType(page, selector, text);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, selector, text }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_fill_form') {
    const { sessionId, fields } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const results = [];
      for (const [selector, value] of Object.entries(fields)) {
        await humanLikeType(page, selector, value as string);
        results.push({ selector, value });
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, filled: results }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_select') {
    const { sessionId, selector, value } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.selectOption(selector, value);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, selector, value }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_hover') {
    const { sessionId, selector } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.hover(selector);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, selector }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_scroll') {
    const { sessionId, direction = 'down', distance = 300 } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await humanLikeScroll(page, direction, distance);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, direction, distance }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_wait_for_selector') {
    const { sessionId, selector, timeout = 30000 } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.waitForSelector(selector, { timeout });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, selector }) }],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'TIMEOUT', message: `Selector not found: ${err.message}` } }) }],
      };
    }
  }
  
  if (toolName === 'browser_wait_for_navigation') {
    const { sessionId, timeout = 30000 } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.waitForNavigation({ waitUntil: 'networkidle', timeout });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, url: page.url() }) }],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'TIMEOUT', message: err.message } }) }],
      };
    }
  }
  
  if (toolName === 'browser_extract_text') {
    const { sessionId, selector, multiple = false } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      if (multiple) {
        const elements = await page.$$(selector);
        const texts = await Promise.all(elements.map((el: any) => el.evaluate((e: any) => e.textContent)));
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, count: texts.length, texts }) }],
        };
      } else {
        const element = await page.$(selector);
        if (!element) {
          return {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: `Element not found: ${selector}` } }) }],
          };
        }
        const text = await element.evaluate((e: any) => e.textContent);
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, text }) }],
        };
      }
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_extract_html') {
    const { sessionId, selector, multiple = false } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      if (multiple) {
        const elements = await page.$$(selector);
        const htmls = await Promise.all(elements.map((el: any) => el.evaluate((e: any) => e.outerHTML)));
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, count: htmls.length, htmls }) }],
        };
      } else {
        const element = await page.$(selector);
        if (!element) {
          return {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: `Element not found: ${selector}` } }) }],
          };
        }
        const html = await element.evaluate((e: any) => e.outerHTML);
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, html }) }],
        };
      }
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_extract_attribute') {
    const { sessionId, selector, attribute } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const element = await page.$(selector);
      if (!element) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: `Element not found: ${selector}` } }) }],
        };
      }
      const value = await element.evaluate((el: any, attr: string) => el.getAttribute(attr), attribute);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, attribute, value }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_get_cookies') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const cookies = await page.context().cookies();
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, cookies }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_set_cookie') {
    const { sessionId, name, value, domain, path = '/' } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.context().addCookies([{
        name,
        value,
        domain: domain || new URL(page.url()).hostname,
        path,
      }]);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, name, value }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_clear_cookies') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.context().clearCookies();
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_evaluate') {
    const { sessionId, script } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const result = await page.evaluate(script);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, result }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_interact') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await randomPageInteraction(page);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  // ===== WEB SCRAPING TOOLS =====
  
  if (toolName === 'browser_scrape_links') {
    const { sessionId, selector = 'a', absolute = true } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const links = await page.$$eval(selector, (elements, absolute) => {
        return elements.map(el => {
          const href = el.getAttribute('href');
          if (!href) return null;
          if (absolute) {
            try {
              return new URL(href, window.location.href).href;
            } catch {
              return href;
            }
          }
          return href;
        }).filter(Boolean);
      }, absolute);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, count: links.length, links }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_scrape_images') {
    const { sessionId, selector = 'img' } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const images = await page.$$eval(selector, (elements) => {
        return elements.map(el => ({
          src: el.getAttribute('src'),
          alt: el.getAttribute('alt'),
          width: el.width,
          height: el.height,
        }));
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, count: images.length, images }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_scrape_tables') {
    const { sessionId, selector = 'table' } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const tables = await page.$$eval(selector, (elements) => {
        return elements.map(table => {
          const headers = Array.from(table.querySelectorAll('th')).map(th => th.textContent?.trim() || '');
          const rows = Array.from(table.querySelectorAll('tr')).map(tr => {
            return Array.from(tr.querySelectorAll('td')).map(td => td.textContent?.trim() || '');
          });
          return { headers, rows };
        });
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, count: tables.length, tables }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_scrape_list') {
    const { sessionId, selector = 'li' } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const items = await page.$$eval(selector, (elements) => {
        return elements.map(el => el.textContent?.trim() || '');
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, count: items.length, items }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_scrape_meta') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const meta = await page.$$eval('meta', (elements) => {
        return elements.map(el => ({
          name: el.getAttribute('name'),
          content: el.getAttribute('content'),
          property: el.getAttribute('property'),
        }));
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, meta }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_scrape_structured') {
    const { sessionId, fields } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const result: any = {};
      for (const [fieldName, selector] of Object.entries(fields)) {
        const elements = await page.$$(selector as string);
        const texts = await Promise.all(elements.map((el: any) => el.evaluate((e: any) => e.textContent?.trim() || '')));
        result[fieldName] = texts;
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, data: result }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  // ===== NETWORK & REQUEST TRACKING =====
  
  if (toolName === 'browser_monitor_network') {
    const { sessionId, action } = args;
    const page = await browserManager.getPage(sessionId);
    
    // Note: Network monitoring requires storing data in a global store
    // For now, we'll return a placeholder response
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, action, message: 'Network monitoring requires additional implementation' }) }],
    };
  }
  
  if (toolName === 'browser_get_requests') {
    const { sessionId, filter } = args;
    // Placeholder - requires network monitoring implementation
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, requests: [], message: 'Requires network monitoring to be started first' }) }],
    };
  }
  
  if (toolName === 'browser_get_responses') {
    const { sessionId, filter } = args;
    // Placeholder - requires network monitoring implementation
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, responses: [], message: 'Requires network monitoring to be started first' }) }],
    };
  }
  
  if (toolName === 'browser_intercept_request') {
    const { sessionId, urlPattern, action, modifications } = args;
    // Placeholder - requires request interception implementation
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, message: 'Request interception requires additional implementation' }) }],
    };
  }
  
  // ===== ADVANCED BROWSER CONTROL =====
  
  if (toolName === 'browser_set_viewport') {
    const { sessionId, width, height } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.setViewportSize({ width, height });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, width, height }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_set_user_agent') {
    const { sessionId, userAgent } = args;
    // Note: User agent change requires context recreation
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, message: 'User agent change requires new context - not implemented in current version' }) }],
    };
  }
  
  if (toolName === 'browser_enable_geolocation') {
    const { sessionId, latitude, longitude } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.context().grantPermissions(['geolocation']);
      await page.context().setGeolocation({ latitude, longitude });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, latitude, longitude }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_set_timezone') {
    const { sessionId, timezoneId } = args;
    // Note: Timezone change requires context recreation
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, message: 'Timezone change requires new context - not implemented in current version' }) }],
    };
  }
  
  if (toolName === 'browser_get_page_info') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const info = await page.evaluate(() => ({
        url: window.location.href,
        title: document.title,
        readyState: document.readyState,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
        },
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, info }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_wait_for_timeout') {
    const { sessionId, milliseconds } = args;
    await new Promise(r => setTimeout(r, milliseconds));
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, waited: milliseconds }) }],
    };
  }
  
  if (toolName === 'browser_press_key') {
    const { sessionId, key } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      await page.keyboard.press(key);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, key }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_drag_and_drop') {
    const { sessionId, sourceSelector, targetSelector } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const source = await page.$(sourceSelector);
      const target = await page.$(targetSelector);
      if (!source || !target) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'Source or target element not found' } }) }],
        };
      }
      await source.dragTo(target);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, sourceSelector, targetSelector }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  // ===== SECURITY & CSP BYPASS =====
  
  if (toolName === 'browser_analyze_csp') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      // Get CSP headers from responses
      const cspInfo = await page.evaluate(() => {
        const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
        return {
          metaCSP: meta ? meta.getAttribute('content') : null,
          hasCSP: !!meta || document.responseHeaders?.['content-security-policy'] !== undefined,
        };
      });
      
      // Note: Full CSP analysis requires intercepting responses
      // This is a basic implementation
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, csp: cspInfo }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_bypass_csp') {
    const { sessionId, technique = 'auto' } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      const results: any = {
        attempted: [],
        successful: [],
        failed: [],
      };
      
      // Technique 1: Check for unsafe-inline
      const hasUnsafeInline = await page.evaluate(() => {
        const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
        const csp = meta?.getAttribute('content') || '';
        return csp.includes("'unsafe-inline'");
      });
      
      if (hasUnsafeInline) {
        results.attempted.push('unsafe-inline');
        results.successful.push('unsafe-inline');
      }
      
      // Technique 2: Try data: URI
      if (technique === 'auto' || technique === 'data-uri') {
        try {
          await page.evaluate(() => {
            const script = document.createElement('script');
            script.src = 'data:text/javascript,console.log("CSP bypass test")';
            document.head.appendChild(script);
          });
          results.attempted.push('data-uri');
          results.successful.push('data-uri');
        } catch (e) {
          results.attempted.push('data-uri');
          results.failed.push('data-uri');
        }
      }
      
      // Technique 3: Try blob: URI
      if (technique === 'auto' || technique === 'blob-uri') {
        try {
          await page.evaluate(() => {
            const blob = new Blob(['console.log("CSP bypass test")'], { type: 'application/javascript' });
            const url = URL.createObjectURL(blob);
            const script = document.createElement('script');
            script.src = url;
            document.head.appendChild(script);
          });
          results.attempted.push('blob-uri');
          results.successful.push('blob-uri');
        } catch (e) {
          results.attempted.push('blob-uri');
          results.failed.push('blob-uri');
        }
      }
      
      // Technique 4: Check for nonce reuse
      if (technique === 'auto' || technique === 'nonce-reuse') {
        const nonces = await page.evaluate(() => {
          const scripts = document.querySelectorAll('script[nonce]');
          return Array.from(scripts).map(s => s.getAttribute('nonce'));
        });
        if (nonces.length > 0) {
          results.attempted.push('nonce-reuse');
          results.successful.push('nonce-reuse');
          results.nonces = nonces;
        }
      }
      
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, results }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'browser_remove_csp') {
    const { sessionId } = args;
    const page = await browserManager.getPage(sessionId);
    try {
      // Remove CSP meta tags
      await page.evaluate(() => {
        const metas = document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]');
        metas.forEach(meta => meta.remove());
      });
      
      // Note: Removing CSP headers from responses requires request interception
      // This removes meta tags from the DOM
      
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, message: 'CSP meta tags removed from DOM' }) }],
      };
    } finally {
      // Don't close if sessionId provided
    }
  }
  
  if (toolName === 'captcha_solve') {
    const { type, websiteURL, websiteKey, pageAction = 'verify', isInvisible = false } = args;
    
    const check = validateHttpUrl(websiteURL, cfg);
    if (!check.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'SSRF_BLOCKED', message: check.reason } }) }],
      };
    }

    let solution: any;

    if (type.startsWith('RecaptchaV3')) {
      solution = await solveRecaptchaV3(cfg, websiteURL, websiteKey, pageAction, async (solveFn) => {
        const page = await browserManager.createPage();
        try {
          return await solveFn(page);
        } finally {
          await page.context().close();
        }
      });
    } else if (type.startsWith('RecaptchaV2') || type.startsWith('NoCaptcha')) {
      solution = await solveRecaptchaV2(cfg, websiteURL, websiteKey, isInvisible, async (solveFn) => {
        const page = await browserManager.createPage();
        try {
          return await solveFn(page);
        } finally {
          await page.context().close();
        }
      });
    } else if (type.startsWith('HCaptcha')) {
      solution = await solveHCaptcha(cfg, websiteURL, websiteKey, async (solveFn) => {
        const page = await browserManager.createPage();
        try {
          return await solveFn(page);
        } finally {
          await page.context().close();
        }
      });
    } else if (type.startsWith('Turnstile')) {
      solution = await solveTurnstile(cfg, websiteURL, websiteKey, async (solveFn) => {
        const page = await browserManager.createPage();
        try {
          return await solveFn(page);
        } finally {
          await page.context().close();
        }
      });
    } else {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'UNSUPPORTED_CAPTCHA', message: `Unsupported type: ${type}` } }) }],
      };
    }

    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, type, solution }) }],
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'UNKNOWN_TOOL', message: `Unknown tool: ${toolName}` } }) }],
  };
}
