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
