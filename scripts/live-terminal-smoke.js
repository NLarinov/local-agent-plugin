'use strict';
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const { runTask } = require('../src/agent');
const { chat } = require('../src/transport');
const { prepareChanges, assertUnchanged } = require('../src/workspace');
const { runCommand } = require('../src/process');
(async () => {
 const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-live-terminal-')));
 const marker = 'sample-' + crypto.randomBytes(8).toString('hex'); const commands = [];
 const build = `'${process.execPath}' -e 'const fs=require("node:fs"); if(fs.readFileSync("result.txt","utf8").trim()!==fs.readFileSync("seed.txt","utf8").trim()) process.exit(1)'`;
 const config = { serverUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:3b', temperature: 0.1, requestTimeoutMs: 180000, ragEnabled: false, contextMaxChars: 20000, maxIterations: 5, buildCommand: build, verifyCommand: '', errorStack: 'auto' };
 try {
  await fs.writeFile(path.join(root, 'seed.txt'), marker);
  const result = await runTask({ task: 'Выполни команду cat seed.txt > result.txt через commands. Она скопирует содержимое seed.txt в result.txt. Не используй changes. После успешного кода завершения 0 ответь done:true, commands:[], changes:[]. Не повторяй выполненную команду. Проверку выполнит хост.', config, signal: new AbortController().signal,
   send: async (m, s) => { const raw = await chat(config, m, s); console.log('MODEL_RESPONSE', raw); return raw; }, context: async () => 'Current files: ' + (await fs.readdir(root)).join(', ') + '. Contents are not provided; use shell commands if needed.',
   prepare: changes => { assert.ok(changes.every(c => c.file === 'result.txt')); return prepareChanges(root, changes); }, approveChanges: async () => true,
   apply: async changes => { await assertUnchanged(root, changes); for (const c of changes) await fs.writeFile(c.target, c.after); },
   approveCommand: async cmd => ['cat seed.txt', 'cat ./seed.txt', 'cat seed.txt > result.txt', 'cp seed.txt result.txt', 'cat result.txt', build].includes(cmd),
   run: (cmd, opts) => { commands.push(cmd); return runCommand(cmd, { cwd: root, signal: opts.signal }); },
   emit: (type, data) => console.log(type, typeof data === 'string' ? data : JSON.stringify(data))
  });
  assert.equal(result.status, 'success'); assert.ok(commands.some(c => /^(cat|cp) /.test(c)));
  assert.equal((await fs.readFile(path.join(root, 'result.txt'), 'utf8')).trim(), marker);
  console.log('LIVE_TERMINAL_RESULT', JSON.stringify({ passed: true, model: config.model, commands, result: result.status }));
 } finally { await fs.rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
