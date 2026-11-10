'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { collectContext } = require('../src/workspace');
test('large generated lockfile cannot hide a failing test; error file takes priority over last edited file', async () => {
 const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-context-'));
 try {
  await fs.mkdir(path.join(root, 'test'));
  await fs.writeFile(path.join(root, 'package-lock.json'), 'x'.repeat(120000));
  await fs.writeFile(path.join(root, 'game.js'), 'y'.repeat(20000));
  await fs.writeFile(path.join(root, 'test/game.test.js'), "const game = require('./game');");
  const context = await collectContext(root, { maxChars: 7200, fileChars: 6000, priorityFiles: ['game.js'], diagnosticText: "Cannot find module './game' from 'test/game.test.js'" });
  assert.match(context, /FILE test\/game.test.js\nconst game/);
  assert.doesNotMatch(context, /FILE package-lock.json/);
  assert.ok(context.indexOf('FILE test/game.test.js') < context.indexOf('FILE game.js'));
 } finally { await fs.rm(root, { recursive: true, force: true }); }
});
