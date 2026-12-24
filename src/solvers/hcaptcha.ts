// @ts-nocheck
/**
 * HunterBOSbrowser — hCaptcha solver using Playwright browser automation.
 *
 * Supports: HCaptchaTaskProxyless
 */
import { Page } from 'playwright';
import { Config } from '../config.js';

const EXTRACT_HCAPTCHA_TOKEN_JS = `
() => {
    const textarea = document.querySelector('[name="h-captcha-response"]')
        || document.querySelector('[name="g-recaptcha-response"]');
    if (textarea && textarea.value && textarea.value.length > 20) {
        return textarea.value;
    }
    if (window.hcaptcha && typeof window.hcaptcha.getResponse === 'function') {
        const resp = window.hcaptcha.getResponse();
        if (resp && resp.length > 20) return resp;
    }
    return null;
}
`;

export async function solveHCaptcha(
  cfg: Config,
  websiteURL: string,
  websiteKey: string,
  solveFn: (page: Page) => Promise<any>
): Promise<{ gRecaptchaResponse: string }> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < cfg.captchaRetries; attempt++) {
    try {
      const token = await solveFn(async (page: Page) => {
        const timeoutMs = cfg.browserTimeout * 1000;
        await page.goto(websiteURL, { waitUntil: 'networkidle', timeout: timeoutMs });

        await page.mouse.move(400, 300);
        await new Promise(r => setTimeout(r, 1000));

        // Click the hCaptcha checkbox
        const iframeElement = page.frameLocator(
          'iframe[title="Widget containing checkbox for hCaptcha security challenge"]'
        );
        const checkbox = iframeElement.locator('#checkbox');
        await checkbox.click({ timeout: 10_000 });

        // Wait for token — poll up to 30s
        let token: string | null = null;
        for (let i = 0; i < 6; i++) {
          await new Promise(r => setTimeout(r, 5000));
          token = await page.evaluate(EXTRACT_HCAPTCHA_TOKEN_JS);
          if (typeof token === 'string' && token.length > 20) {
            break;
          }
        }

        if (typeof token !== 'string' || token.length < 20) {
          throw new Error(`Invalid hCaptcha token: ${token}`);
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

  throw new Error(`hCaptcha failed after ${cfg.captchaRetries} attempts: ${lastError?.message}`);
}
