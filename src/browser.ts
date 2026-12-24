// @ts-nocheck
/**
 * HunterBOSbrowser — Playwright browser manager with stealth and auto-solve support.
 *
 * Optimized for Render free tier (512MB RAM):
 *   - Single shared browser instance
 *   - Efficient context/page lifecycle management
 *   - Stealth JS to avoid detection
 *   - Cloudflare Managed Challenge detection and handling
 *   - Session persistence support
 */
import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { Config } from './config.js';

const STEALTH_JS = `
// Enhanced stealth to avoid Cloudflare and other bot detection
Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
Object.defineProperty(navigator, 'languages', {get: () => ['en-US', 'en']});
Object.defineProperty(navigator, 'plugins', {get: () => [1, 2, 3, 4, 5]});
Object.defineProperty(navigator, 'permissions', {
  get: () => ({
    query: () => Promise.resolve({state: 'granted'})
  })
});

// Chrome runtime
window.chrome = {
  runtime: {},
  loadTimes: () => ({}),
  csi: () => ({}),
  app: {
    isInstalled: false,
    InstallState: {
      DISABLED: 'disabled',
      INSTALLED: 'installed',
      NOT_INSTALLED: 'not_installed'
    },
    RunningState: {
      CANNOT_RUN: 'cannot_run',
      READY_TO_RUN: 'ready_to_run',
      RUNNING: 'running'
    }
  }
};

// Webdriver property
Object.defineProperty(navigator, 'webdriver', {get: () => false});

// Phantom
delete window._phantom;
delete window.__phantom;
delete window.callPhantom;

// Nightmare
delete window.__nightmare;

// Selenium
Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
delete window.__selenium_unwrapped;
delete window.__fxdriver_unwrapped;

// Automation
delete window.document.__selenium_button;
delete window.document.__selenium_evaluate;

// Headless
Object.defineProperty(navigator, 'hardwareConcurrency', {get: () => 4});
Object.defineProperty(navigator, 'deviceMemory', {get: () => 8});

// Canvas fingerprinting protection
const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
HTMLCanvasElement.prototype.toDataURL = function(type) {
  const context = this.getContext('2d');
  if (context) {
    const imageData = context.getImageData(0, 0, this.width, this.height);
    for (let i = 0; i < imageData.data.length; i += 4) {
      imageData.data[i] = imageData.data[i] ^ (Math.random() * 2 | 0);
    }
    context.putImageData(imageData, 0, 0);
  }
  return originalToDataURL.apply(this, arguments);
};

// WebGL
const getParameter = WebGLRenderingContext.prototype.getParameter;
WebGLRenderingContext.prototype.getParameter = function(parameter) {
  if (parameter === 37445) {
    return 'Intel Inc.';
  }
  if (parameter === 37446) {
    return 'Intel Iris OpenGL Engine';
  }
  return getParameter.apply(this, arguments);
};
`;

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Cloudflare challenge detection patterns
const CLOUDFLARE_PATTERNS = [
  'Just a moment...',
  'Checking your browser',
  'Performing security verification',
  'cf-challenge',
  'cloudflare',
  'turnstile',
  'challenge-platform',
];

function isCloudflareChallenge(html: string): boolean {
  const lowerHtml = html.toLowerCase();
  return CLOUDFLARE_PATTERNS.some(pattern => lowerHtml.includes(pattern.toLowerCase()));
}

export class BrowserManager {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private contexts: Map<string, BrowserContext> = new Map(); // Session persistence

  constructor(private cfg: Config) {}

  async getBrowser(): Promise<Browser> {
    if (this.browser) return this.browser;
    if (this.launching) return this.launching;

    this.launching = (async () => {
      const launchOptions: any = {
        headless: this.cfg.browserHeadless,
        args: [
          '--disable-blink-features=AutomationControlled',
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--disable-setuid-sandbox',
          '--disable-background-networking',
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
          '--disable-features=TranslateUI',
          '--disable-ipc-flooding-protection',
        ],
      };

      if (this.cfg.browserExecutablePath) {
        launchOptions.executablePath = this.cfg.browserExecutablePath;
      }

      this.browser = await chromium.launch(launchOptions);
      this.launching = null;
      return this.browser;
    })();

    return this.launching;
  }

  async createContext(sessionId?: string): Promise<BrowserContext> {
    const browser = await this.getBrowser();
    const context = await browser.newContext({
      userAgent: USER_AGENT,
      viewport: { width: 1920, height: 1080 },
      locale: 'en-US',
      timezoneId: 'America/New_York',
      geolocation: { latitude: 40.7128, longitude: -74.0060 },
      permissions: ['geolocation'],
    });

    // Store context for session persistence
    if (sessionId) {
      this.contexts.set(sessionId, context);
    }

    return context;
  }

  async getPage(sessionId?: string): Promise<Page> {
    let context: BrowserContext;
    
    if (sessionId && this.contexts.has(sessionId)) {
      // Reuse existing context for session persistence
      context = this.contexts.get(sessionId)!;
    } else {
      context = await this.createContext(sessionId);
    }

    const page = await context.newPage();
    await page.addInitScript(STEALTH_JS);
    return page;
  }

  async closeContext(sessionId: string): Promise<void> {
    const context = this.contexts.get(sessionId);
    if (context) {
      await context.close();
      this.contexts.delete(sessionId);
    }
  }

  async close(): Promise<void> {
    // Close all contexts
    for (const context of this.contexts.values()) {
      await context.close();
    }
    this.contexts.clear();

    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }
}

/**
 * Wait for Cloudflare challenge to complete
 */
export async function waitForCloudflareChallenge(
  page: Page,
  timeoutMs: number = 30000
): Promise<boolean> {
  const startTime = Date.now();
  
  while (Date.now() - startTime < timeoutMs) {
    const content = await page.content();
    
    if (!isCloudflareChallenge(content)) {
      return true; // Challenge completed
    }
    
    // Wait 2 seconds before checking again
    await new Promise(r => setTimeout(r, 2000));
  }
  
  return false; // Timeout
}

/**
 * Navigate and handle Cloudflare challenges automatically
 */
export async function navigateWithCloudflareHandling(
  page: Page,
  url: string,
  timeoutMs: number
): Promise<void> {
  await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs });
  
  const content = await page.content();
  
  if (isCloudflareChallenge(content)) {
    // Wait for Cloudflare challenge to complete
    await waitForCloudflareChallenge(page, timeoutMs);
  }
}

export async function solveWithBrowser(
  cfg: Config,
  browserManager: BrowserManager,
  solveFn: (page: Page) => Promise<any>
): Promise<any> {
  const page = await browserManager.createPage();
  
  try {
    return await solveFn(page);
  } finally {
    await page.context().close();
  }
}

export async function navigateAndSolve(
  cfg: Config,
  browserManager: BrowserManager,
  url: string,
  solveFn: (page: Page) => Promise<any>
): Promise<any> {
  const page = await browserManager.createPage();
  
  try {
    const timeoutMs = cfg.browserTimeout * 1000;
    await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs });
    
    // Simulate minimal human-like behaviour
    await page.mouse.move(400, 300);
    await new Promise(r => setTimeout(r, 1000));
    await page.mouse.move(600, 400);
    await new Promise(r => setTimeout(r, 500));
    
    return await solveFn(page);
  } finally {
    await page.context().close();
  }
}
