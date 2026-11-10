'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { planChecks } = require('../src/validation');
const { runCommand } = require('../src/process');
async function workspace(t) { const p = await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-checks-')); t.after(() => fs.rm(p, { recursive: true, force: true })); return fs.realpath(p); }
test('detects actual package.json error with precise scripts.start feedback', async t => {
 const root = await workspace(t); await fs.writeFile(path.join(root, 'package.json'), '{"start":"node index.js"}');
 let plan = await planChecks(root, ['package.json']); assert.match(plan.diagnostics.join('\n'), /package.json.*scripts.start/);
 await fs.writeFile(path.join(root, 'package.json'), '"start": "node index.js"');
 plan = await planChecks(root, ['package.json']); assert.ok(plan.diagnostics.length > 0);
});
test('autodetects project checks with CI env and respects explicit buildCommand', async t => {
 const root = await workspace(t);
 await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { check: 'tsc --noEmit', build: 'vite build', test: 'node --test' } }));
 let p = await planChecks(root);
 assert.deepEqual(p.checks.map(x => x.command), ['npm run check', 'npm run build', 'npm run test']); assert.ok(p.checks.every(x => x.env.CI === '1'));
 p = await planChecks(root, [], { buildCommand: 'custom-check', verifyCommand: 'custom-start' });
 assert.deepEqual(p.checks.map(x => x.command), ['custom-check', 'custom-start']); assert.equal(p.checks[1].verify, true);
});
test('skips placeholder/watch scripts and JSONC, does not claim functional coverage', async t => {
 const root = await workspace(t);
 await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1', check: 'tsc --watch' } }));
 await fs.writeFile(path.join(root, 'tsconfig.json'), '{// comment\n}');
 const p = await planChecks(root); assert.deepEqual(p.diagnostics, []); assert.deepEqual(p.checks, []); assert.match(p.notes.join('\n'), /не доказывает/);
});
test('syntax checks are argv-based and filenames cannot inject shell commands', async t => {
 const root = await workspace(t), name = 'odd";touch INJECTED;.js';
 await fs.writeFile(path.join(root, name), 'const ok = 1;');
 const p = await planChecks(root, [name]); const item = p.checks[0];
 assert.equal(item.executable, 'node'); assert.deepEqual(item.args, ['--check', path.join(root, name)]);
 const r = await runCommand(item.command, { cwd: root, ...item }); assert.equal(r.ok, true);
 await assert.rejects(fs.stat(path.join(root, 'INJECTED')), { code: 'ENOENT' });
});
test('real JS/Python syntax failures include file context without executing source', async t => {
 const root = await workspace(t);
 await fs.writeFile(path.join(root, 'bad.js'), 'console.log("broken";');
 await fs.writeFile(path.join(root, 'bad.py'), 'def broken(:\n');
 const plan = await planChecks(root);
 for (const item of plan.checks) { const result = await runCommand(item.command, { ...item, cwd: root }); assert.equal(result.ok, false); assert.match(result.output, /SyntaxError/); }
 assert.equal(plan.checks.length, 2);
});
test('protected paths, dependencies and symlinks are not checked', async t => {
 const root = await workspace(t); await fs.mkdir(path.join(root, 'node_modules'));
 await fs.writeFile(path.join(root, 'node_modules', 'bad.js'), 'broken{'); await fs.writeFile(path.join(root, '.env'), 'secret');
 await fs.symlink('/tmp/outside.js', path.join(root, 'linked.js'));
 const p = await planChecks(root); assert.equal(p.checked, 0); assert.deepEqual(p.checks, []);
});
test('finds standalone node:test files when npm scripts are absent', async t => {
 const root = await workspace(t); await fs.writeFile(path.join(root, 'app.test.js'), "const test=require('node:test');test('works',()=>{});");
 const p = await planChecks(root); const tests = p.checks.find(x => x.kind === 'build');
 assert.ok(tests); assert.equal(tests.executable, 'node'); assert.equal(tests.args[0], '--test');
 assert.equal((await runCommand(tests.command, { ...tests, env: { ...tests.env, NODE_TEST_CONTEXT: undefined }, cwd: root })).ok, true);
});
