// @ts-nocheck
/**
 * HunterBOSbrowser — reCAPTCHA v3 solver using Playwright browser automation.
 *
 * Supports: RecaptchaV3TaskProxyless, RecaptchaV3TaskProxylessM1,
 *           RecaptchaV3TaskProxylessM1S7, RecaptchaV3TaskProxylessM1S9,
 *           RecaptchaV3EnterpriseTask, RecaptchaV3EnterpriseTaskM1
 */
import { Page } from 'playwright';
import { Config } from '../config.js';

const EXECUTE_JS = `
([key, action]) => new Promise((resolve, reject) => {
    const gr = window.grecaptcha?.enterprise || window.grecaptcha;
    if (gr && typeof gr.execute === 'function') {
        gr.ready(() => {
            gr.execute(key, {action}).then(resolve).catch(reject);
        });
        return;
    }
    // grecaptcha not loaded yet — inject the script ourselves
    const script = document.createElement('script');
    script.src = 'https://www.google.com/recaptcha/api.js?render=' + key;
    script.onerror = () => reject(new Error('Failed to load reCAPTCHA script'));
    script.onload = () => {
        const g = window.grecaptcha;
        if (!g) { reject(new Error('grecaptcha still undefined after script load')); return; }
        g.ready(() => {
            g.execute(key, {action}).then(resolve).catch(reject);
        });
    };
    document.head.appendChild(script);
})
`;

export async function solveRecaptchaV3(
  cfg: Config,
  websiteURL: string,
  websiteKey: string,
  pageAction: string = 'verify',
  solveFn: (page: Page) => Promise<any>
): Promise<{ gRecaptchaResponse: string }> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < cfg.captchaRetries; attempt++) {
    try {
      const token = await solveFn(async (page: Page) => {
        const timeoutMs = cfg.browserTimeout * 1000;
        await page.goto(websiteURL, { waitUntil: 'networkidle', timeout: timeoutMs });

        // Simulate minimal human-like behaviour to improve score
        await page.mouse.move(400, 300);
        await new Promise(r => setTimeout(r, 1000));
        await page.mouse.move(600, 400);
        await new Promise(r => setTimeout(r, 500));

        // Wait for reCAPTCHA to become available
        try {
          await page.waitForFunction(
            `(typeof grecaptcha !== 'undefined' && typeof grecaptcha.execute === 'function') || (typeof grecaptcha !== 'undefined' && typeof grecaptcha?.enterprise?.execute === 'function')`,
            { timeout: 10_000 }
          );
        } catch {
          // grecaptcha not detected on page, will attempt script injection
        }

        const token = await page.evaluate(EXECUTE_JS, [websiteKey, pageAction]);

        if (typeof token !== 'string' || token.length < 20) {
          throw new Error(`Invalid token received: ${token}`);
        }

        return token;
      });

      return { gRecaptchaResponse: token };
    } catch (err: any) {
      lastError = err;
      if (attempt < cfg.captchaRetries - 1) {
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }

  throw new Error(`Failed after ${cfg.captchaRetries} attempts: ${lastError?.message}`);
}
