'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { safePath, collectContext, prepareChanges, assertUnchanged } = require('../src/workspace');
async function sandbox(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-test-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return fs.realpath(root); }
test('rejects traversal, absolute, protected and symlink paths', async t => {
 const root = await sandbox(t), external = await sandbox(t); await fs.symlink(external, path.join(root, 'link'));
 for (const file of ['../escape', '/tmp/x', 'a/../../x', 'a\\b', 'C:/temp/a', 'a//b', '.git/config', '.env', '.env.local', '.aws/config', 'private-key.pem', 'link/file']) await assert.rejects(safePath(root, file));
 assert.equal(await safePath(root, 'src/app.js'), path.join(root, 'src/app.js'));
});
test('context is bounded, prioritizes active file and omits secrets/binaries', async t => {
 const root = await sandbox(t);
 await fs.writeFile(path.join(root, 'main.js'), 'const active = true;'); await fs.writeFile(path.join(root, '.env'), 'PRIVATE_VALUE'); await fs.writeFile(path.join(root, 'binary.dat'), Buffer.from([0, 1, 2]));
 const context = await collectContext(root, { maxChars: 1000, fileChars: 300, activeFile: 'main.js' });
 assert.ok(context.includes('const active = true;')); assert.ok(!context.includes('PRIVATE_VALUE')); assert.ok(!context.includes('FILE binary.dat')); assert.ok(context.length <= 1000);
});
test('prepares batch before mutation and detects concurrent edits', async t => {
 const root = await sandbox(t); await fs.writeFile(path.join(root, 'a'), 'old');
 const changes = await prepareChanges(root, [{ file: 'a', content: ['new'] }, { file: 'dir/new', content: ['create'] }]);
 assert.equal(await fs.readFile(path.join(root, 'a'), 'utf8'), 'old'); await assertUnchanged(root, changes);
 await fs.writeFile(path.join(root, 'a'), 'user changes'); await assert.rejects(assertUnchanged(root, changes), /изменился/);
});
test('rejects missing-file patches, hardlinks and binary replacement', async t => {
 const root = await sandbox(t); await fs.writeFile(path.join(root, 'a'), Buffer.from([0, 1])); await fs.link(path.join(root, 'a'), path.join(root, 'hard'));
 await assert.rejects(prepareChanges(root, [{ file: 'missing', deletions: [], additions: [] }])); await assert.rejects(prepareChanges(root, [{ file: 'hard', content: ['x'] }]));
 await fs.unlink(path.join(root, 'hard')); await assert.rejects(prepareChanges(root, [{ file: 'a', content: ['x'] }]));
});
