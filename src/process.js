'use strict';
const { spawn } = require('node:child_process');

function extractErrors(output, stack = 'auto') {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter(s => s.trim() && !/A complete log|npm.*debug.*log|For more information/i.test(s));
  let blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if ((stack === 'auto' || stack === 'typescript') && /error TS\d+/.test(line)) blocks.push(line);
    else if ((stack === 'auto' || stack === 'maven') && /^\[ERROR\]/.test(line)) blocks.push(line);
    else if ((stack === 'auto' || stack === 'cargo') && /^error(?:\[E\d+\])?:/.test(line)) blocks.push(lines.slice(i, i + 5).join('\n'));
    else if ((stack === 'auto' || stack === 'python') && /^\s*File ".+", line \d+/.test(line)) {
      const frame = [line];
      if (lines[i + 1] && !/^\s*File "/.test(lines[i + 1])) frame.push(lines[++i]);
      if (lines[i + 1] && /(?:\w*Error|\w*Exception):|^\s*[~^]+\s*$/.test(lines[i + 1])) frame.push(lines[++i]);
      blocks.push(frame.join('\n'));
    }
    else if ((stack === 'auto' || stack === 'generic') && /(?:TypeError|ReferenceError|SyntaxError|AssertionError):/.test(line)) blocks.push(lines.slice(i, i + 12).join('\n'));
    else if ((stack === 'auto' || stack === 'python') && /(?:\w*Error|\w*Exception):/.test(line)) blocks.push(line);
  }
  if (!blocks.length) blocks = lines.filter(s => /error|failed|missing|not found|syntax|cannot/i.test(s));
  if (!blocks.length) blocks = lines.slice(-3);
  return [...new Set(blocks)].slice(-3).map(s => s.slice(0, 2000)).join('\n') || '(процесс завершился без вывода)';
}
function killTree(child, signal = 'SIGTERM') {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => child.kill()); killer.unref();
  } else {
    try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') child.kill(signal); }
  }
}
function runCommand(command, { cwd, signal, timeoutMs = 120000, verifyGraceMs = 0, onOutput = () => {}, executable, args = [], env } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(executable || command, executable ? args : [], { cwd, shell: !executable, env: env ? { ...process.env, ...env } : process.env, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    let output = '', stopReason, exited = false, settled = false;
    let hardTimer, finishTimer, graceTimer;
    const append = chunk => { const text = chunk.toString(); output = (output + text).slice(-64000); onOutput(text); };
    child.stdout.on('data', append); child.stderr.on('data', append);
    const cleanup = () => { clearTimeout(timer); clearTimeout(hardTimer); clearTimeout(finishTimer); clearTimeout(graceTimer); signal?.removeEventListener('abort', abort); };
    const finish = (code, exitSignal) => {
      if (settled) return;
      settled = true; cleanup(); killTree(child, 'SIGKILL');
      if (signal?.aborted || stopReason === 'abort') { reject(signal?.reason || new Error('Остановлено.')); return; }
      resolve({ ok: stopReason === 'alive' || !stopReason && code === 0, code, signal: exitSignal, output, timedOut: stopReason === 'timeout', alive: stopReason === 'alive' });
    };
    const stop = reason => {
      if (stopReason) return;
      stopReason = reason; killTree(child);
      hardTimer = setTimeout(() => killTree(child, 'SIGKILL'), 200);
      finishTimer = setTimeout(() => finish(null, 'SIGKILL'), 700);
    };
    const abort = () => stop('abort');
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    if (verifyGraceMs) graceTimer = setTimeout(() => { if (!exited) stop('alive'); }, verifyGraceMs);
    child.on('exit', () => { exited = true; clearTimeout(graceTimer); killTree(child); });
    child.on('error', error => { if (!settled) { settled = true; cleanup(); reject(error); } });
    child.on('close', finish);
    if (signal?.aborted) abort();
  });
}
module.exports = { extractErrors, killTree, runCommand };
