'use strict';
// A real local-model smoke test in a disposable project. Only add.js may change;
// arbitrary model commands are declined. Tests and build commands are fixed here.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const { runTask } = require('../src/agent');
const { chat, retrieve } = require('../src/transport');
const { collectContext, prepareChanges, assertUnchanged } = require('../src/workspace');
const { runCommand } = require('../src/process');
async function main() {
 const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-live-')));
 const events = [];
 const config = { serverUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:3b', temperature: 0.1, requestTimeoutMs: 180000,
 ragEnabled: process.env.PLUGLLM_LIVE_RAG === '1', ragUrl: 'http://127.0.0.1:8000', ragTopK: 2, maxIterations: 3, contextMaxChars: 16000,
 buildCommand: `'${process.execPath}' --test add.test.js`, verifyCommand: `'${process.execPath}' --check add.js`, errorStack: 'auto' };
 try {
  await fs.writeFile(path.join(root, 'add.js'), 'module.exports = (a, b) => a - b;\n');
  const testSource = "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst add = require('./add');\ntest('sum', () => { assert.equal(add(2,3),5); assert.equal(add(-2,1),-1); });\n";
  await fs.writeFile(path.join(root, 'add.test.js'), testSource);
  const before = await runCommand(config.buildCommand, { cwd: root }); assert.equal(before.ok, false);
  const result = await runTask({ task: 'Исправь ошибку в add.js: функция должна возвращать сумму a и b. Меняй только add.js. Не меняй тесты, не добавляй файлы, commands должен быть []. Проверки выполнит хост.', config, signal: new AbortController().signal,
   send: (m, s) => chat(config, m, s), retrieve: (q, s) => retrieve(config, q, s), context: () => collectContext(root),
   prepare: c => { assert.ok(c.every(x => x.file === 'add.js'), 'Live smoke permits only add.js'); return prepareChanges(root, c); }, approveChanges: async () => true,
   apply: async changes => { await assertUnchanged(root, changes); for (const x of changes) await fs.writeFile(x.target, x.after); },
   approveCommand: async command => command === config.buildCommand || command === config.verifyCommand,
   run: (command, opts) => runCommand(command, { cwd: root, signal: opts.signal }), emit: (type, data) => { events.push({ type, data }); console.log(type, typeof data === 'string' ? data : JSON.stringify(data)); }
  });
  assert.equal(result.status, 'success'); assert.equal(await fs.readFile(path.join(root, 'add.test.js'), 'utf8'), testSource);
  const after = await runCommand(config.buildCommand, { cwd: root }); assert.equal(after.ok, true);
  const report = { passed: true, model: config.model, ragEnabled: config.ragEnabled, initialBuildFailed: !before.ok, finalBuildPassed: after.ok, resultingFile: await fs.readFile(path.join(root, 'add.js'), 'utf8'), events };
  console.log('LIVE_SMOKE_RESULT', JSON.stringify(report));
 } finally { await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
