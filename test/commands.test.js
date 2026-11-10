'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { CommandSessions } = require('../src/commands');
const { runCommand } = require('../src/process');
const { parseChanges } = require('../src/protocol');
const command = code => `${JSON.stringify(process.execPath)} -e '${code}'`;
const runner = (cmd, opts) => runCommand(cmd, { ...opts, env: { NODE_TEST_CONTEXT: undefined } });

test('background sessions overlap, stream incremental output and wait without killing the job', async () => {
 const jobs = new CommandSessions(runner, new AbortController().signal);
 try {
  const a = await jobs.start(command('console.log("first"); setTimeout(()=>console.log("last"),500)'), { yieldMs: 0 });
  const b = await jobs.start(command('setTimeout(()=>console.log("other"),150)'), { yieldMs: 0 });
  assert.equal(a.state, 'running'); assert.equal(b.state, 'running'); assert.equal(jobs.active().length, 2);
  const early = await jobs.wait(a.sessionId, 100); assert.equal(early.state, 'running');
  const other = await jobs.wait(b.sessionId, 3000); assert.equal(other.state, 'completed'); assert.match(other.output, /other/);
  const end = await jobs.wait(a.sessionId, 3000); assert.equal(end.state, 'completed'); assert.match(early.output + end.output, /first[\s\S]*last/);
  assert.equal((await jobs.wait(a.sessionId, 0)).output, '');
  assert.equal(jobs.completed().length, 2); assert.equal(jobs.completed().length, 0);
 } finally { await jobs.dispose(); }
});
test('runtime timeout, explicit stop and task cancellation terminate processes', async () => {
 const controller = new AbortController(), jobs = new CommandSessions(runner, controller.signal);
 try {
  const a = await jobs.start(command('setInterval(()=>{},1000)'), { yieldMs: 0, timeoutMs: 100 });
  const result = await jobs.wait(a.sessionId, 3000); assert.equal(result.state, 'timed-out'); assert.equal(result.timedOut, true);
  const b = await jobs.start(command('setInterval(()=>{},1000)'), { yieldMs: 0 });
  assert.equal((await jobs.stop(b.sessionId)).state, 'stopped');
  const c = await jobs.start(command('setInterval(()=>{},1000)'), { yieldMs: 0 });
  const waiting = jobs.wait(c.sessionId, 60000); controller.abort(new Error('user stop'));
  await assert.rejects(waiting, /user stop/);
 } finally { await jobs.dispose(); }
 assert.equal(jobs.active().length, 0);
});
test('session limits, missing IDs, spawn errors and bounded output', async () => {
 const jobs = new CommandSessions(runner, new AbortController().signal, { maxRunning: 1 });
 try {
  const a = await jobs.start(command('setInterval(()=>{},1000)'), { yieldMs: 0 });
  await assert.rejects(jobs.start('echo no'), /не более 1/);
  await assert.rejects(jobs.wait('wrong'), /Неизвестная/); await jobs.stop(a.sessionId);
  const b = await jobs.start(command('console.log("x".repeat(100000))'), { yieldMs: 3000 });
  assert.ok(b.output.length <= 6000); assert.equal(b.truncated, true);
 } finally { await jobs.dispose(); }
 const broken = new CommandSessions(async () => { throw new Error('spawn failure'); }, new AbortController().signal);
 assert.equal((await broken.start('broken')).state, 'failed'); await broken.dispose();
});
test('protocol accepts session commands and rejects invalid options without silent fallback', () => {
 const parse = commands => parseChanges(JSON.stringify({ changes: [], commands, canSolve: true, done: false }));
 const commands = ['pwd', { action: 'run', command: 'echo ok', timeoutMs: 1000 }, { action: 'start', command: 'npm test', yieldMs: 0, timeoutMs: 600000 }, { action: 'poll', sessionId: 'abc' }, { action: 'wait', sessionId: 'abc', waitMs: 60000 }, { action: 'stop', sessionId: 'abc' }];
 assert.deepEqual(parse(commands).commands, commands);
 for (const c of [{ action: 'start', command: 'x', yieldMs: -1 }, { action: 'run', command: 'x', timeoutMs: 0 }, { action: 'wait', sessionId: 'x', waitMs: 60001 }, { action: 'poll' }, { action: 'start', command: 'x', background: true }, { action: 'stdin', sessionId: 'x' }, { action: 'constructor' }]) assert.throws(() => parse([c]));
});
