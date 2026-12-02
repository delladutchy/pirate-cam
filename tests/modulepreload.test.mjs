// index.html preloads every module of the app's static import graph, so the browser fetches them in
// parallel instead of discovering them one import level at a time. Adding or removing an import without
// updating the list fails here.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { moduleGraph } from './helpers/modgraph.mjs';

test('modulepreload list matches the static module graph of js/app.js', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const listed = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map(m => m[1]).sort();
  const graph = moduleGraph().filter(p => p !== '/js/app.js').sort();
  assert.deepEqual(listed, graph);
});
