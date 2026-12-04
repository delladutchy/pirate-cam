// True when this module is the script Node was started with (`node path/to/tool.mjs …`).
// import.meta.url is a file URL of the REAL path, percent-encoded ("Pirate%20View"); process.argv[1]
// is the path as typed (spaces, symlinks). Comparing `file://${argv[1]}` to it fails whenever the path
// has a space (Jeff's "~/Desktop/Pirate View/…"), and the CLI then silently printed nothing and
// exited 0 (release gate, 2026-12-04T00:04Z). Compare normalized URLs of real paths instead.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function isMain(metaUrl) {
  const p = process.argv[1];
  if (!p) return false;
  try { return pathToFileURL(realpathSync(p)).href === new URL(metaUrl).href; } catch { return false; }
}
