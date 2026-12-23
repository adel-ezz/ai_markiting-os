// Cross-platform dev runner (Windows/Linux/macOS): tsc in watch mode + node --watch.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tscBin = require.resolve('typescript/bin/tsc');

const tsc = spawn(
  process.execPath,
  [tscBin, '-p', 'tsconfig.build.json', '--watch', '--preserveWatchOutput'],
  {
    stdio: 'inherit',
  },
);

let app;
const startApp = () => {
  if (app || !existsSync('dist/main.js')) return;
  app = spawn(process.execPath, ['--enable-source-maps', '--watch', 'dist/main.js'], {
    stdio: 'inherit',
  });
};
const timer = setInterval(() => {
  startApp();
  if (app) clearInterval(timer);
}, 1000);

const shutdown = () => {
  tsc.kill();
  app?.kill();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
