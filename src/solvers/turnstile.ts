// @ts-nocheck
/**
 * HunterBOSbrowser — Cloudflare Turnstile solver using Playwright browser automation.
 *
 * Supports: TurnstileTaskProxyless, TurnstileTaskProxylessM1
 */
import { Page } from 'playwright';
import { Config } from '../config.js';

const EXTRACT_TURNSTILE_TOKEN_JS = `
() => {
    const input = document.querySelector('[name="cf-turnstile-response"]')
        || document.querySelector('input[name*="turnstile"]');
    if (input && input.value && input.value.length > 20) {
        return input.value;
    }
    if (window.turnstile && typeof window.turnstile.getResponse === 'function') {
        const resp = window.turnstile.getResponse();
        if (resp && resp.length > 20) return resp;
    }
    return null;
}
`;

export async function solveTurnstile(
  cfg: Config,
  websiteURL: string,
  websiteKey: string,
  solveFn: (page: Page) => Promise<any>
): Promise<{ token: string }> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < cfg.captchaRetries; attempt++) {
    try {
      const token = await solveFn(async (page: Page) => {
        const timeoutMs = cfg.browserTimeout * 1000;
        await page.goto(websiteURL, { waitUntil: 'networkidle', timeout: timeoutMs });

        await page.mouse.move(400, 300);
        await new Promise(r => setTimeout(r, 1000));

        // Try clicking the Turnstile checkbox
        try {
          const iframeElement = page.frameLocator(
            'iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"]'
          );
          const checkbox = iframeElement.locator(
            'input[type="checkbox"], .ctp-checkbox-label, label'
          );
          await checkbox.click({ timeout: 8_000 });
        } catch {
          // No Turnstile checkbox found, waiting for auto-solve
        }

        // Wait for the token to appear
        let token: string | null = null;
        for (let i = 0; i < 15; i++) {
          await new Promise(r => setTimeout(r, 2000));
          token = await page.evaluate(EXTRACT_TURNSTILE_TOKEN_JS);
          if (token) {
            break;
          }
        }

        if (!token || token.length < 20) {
          throw new Error('Turnstile token not obtained within timeout');
        }

        return token;
      });

      return { token };
    } catch (err: any) {
      lastError = err;
      if (attempt < cfg.captchaRetries - 1) {
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }

  throw new Error(`Turnstile failed after ${cfg.captchaRetries} attempts: ${lastError?.message}`);
}
