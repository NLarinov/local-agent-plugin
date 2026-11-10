'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { runTask } = require('../src/agent');
const { runCommand } = require('../src/process');
const command = code => `${JSON.stringify(process.execPath)} -e '${code}'`;
const result = commands => JSON.stringify({ changes: [], commands, done: !commands.length, canSolve: true });
function fixture(send, overrides = {}) {
 return { task: 'Check async commands', history: [], config: { maxIterations: 12, contextMaxChars: 100000, buildCommand: '', verifyCommand: '', commandTimeoutMs: 10000 }, signal: new AbortController().signal,
  send, context: async () => 'stable workspace', prepare: async changes => changes, apply: async () => {}, approveChanges: async () => true, approveCommand: async () => true,
  run: (cmd, opts) => runCommand(cmd, { ...opts, env: { NODE_TEST_CONTEXT: undefined } }), ...overrides };
}
const sessions = messages => JSON.parse(messages.at(-1).content.split('\n')[1]);
test('agent can run independent command while background job runs, then wait and verify completion', async () => {
 let turn = 0, id, checks = 0, independent = false;
 const opts = fixture(async messages => {
  turn++;
  if (turn === 1) return result([{ action: 'start', command: command('console.log("ready"); setTimeout(()=>console.log("finished"),1000)'), yieldMs: 0 }]);
  if (turn === 2) { id = sessions(messages)[0].sessionId; assert.equal(sessions(messages)[0].state, 'running'); return result(['echo independent']); }
  if (turn === 3) return result([{ action: 'wait', sessionId: id, waitMs: 5000 }]);
  assert.match(messages.map(x => x.content).join('\n'), /finished/); return result([]);
 }, { getChecks: async () => { checks++; return { checked: 1, checks: [], diagnostics: [] }; } });
 const realRun = opts.run;
 opts.run = (cmd, args) => { if (cmd === 'echo independent') independent = true; return realRun(cmd, args); };
 assert.equal((await runTask(opts)).status, 'unverified'); assert.equal(independent, true); assert.ok(checks >= 1);
});
test('completion during model request is observed before stale commands execute', async () => {
 let turn = 0, release, executed = [];
 const opts = fixture(async messages => {
  if (++turn === 1) return result([{ action: 'start', command: 'job', yieldMs: 0 }]);
  if (turn === 2) { release(); await new Promise(resolve => setImmediate(resolve)); return result(['stale-command']); }
  assert.match(messages.map(x => x.content).join('\n'), /background failed/);
  return JSON.stringify({ changes: [], commands: [], canSolve: false });
 }, { run: async cmd => {
  executed.push(cmd);
  await new Promise(resolve => { release = resolve; });
  return { ok: false, code: 7, output: 'error: background failed' };
 } });
 assert.equal((await runTask(opts)).status, 'cannot-solve'); assert.deepEqual(executed, ['job']);
});
test('task limit and denied approval leave no background processes running', async () => {
 let aborted = false, runs = 0;
 const opts = fixture(async () => result([{ action: 'start', command: 'job', yieldMs: 0 }]), { run: (cmd, { signal }) => {
  runs++; return new Promise((resolve, reject) => { signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true }); });
 } });
 opts.config.maxIterations = 1;
 assert.equal((await runTask(opts)).status, 'limit'); assert.equal(aborted, true); assert.equal(runs, 1);
 const denied = fixture(async () => result([{ action: 'start', command: 'job' }]), { approveCommand: async () => false, run: () => assert.fail('no execution') });
 assert.equal((await runTask(denied)).status, 'declined');
});
test('repeated waits are legitimate progress, invalid IDs return diagnostics', async () => {
 let turn = 0, release, id;
 const opts = fixture(async messages => {
  turn++;
  if (turn === 1) return result([{ action: 'start', command: 'job', yieldMs: 0 }]);
  if (turn < 7) { id ||= sessions(messages)[0].sessionId; return result([{ action: 'wait', sessionId: id, waitMs: 0 }]); }
  if (turn === 7) { release(); await new Promise(resolve => setImmediate(resolve)); }
  return result([]);
 }, { run: async () => { await new Promise(resolve => { release = resolve; }); return { ok: true, code: 0, output: 'done' }; } });
 assert.equal((await runTask(opts)).status, 'unverified');
 let calls = 0;
 const missing = fixture(async messages => {
  if (++calls === 1) return result([{ action: 'wait', sessionId: 'missing' }]);
  assert.match(messages.at(-1).content, /Неизвестная сессия/);
  return JSON.stringify({ changes: [], commands: [], canSolve: false });
 });
 assert.equal((await runTask(missing)).status, 'cannot-solve');
});
