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

// Advanced stealth based on puppeteer-extra-plugin-stealth + ohmycaptcha + ScrapeBadger guide
const STEALTH_JS = `
(() => {
  // 1. Remove all automation indicators
  const removeAutomation = () => {
    // Webdriver
    Object.defineProperty(navigator, 'webdriver', {get: () => undefined, configurable: true});
    
    // Chrome
    if (!window.chrome) {
      window.chrome = {};
    }
    window.chrome.runtime = {
      connect: () => ({}),
      sendMessage: () => {},
      onMessage: {addListener: () => {}},
      onConnect: {addListener: () => {}}
    };
    window.chrome.loadTimes = () => ({
      commitLoad: Date.now(),
      connectionInfo: 'http/1.1',
      finishDocumentLoad: Date.now(),
      finishLoad: Date.now(),
      firstNonPaint: Date.now(),
      firstPaintAfterLoad: Date.now(),
      navigationType: 'Other',
      requestTime: Date.now(),
      startLoad: Date.now()
    });
    window.chrome.csi = () => ({
      onloadT: Date.now(),
      startE: Date.now(),
      pageT: Date.now(),
      et: Date.now()
    });
    
    // Permissions
    Object.defineProperty(navigator, 'permissions', {
      get: () => ({
        query: (desc) => Promise.resolve({
          state: desc.name === 'notifications' ? 'denied' : 'granted',
          onchange: null
        })
      }),
      configurable: true
    });
    
    // Plugins
    Object.defineProperty(navigator, 'plugins', {
      get: () => {
        const plugins = [
          {name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer'},
          {name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai'},
          {name: 'Native Client', filename: 'internal-nacl-plugin'}
        ];
        plugins.item = (i) => plugins[i];
        plugins.namedItem = (name) => plugins.find(p => p.name === name);
        plugins.refresh = () => {};
        return plugins;
      },
      configurable: true
    });
    
    // Languages
    Object.defineProperty(navigator, 'languages', {
      get: () => ['en-US', 'en'],
      configurable: true
    });
    
    // Hardware concurrency
    Object.defineProperty(navigator, 'hardwareConcurrency', {
      get: () => 8,
      configurable: true
    });
    
    // Device memory
    Object.defineProperty(navigator, 'deviceMemory', {
      get: () => 8,
      configurable: true
    });
  };
  
  // 2. Canvas fingerprinting protection
  const protectCanvas = () => {
    const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const originalToBlob = HTMLCanvasElement.prototype.toBlob;
    const originalGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    
    HTMLCanvasElement.prototype.toDataURL = function(type) {
      const context = this.getContext('2d');
      if (context) {
        const imageData = originalGetImageData.call(context, 0, 0, this.width, this.height);
        // Add subtle noise
        for (let i = 0; i < imageData.data.length; i += 4) {
          imageData.data[i] = Math.min(255, Math.max(0, imageData.data[i] + (Math.random() * 2 - 1)));
          imageData.data[i + 1] = Math.min(255, Math.max(0, imageData.data[i + 1] + (Math.random() * 2 - 1)));
          imageData.data[i + 2] = Math.min(255, Math.max(0, imageData.data[i + 2] + (Math.random() * 2 - 1)));
        }
        context.putImageData(imageData, 0, 0);
      }
      return originalToDataURL.apply(this, arguments);
    };
    
    HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
      const context = this.getContext('2d');
      if (context) {
        const imageData = originalGetImageData.call(context, 0, 0, this.width, this.height);
        for (let i = 0; i < imageData.data.length; i += 4) {
          imageData.data[i] = Math.min(255, Math.max(0, imageData.data[i] + (Math.random() * 2 - 1)));
          imageData.data[i + 1] = Math.min(255, Math.max(0, imageData.data[i + 1] + (Math.random() * 2 - 1)));
          imageData.data[i + 2] = Math.min(255, Math.max(0, imageData.data[i + 2] + (Math.random() * 2 - 1)));
        }
        context.putImageData(imageData, 0, 0);
      }
      return originalToBlob.apply(this, arguments);
    };
  };
  
  // 3. WebGL protection
  const protectWebGL = () => {
    const getParameter = WebGLRenderingContext.prototype.getParameter;
    const getParameterExtension = WebGLRenderingContext.prototype.getExtension;
    
    WebGLRenderingContext.prototype.getParameter = function(parameter) {
      // UNMASKED_VENDOR_WEBGL
      if (parameter === 37445) return 'Intel Inc.';
      // UNMASKED_RENDERER_WEBGL
      if (parameter === 37446) return 'Intel Iris OpenGL Engine';
      // VENDOR
      if (parameter === 37444) return 'Intel Inc.';
      // RENDERER
      if (parameter === 37443) return 'Intel Iris OpenGL Engine';
      
      return getParameter.apply(this, arguments);
    };
    
    WebGLRenderingContext.prototype.getExtension = function(name) {
      // Block suspicious extensions
      if (name === 'WEBGL_debug_renderer_info') {
        return null;
      }
      return getParameterExtension.apply(this, arguments);
    };
  };
  
  // 4. Audio fingerprinting protection
  const protectAudio = () => {
    const originalCreateOscillator = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function() {
      const oscillator = originalCreateOscillator.call(this);
      const originalConnect = oscillator.connect.bind(osillator);
      oscillator.connect = function(destination) {
        // Add subtle noise
        return originalConnect(destination);
      };
      return oscillator;
    };
  };
  
  // 5. Remove automation artifacts
  const removeArtifacts = () => {
    delete window._phantom;
    delete window.__phantom;
    delete window.callPhantom;
    delete window.__nightmare;
    delete window.__selenium_unwrapped;
    delete window.__fxdriver_unwrapped;
    delete window.document.__selenium_button;
    delete window.document.__selenium_evaluate;
    delete window.__webdriver_evaluate;
    delete window.__driver_evaluate;
    delete window.__webdriver_unwrapped;
    delete window.__driver_unwrapped;
    delete window._Selenium_IDE_Recorder;
    delete window.__webgl_active;
  };
  
  // 6. Fake browser metrics
  const fakeMetrics = () => {
    // Battery API
    if (navigator.getBattery) {
      const originalGetBattery = navigator.getBattery;
      navigator.getBattery = function() {
        return originalGetBattery.call(this).then(battery => {
          Object.defineProperty(battery, 'charging', {get: () => Math.random() > 0.5});
          Object.defineProperty(battery, 'level', {get: () => 0.5 + Math.random() * 0.5});
          return battery;
        });
      };
    }
    
    // Network information
    if (navigator.connection) {
      Object.defineProperty(navigator.connection, 'rtt', {get: () => 50 + Math.random() * 100});
      Object.defineProperty(navigator.connection, 'downlink', {get: () => 10});
      Object.defineProperty(navigator.connection, 'effectiveType', {get: () => '4g'});
    }
  };
  
  // 7. Realistic window properties
  const fakeWindowProperties = () => {
    // Outer dimensions
    Object.defineProperty(window, 'outerWidth', {get: () => window.innerWidth});
    Object.defineProperty(window, 'outerHeight', {get: () => window.innerHeight});
    
    // Screen
    if (window.screen) {
      Object.defineProperty(window.screen, 'colorDepth', {get: () => 24});
      Object.defineProperty(window.screen, 'pixelDepth', {get: () => 24});
    }
  };
  
  // Execute all stealth techniques
  const init = () => {
    removeAutomation();
    protectCanvas();
    protectWebGL();
    protectAudio();
    removeArtifacts();
    fakeMetrics();
    fakeWindowProperties();
  };
  
  // Run immediately
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  
  // Also run on script injection
  init();
})();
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

interface BrowserSession {
  context: BrowserContext;
  page: Page;
  lastUsed: number;
}

export class BrowserManager {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private sessions: Map<string, BrowserSession> = new Map();
  private sweeper: NodeJS.Timeout | null = null;

  constructor(private cfg: Config) {
    const sweepEveryMs = Math.min(60_000, Math.max(15_000, Math.floor(cfg.sessionTtlSec * 500)));
    this.sweeper = setInterval(() => {
      this.cleanupExpired().catch(() => {});
    }, sweepEveryMs);
    this.sweeper.unref?.();
  }

  isReady(): boolean {
    return !!this.browser && this.browser.isConnected();
  }

  get activeSessions(): number {
    return this.sessions.size;
  }

  async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) return this.browser;
    if (this.launching) return this.launching;

    this.browser = null;
    this.launching = (async () => {
      try {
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

        const browser = await chromium.launch(launchOptions);
        browser.on('disconnected', () => {
          if (this.browser === browser) this.browser = null;
          this.sessions.clear();
        });
        this.browser = browser;
        return browser;
      } finally {
        this.launching = null;
      }
    })();

    return this.launching;
  }

  private async newPage(sessionId?: string): Promise<Page> {
    const browser = await this.getBrowser();
    const context = await browser.newContext({
      userAgent: USER_AGENT,
      viewport: { width: 1920, height: 1080 },
      locale: 'en-US',
      timezoneId: 'America/New_York',
      geolocation: { latitude: 40.7128, longitude: -74.0060 },
      permissions: ['geolocation'],
    });
    const page = await context.newPage();
    await page.addInitScript(STEALTH_JS);

    if (sessionId) {
      this.sessions.set(sessionId, { context, page, lastUsed: Date.now() });
    }

    return page;
  }

  async createContext(sessionId?: string): Promise<BrowserContext> {
    const page = await this.newPage(sessionId);
    return page.context();
  }

  private async evictOldestSession(): Promise<void> {
    let oldestKey: string | null = null;
    let oldestAt = Infinity;
    for (const [key, session] of this.sessions) {
      if (session.lastUsed < oldestAt) {
        oldestAt = session.lastUsed;
        oldestKey = key;
      }
    }
    if (oldestKey) await this.closeContext(oldestKey);
  }

  private async cleanupExpired(): Promise<void> {
    const cutoff = Date.now() - this.cfg.sessionTtlSec * 1000;
    const expired: string[] = [];
    for (const [key, session] of this.sessions) {
      if (session.lastUsed < cutoff) expired.push(key);
    }
    for (const key of expired) {
      await this.closeContext(key);
    }
  }

  async getPage(sessionId?: string): Promise<Page> {
    if (!sessionId) {
      // Stateless call: caller owns the temporary context and closes it.
      return this.newPage();
    }

    const existing = this.sessions.get(sessionId);
    if (existing) {
      if (!existing.page.isClosed() && existing.context.pages().length > 0) {
        existing.lastUsed = Date.now();
        // Refresh insertion order so eviction is LRU.
        this.sessions.delete(sessionId);
        this.sessions.set(sessionId, existing);
        return existing.page;
      }
      await this.closeContext(sessionId);
    }

    await this.cleanupExpired();
    while (this.sessions.size >= this.cfg.maxSessions) {
      await this.evictOldestSession();
    }

    return this.newPage(sessionId);
  }

  /** One-off page in a fresh context; caller is responsible for closing its context. */
  async createPage(): Promise<Page> {
    return this.getPage();
  }

  async closeContext(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    try {
      await session.context.close();
    } catch {
      // Context may already be closed after a browser crash.
    }
  }

  async close(): Promise<void> {
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    for (const session of sessions) {
      try {
        await session.context.close();
      } catch {
        // Ignore already-closed contexts.
      }
    }

    if (this.browser) {
      const browser = this.browser;
      this.browser = null;
      try {
        await browser.close();
      } catch {
        // Ignore close errors during shutdown.
      }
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

/**
 * Simulate realistic human mouse movement
 */
export async function humanLikeMouseMove(
  page: Page,
  targetX: number,
  targetY: number,
  steps: number = 20
): Promise<void> {
  // Get current position (random start)
  const startX = Math.random() * 100;
  const startY = Math.random() * 100;
  
  // Move in small increments with slight randomness
  for (let i = 0; i <= steps; i++) {
    const progress = i / steps;
    // Add easing for more natural movement
    const eased = 1 - Math.pow(1 - progress, 3);
    
    const currentX = startX + (targetX - startX) * eased;
    const currentY = startY + (targetY - startY) * eased;
    
    // Add slight randomness to prevent perfect lines
    const randomX = currentX + (Math.random() - 0.5) * 5;
    const randomY = currentY + (Math.random() - 0.5) * 5;
    
    await page.mouse.move(randomX, randomY);
    
    // Random delay between movements (5-15ms)
    await new Promise(r => setTimeout(r, 5 + Math.random() * 10));
  }
}

/**
 * Simulate realistic human scrolling
 */
export async function humanLikeScroll(
  page: Page,
  direction: 'down' | 'up' = 'down',
  distance: number = 300
): Promise<void> {
  const steps = 10 + Math.floor(Math.random() * 10);
  const scrollPerStep = distance / steps;
  
  for (let i = 0; i < steps; i++) {
    const scrollAmount = direction === 'down' ? scrollPerStep : -scrollPerStep;
    await page.mouse.wheel(0, scrollAmount);
    
    // Random delay (50-150ms)
    await new Promise(r => setTimeout(r, 50 + Math.random() * 100));
  }
}

/**
 * Simulate realistic human typing with variable speed and occasional pauses
 */
export async function humanLikeType(
  page: Page,
  selector: string,
  text: string
): Promise<void> {
  await page.click(selector);
  await new Promise(r => setTimeout(r, 100 + Math.random() * 200));
  
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    await page.keyboard.type(char);
    
    // Variable typing speed (50-200ms per character)
    let delay = 50 + Math.random() * 150;
    
    // Occasional longer pauses (simulate thinking)
    if (Math.random() < 0.1) {
      delay += 200 + Math.random() * 500;
    }
    
    // Longer pause after spaces and punctuation
    if (char === ' ' || char === '.' || char === ',' || char === '!') {
      delay += 50 + Math.random() * 100;
    }
    
    await new Promise(r => setTimeout(r, delay));
  }
}

/**
 * Simulate realistic human click with mouse movement
 */
export async function humanLikeClick(
  page: Page,
  selector: string
): Promise<void> {
  const element = await page.$(selector);
  if (!element) {
    throw new Error(`Element not found: ${selector}`);
  }
  
  const box = await element.boundingBox();
  if (!box) {
    throw new Error(`Element has no bounding box: ${selector}`);
  }
  
  // Calculate random position within element
  const x = box.x + Math.random() * box.width;
  const y = box.y + Math.random() * box.height;
  
  // Move mouse to element with human-like movement
  await humanLikeMouseMove(page, x, y, 15 + Math.floor(Math.random() * 10));
  
  // Small delay before click
  await new Promise(r => setTimeout(r, 50 + Math.random() * 150));
  
  // Click
  await page.mouse.click(x, y);
  
  // Small delay after click
  await new Promise(r => setTimeout(r, 100 + Math.random() * 200));
}

/**
 * Random page interaction to appear more human-like
 */
export async function randomPageInteraction(page: Page): Promise<void> {
  const actions = [
    async () => {
      // Random scroll
      await humanLikeScroll(page, Math.random() > 0.5 ? 'down' : 'up', 100 + Math.random() * 200);
    },
    async () => {
      // Random mouse movement
      await humanLikeMouseMove(
        page,
        Math.random() * page.viewportSize()?.width || 1920,
        Math.random() * page.viewportSize()?.height || 1080,
        10 + Math.floor(Math.random() * 10)
      );
    },
    async () => {
      // Random pause (simulating reading)
      await new Promise(r => setTimeout(r, 1000 + Math.random() * 3000));
    },
  ];
  
  // Randomly select 1-2 actions
  const numActions = 1 + Math.floor(Math.random() * 2);
  for (let i = 0; i < numActions; i++) {
    const action = actions[Math.floor(Math.random() * actions.length)];
    await action();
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
