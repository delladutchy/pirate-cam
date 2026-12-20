// Picks the browser for the harness scripts: BROWSER=edge (default, the installed Microsoft Edge),
// chrome (installed Chrome), chromium | firefox | webkit (Playwright's own builds: `npx playwright install <name>`).
import { chromium, firefox, webkit } from 'playwright-core';

export const BROWSER = process.env.BROWSER || 'edge';
export function launch() {
  const autoplay = { args: ['--autoplay-policy=no-user-gesture-required'] };
  if (BROWSER === 'edge') return chromium.launch({ channel: 'msedge', headless: true, ...autoplay });
  if (BROWSER === 'chrome') return chromium.launch({ channel: 'chrome', headless: true, ...autoplay });
  if (BROWSER === 'chromium') return chromium.launch({ headless: true, ...autoplay });
  if (BROWSER === 'firefox') return firefox.launch({ headless: true, firefoxUserPrefs: { 'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0 } });
  if (BROWSER === 'webkit') return webkit.launch({ headless: true });
  throw new Error(`unknown BROWSER ${BROWSER}`);
}

// PROFILE emulates a device on top of BROWSER — screen, user agent, touch, and for the iPhone media paths the
// browser API the page sees. It stays a simulation: the browser's own media engine decodes the video.
//   desktop (default) · android (Pixel 7 screen + UA) · iphone (iPhone 15 screen + UA)
//   nomse  — no MediaSource at all, as on iPhones before iOS 17.1: the page must use native HLS
//   mms    — only Apple's ManagedMediaSource, as on iPhones since iOS 17.1 (stood in for by the browser's
//            MediaSource, announcing "startstreaming" the way Safari does)
import { devices } from 'playwright-core';
export const PROFILE = process.env.PROFILE || 'desktop';
const INIT = {
  nomse: () => { delete window.MediaSource; delete window.ManagedMediaSource; delete window.WebKitMediaSource; },
  mms: () => {
    const MS = window.MediaSource;
    class ManagedMediaSource extends MS {
      constructor() { super(); this.streaming = false; this.addEventListener('sourceopen', () => { this.streaming = true; this.dispatchEvent(new Event('startstreaming')); }); }
    }
    window.ManagedMediaSource = ManagedMediaSource; window.ManagedSourceBuffer = window.SourceBuffer;
    delete window.MediaSource; delete window.WebKitMediaSource;
  },
};
export async function newPage(browser, extra = {}) {
  const dev = PROFILE === 'android' ? devices['Pixel 7'] : PROFILE === 'iphone' ? devices['iPhone 15'] : {};
  const opts = { ...dev, ...extra };
  if (BROWSER === 'firefox') delete opts.isMobile; // not supported by Playwright's Firefox
  const ctx = await browser.newContext(opts);
  if (INIT[PROFILE]) await ctx.addInitScript(INIT[PROFILE]);
  return { ctx, page: await ctx.newPage() };
}
