// @ts-nocheck
/**
 * HunterBOSbrowser — reCAPTCHA v2 solver using Playwright browser automation.
 *
 * Supports: NoCaptchaTaskProxyless, RecaptchaV2TaskProxyless,
 *           RecaptchaV2EnterpriseTaskProxyless
 *
 * Strategy:
 *   1. Visit the target page with a realistic browser context.
 *   2. Click the reCAPTCHA checkbox.
 *   3. If the challenge dialog appears, switch to audio challenge, transcribe, submit.
 *   4. Extract the gRecaptchaResponse token.
 */
import { Page } from 'playwright';
import { Config } from '../config.js';

const EXTRACT_TOKEN_JS = `
() => {
    const textarea = document.querySelector('#g-recaptcha-response')
        || document.querySelector('[name="g-recaptcha-response"]');
    if (textarea && textarea.value && textarea.value.length > 20) {
        return textarea.value;
    }
    const gr = window.grecaptcha?.enterprise || window.grecaptcha;
    if (gr && typeof gr.getResponse === 'function') {
        const resp = gr.getResponse();
        if (resp && resp.length > 20) return resp;
    }
    return null;
}
`;

export async function solveRecaptchaV2(
  cfg: Config,
  websiteURL: string,
  websiteKey: string,
  isInvisible: boolean,
  solveFn: (page: Page) => Promise<any>
): Promise<{ gRecaptchaResponse: string }> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < cfg.captchaRetries; attempt++) {
    try {
      const token = await solveFn(async (page: Page) => {
        const timeoutMs = cfg.browserTimeout * 1000;
        await page.goto(websiteURL, { waitUntil: 'networkidle', timeout: timeoutMs });
        await page.mouse.move(400, 300);
        await new Promise(r => setTimeout(r, 500));

        if (isInvisible) {
          const token = await page.evaluate(`
            ([key]) => new Promise((resolve, reject) => {
                const gr = window.grecaptcha?.enterprise || window.grecaptcha;
                if (!gr) { reject(new Error('grecaptcha not found')); return; }
                gr.ready(() => {
                    gr.execute(key).then(resolve).catch(reject);
                });
            })
          `, [websiteKey]);
          return token;
        } else {
          return await solveCheckbox(page);
        }
      });

      if (typeof token !== 'string' || token.length < 20) {
        throw new Error(`Invalid reCAPTCHA v2 token: ${token}`);
      }

      return { gRecaptchaResponse: token };
    } catch (err: any) {
      lastError = err;
      if (attempt < cfg.captchaRetries - 1) {
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }

  throw new Error(`reCAPTCHA v2 failed after ${cfg.captchaRetries} attempts: ${lastError?.message}`);
}

async function solveCheckbox(page: Page): Promise<string | null> {
  const checkboxFrame = page.frameLocator('iframe[title="reCAPTCHA"]').first();
  const checkbox = checkboxFrame.locator('#recaptcha-anchor');
  await checkbox.click({ timeout: 10_000 });
  await new Promise(r => setTimeout(r, 2000));

  let token = await page.evaluate(EXTRACT_TOKEN_JS);
  if (typeof token === 'string' && token.length > 20) {
    return token;
  }

  // Challenge dialog appeared — try audio challenge path
  try {
    token = await solveAudioChallenge(page);
  } catch {
    // Audio challenge failed
  }

  return token;
}

async function solveAudioChallenge(page: Page): Promise<string | null> {
  const bframe = page.frameLocator('iframe[title*="recaptcha challenge"]');

  const audioBtn = bframe.locator('#recaptcha-audio-button');
  await audioBtn.click({ timeout: 8_000 });

  await new Promise(r => setTimeout(r, 3000));

  const bframe2 = page.frameLocator('iframe[title*="recaptcha challenge"]');

  let audioSrc: string | null = null;
  for (const selector of ['.rc-audiochallenge-tdownload-link', 'a[href*=".mp3"]', 'audio source']) {
    try {
      const element = bframe2.locator(selector).first();
      audioSrc = await element.getAttribute('href', { timeout: 5_000 }) || await element.getAttribute('src', { timeout: 1_000 });
      if (audioSrc) break;
    } catch {
      continue;
    }
  }

  if (!audioSrc) {
    throw new Error('Could not find audio challenge download link');
  }

  // Download audio file
  const response = await fetch(audioSrc);
  if (!response.ok) {
    throw new Error(`Failed to download audio: ${response.status}`);
  }
  const audioBuffer = await response.arrayBuffer();

  // Transcribe via OpenAI-compatible API (would need to be configured)
  // For now, we'll skip audio transcription and return null
  // In production, you would implement audio transcription here
  throw new Error('Audio challenge requires transcription service - not implemented in this version');
}
