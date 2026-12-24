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
