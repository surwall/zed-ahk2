// Bundles the debug adapter into a single self-contained `debugger/dist/server.js`.
//
// The adapter is vendored from AHK++ (MIT) and adapted to run standalone.
// The bundle is committed to the repo so end users never need node_modules;
// `npm install` here only happens at development time.
//
// Usage: npm run build (in debugger/) or node scripts/build-debugger.mjs

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const debuggerDir = join(root, 'debugger');

if (!existsSync(join(debuggerDir, 'node_modules'))) {
  console.log('[debugger] installing build dependencies...');
  execSync('npm install --no-audit --no-fund', {
    cwd: debuggerDir,
    stdio: 'inherit',
  });
}

console.log('[debugger] bundling src/DebugAdapter.ts -> dist/server.js');
execSync(
  'npx esbuild src/DebugAdapter.ts --bundle --platform=node --format=cjs ' +
    '--outfile=dist/server.js --log-level=warning',
  { cwd: debuggerDir, stdio: 'inherit' },
);
console.log('[debugger] done');
