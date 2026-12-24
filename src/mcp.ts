// @ts-nocheck
/**
 * HunterBOSbrowser — MCP server wiring.
 *
 * Exposes the Streamable HTTP endpoint (POST /mcp) implemented manually
 * with Express. Both modern (2026-07-28) and legacy MCP clients are supported.
 */
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import { Config, publicConfig } from './config.js';
import { BrowserManager, navigateWithCloudflareHandling } from './browser.js';
import { validateHttpUrl, RateLimiter } from './security.js';
import { solveRecaptchaV3 } from './solvers/recaptcha-v3.js';
import { solveRecaptchaV2 } from './solvers/recaptcha-v2.js';
import { solveHCaptcha } from './solvers/hcaptcha.js';
import { solveTurnstile } from './solvers/turnstile.js';

export function createExpressApp(cfg: Config, browserManager: BrowserManager) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: cfg.maxMcpBodyBytes }));

  const rateLimiter = new RateLimiter(cfg.rateLimitPerMinute);

  // Public endpoints
  app.get('/', (_req: Request, res: Response) => {
    res.json({
      name: 'HunterBOSbrowser',
      version: '1.0.0',
      description: 'Self-hosted headless browser MCP server with integrated automatic CAPTCHA solving (12 types).',
      mcp_endpoint: '/mcp',
      transport: 'streamable-http',
      tool_count: 15,
      challenge_policy: 'auto_solve',
      health: '/health',
      supported_captchas: [
        'RecaptchaV3TaskProxyless',
        'RecaptchaV3TaskProxylessM1',
        'RecaptchaV3TaskProxylessM1S7',
        'RecaptchaV3TaskProxylessM1S9',
        'RecaptchaV3EnterpriseTask',
        'RecaptchaV3EnterpriseTaskM1',
        'NoCaptchaTaskProxyless',
        'RecaptchaV2TaskProxyless',
        'RecaptchaV2EnterpriseTaskProxyless',
        'HCaptchaTaskProxyless',
        'TurnstileTaskProxyless',
        'TurnstileTaskProxylessM1',
      ],
    });
  });

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', ...publicConfig(cfg) });
  });

  // JSON-RPC request handler
  async function handleJsonRpc(req: Request, res: Response) {
    // Auth
    const auth = req.headers.authorization ?? req.headers['x-api-key'];
    const supplied = auth && auth.startsWith('Bearer ') ? auth.slice(7) : auth;
    if (cfg.mcpApiKey && supplied !== cfg.mcpApiKey) {
      res.status(401).json({ error: 'unauthorized', message: 'Provide Authorization: Bearer <MCP_API_KEY>' });
      return;
    }

    // Origin check
    const origin = req.headers.origin;
    if (origin && cfg.allowedOrigins.length > 0 && !cfg.allowedOrigins.includes('*') && !cfg.allowedOrigins.includes(origin)) {
      res.status(403).json({ error: 'forbidden_origin', message: 'Origin not allowed' });
      return;
    }

    const body = req.body;
    const isArray = Array.isArray(body);

    const requests = isArray ? body : [body];
    const responses = [];

    for (const reqObj of requests) {
      const { jsonrpc, id, method, params } = reqObj || {};

      if (jsonrpc !== '2.0' || typeof method !== 'string') {
        responses.push({ jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid Request' } });
        continue;
      }

      try {
        if (method === 'initialize') {
          const protocolVersion = params?.protocolVersion ?? '2025-11-25';
          responses.push({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'HunterBOSbrowser', version: '1.0.0' },
            },
          });
        } else if (method === 'tools/list') {
          const toolList = getToolsList();
          responses.push({
            jsonrpc: '2.0',
            id,
            result: { tools: toolList },
          });
        } else if (method === 'tools/call') {
          const toolName = params?.name;
          const toolArgs = params?.arguments ?? {};
          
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
        } else if (method === 'notifications/initialized') {
          // Notification - no response needed
        } else {
          responses.push({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          });
        }
      } catch (err: any) {
        responses.push({
          jsonrpc: '2.0',
          id: id ?? null,
          error: { code: -32603, message: err?.message ?? String(err) },
        });
      }
    }

    const result = isArray ? responses : responses[0];
    res.json(result);
  }

  // MCP endpoint (Streamable HTTP)
  app.post('/mcp', handleJsonRpc);

  // Method not allowed for non-POST on /mcp
  app.all('/mcp', (_req: Request, res: Response) => {
    res.status(405).set('Allow', 'POST').json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32601, message: 'Method not allowed. Use POST /mcp.' },
    });
  });

  return app;
}

function getToolsList() {
  return [
    {
      name: 'browser_navigate',
      description: 'Navigate to a URL and return page content. Supports Cloudflare challenge handling and session persistence.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to navigate to' },
          sessionId: { type: 'string', description: 'Optional session ID for persistence (keeps cookies/context alive between requests)' },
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
          sessionId: { type: 'string', description: 'Optional session ID for persistence (keeps cookies/context alive between requests)' },
        },
        required: ['url'],
      },
    },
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
