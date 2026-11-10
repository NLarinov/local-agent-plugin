'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { runTask } = require('../src/agent');
const { planChecks } = require('../src/validation');
const { collectContext, prepareChanges, assertUnchanged } = require('../src/workspace');
const { runCommand } = require('../src/process');
async function workspace(t) { const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-loop-'))); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }
function options(root, config, send) {
 return { task: 'Fix the project without modifying tests', config, signal: new AbortController().signal, send,
  context: (_, priorityFiles) => collectContext(root, { priorityFiles }), prepare: changes => prepareChanges(root, changes), approveChanges: async () => true,
  apply: async changes => { await assertUnchanged(root, changes); for (const c of changes) { await fs.mkdir(path.dirname(c.target), { recursive: true }); await fs.writeFile(c.target, c.after); } },
  getChecks: (files, signal) => planChecks(root, files, config, signal), approveCommand: async () => true,
  run: (command, opts) => runCommand(command, { ...opts, env: { ...opts.env, NODE_TEST_CONTEXT: undefined }, cwd: root, verifyGraceMs: opts.verify ? 100 : 0 })
 };
}
const config = { maxIterations: 8, contextMaxChars: 20000, buildCommand: '', verifyCommand: '', errorStack: 'auto' };
test('real tests run immediately for a done:false edit, fail, drive repair and then pass', async t => {
 const root = await workspace(t); let turn = 0;
 await fs.writeFile(path.join(root, 'add.js'), 'module.exports=(a,b)=>a+b;');
 const tests = "const test=require('node:test');const assert=require('node:assert/strict');const add=require('./add');test('addition',()=>assert.equal(add(2,3),5));";
 await fs.writeFile(path.join(root, 'add.test.js'), tests);
 await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test add.test.js' } }));
 const opts = options(root, config, async messages => {
  turn++;
  if (turn === 2) assert.match(messages.at(-1).content, /ERR_ASSERTION|Expected values/);
  if (turn === 3) assert.match(messages.at(-1).content, /VERIFICATION PASSED/);
  return JSON.stringify({ changes: turn < 3 ? [{ file: 'add.js', content: [turn === 1 ? 'module.exports=(a,b)=>a-b;' : 'module.exports=(a,b)=>a+b;'] }] : [], commands: turn === 1 ? ['echo should-not-run > marker.txt'] : [], canSolve: true, done: turn === 3 });
 });
 const result = await runTask(opts); assert.equal(result.status, 'success'); assert.equal(turn, 3);
 await assert.rejects(fs.stat(path.join(root, 'marker.txt')), { code: 'ENOENT' });
 assert.equal(await fs.readFile(path.join(root, 'add.test.js'), 'utf8'), tests);
});
test('malformed package schema gives precise feedback, then valid package and tests succeed', async t => {
 const root = await workspace(t); let turn = 0;
 await fs.writeFile(path.join(root, 'app.test.js'), "const test=require('node:test');test('smoke',()=>{});");
 const opts = options(root, config, async messages => {
  turn++;
  if (turn === 2) assert.match(messages.at(-1).content, /scripts.start/);
  return JSON.stringify({ changes: [{ file: 'package.json', content: [JSON.stringify(turn === 1 ? { start: 'node index.js' } : { scripts: { start: 'node index.js', test: 'node --test app.test.js' } })] }], commands: [], canSolve: true, done: turn === 2 });
 });
 assert.equal((await runTask(opts)).status, 'success'); assert.equal(turn, 2);
});
test('shell-created broken file is checked even though changes array was empty', async t => {
 const root = await workspace(t); let turn = 0;
 const write = `'${process.execPath}' -e 'require("node:fs").writeFileSync("bad.js","const = ;")'`;
 const opts = options(root, config, async messages => {
  turn++;
  if (turn === 2) assert.match(messages.at(-1).content, /SyntaxError/);
  return JSON.stringify({ changes: turn === 2 ? [{ file: 'bad.js', content: ['const ok = 1;'] }] : [], commands: turn === 1 ? [write] : [], canSolve: true, done: turn === 2 });
 });
 const result = await runTask(opts); assert.equal(result.status, 'unverified'); assert.equal(turn, 2);
 assert.match(result.message, /Поведение приложения не проверено/);
});
