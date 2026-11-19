import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = path.join(root, 'src', 'app');
const require = createRequire(import.meta.url);
const electron = require('electron');
const rendererScripts = new Set([
  'adaptive.js',
  'dashboard.js',
  'gallery.js',
  'onboarding.js',
  'presentation.js',
  'renderer.js',
  'updates.js',
]);

function isRendererFile(file) {
  return file === 'index.html'
    || file === 'style.css'
    || file.startsWith('assets/')
    || rendererScripts.has(file);
}

const [major, minor, patch] = process.versions.node.split('.').map(Number);
const supportedNode = (major === 22 && (minor > 22 || (minor === 22 && patch >= 2)))
  || (major === 24 && minor >= 15)
  || major >= 26;
if (!supportedNode) {
  console.warn(`[dev] This checkout is documented for Node 24; the locked test dependencies require Node 22.22.2+, 24.15+, or 26+. Current: ${process.version}`);
}

let child;
let restartTimer;
let changedFile = '';
let restartRequested = false;
let stopping = false;

function startElectron() {
  console.log(`[dev] Starting Utopia from ${appRoot}`);
  child = spawn(electron, [appRoot, '--enable-logging=stderr'], {
    cwd: root,
    env: { ...process.env, UTOPIA_DEV: '1' },
    stdio: 'inherit',
    windowsHide: false,
  });
  child.once('error', error => {
    console.error('[dev] Could not start Electron:', error);
    process.exitCode = 1;
    stop();
  });
  child.once('exit', (code, signal) => {
    child = undefined;
    if (stopping) {
      process.exitCode ??= code ?? 0;
      return;
    }
    if (restartRequested) {
      restartRequested = false;
      startElectron();
      return;
    }
    console.log(`[dev] Electron exited${signal ? ` (${signal})` : ` with code ${code}`}.`);
    process.exitCode = code ?? 1;
    stop();
  });
}

function restartElectron(file) {
  if (!child || stopping) return;
  changedFile = file;
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    if (!child || stopping) return;
    console.log(`[dev] Restarting Electron after backend change: ${changedFile}`);
    restartRequested = true;
    child.kill();
  }, 180);
}

const watcher = watch(appRoot, { recursive: true }, (_event, filename) => {
  if (!filename) return;
  const file = filename.toString().replaceAll('\\', '/');
  if (file.startsWith('chrome-extension/')) return;
  if (isRendererFile(file)) return;
  restartElectron(file);
});
watcher.on('error', error => {
  console.error('[dev] App file watcher failed:', error);
  process.exitCode = 1;
  stop();
});

function stop() {
  if (stopping) return;
  stopping = true;
  clearTimeout(restartTimer);
  watcher.close();
  if (child) child.kill();
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
startElectron();
