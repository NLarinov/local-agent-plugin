'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { createMockServer } = require('../scripts/mock-server');
const { runTask } = require('../src/agent');
const { chat, retrieve } = require('../src/transport');
const { prepareChanges, assertUnchanged, collectContext } = require('../src/workspace');
const { runCommand } = require('../src/process');
test('end-to-end: RAG + HTTP model + real file + failed build + repair + verification', async t => {
 const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-e2e-')), root = await fs.realpath(dir);
 t.after(() => fs.rm(root, { recursive: true, force: true }));
 const { server, requests } = createMockServer();
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => { server.closeAllConnections(); server.close(); });
 const url = `http://127.0.0.1:${server.address().port}`;
 const config = { serverUrl: url, model: 'mock', temperature: 0.2, ragEnabled: true, ragUrl: url, ragTopK: 3, contextMaxChars: 12000, maxIterations: 3, buildCommand: `'${process.execPath}' --check src/hello.js`, verifyCommand: `'${process.execPath}' src/hello.js`, errorStack: 'auto' };
 let approvals = 0; const events = [];
 const result = await runTask({ task: 'Создай hello world', config, signal: new AbortController().signal,
 send: (m, s) => chat(config, m, s), retrieve: (q, s) => retrieve(config, q, s), context: () => collectContext(root), prepare: c => prepareChanges(root, c),
 approveChanges: async () => { approvals++; return true; }, apply: async c => { await assertUnchanged(root, c); for (const x of c) { await fs.mkdir(path.dirname(x.target), { recursive: true }); await fs.writeFile(x.target, x.after); } },
 approveCommand: async () => true, run: (command, options) => runCommand(command, { cwd: root, signal: options.signal, verifyGraceMs: options.verify ? 1000 : 0 }), emit: (type, data) => events.push({ type, data }) });
 assert.equal(result.status, 'success'); assert.equal(requests.length, 2); assert.equal(approvals, 2);
 assert.ok(events.some(x => x.type === 'sources')); assert.ok(requests[1].messages.some(x => x.content.includes('SyntaxError')));
 assert.equal(await fs.readFile(path.join(root, 'src/hello.js'), 'utf8'), 'console.log("Hello from PlugLLM + RAGy");\n');
});
