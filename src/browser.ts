// @ts-nocheck
/**
 * HunterBOSbrowser — Playwright browser manager with stealth and auto-solve support.
 *
 * Optimized for Render free tier (512MB RAM):
 *   - Single shared browser instance
 *   - Efficient context/page lifecycle management
 *   - Stealth JS to avoid detection
 */
import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { Config } from './config.js';

const STEALTH_JS = `
Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
Object.defineProperty(navigator, 'languages', {get: () => ['en-US', 'en']});
Object.defineProperty(navigator, 'plugins', {get: () => [1, 2, 3, 4, 5]});
window.chrome = {runtime: {}, loadTimes: () => {}, csi: () => {}};
`;

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class BrowserManager {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;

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

  async createContext(): Promise<BrowserContext> {
    const browser = await this.getBrowser();
    return browser.newContext({
      userAgent: USER_AGENT,
      viewport: { width: 1920, height: 1080 },
      locale: 'en-US',
    });
  }

  async createPage(): Promise<Page> {
    const context = await this.createContext();
    const page = await context.newPage();
    await page.addInitScript(STEALTH_JS);
    return page;
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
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
