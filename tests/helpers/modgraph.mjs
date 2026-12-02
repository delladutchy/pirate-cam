// The app's static ES-module graph (every module reachable from js/app.js by static import), as site paths.
import { readFileSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export function moduleGraph(entry = 'js/app.js') {
  const seen = new Set(), order = [];
  const walk = f => {
    if (seen.has(f)) return; seen.add(f);
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of src.matchAll(/^\s*(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm)) walk(resolve(dirname(f), m[1]));
    order.push('/' + relative(ROOT, f));
  };
  walk(resolve(ROOT, entry));
  return order;
}
