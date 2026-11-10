'use strict';
const vscode = require('vscode'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), http = require('node:http');
async function run() {
 const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
 const testSource = "const test=require('node:test');const assert=require('node:assert/strict');const add=require('./add');test('sum',()=>assert.equal(add(2,3),5));";
 await fs.writeFile(path.join(root, 'add.js'), 'module.exports=(a,b)=>a+b;');
 await fs.writeFile(path.join(root, 'add.test.js'), testSource);
 await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test add.test.js' } }));
 const requests = [];
 const server = http.createServer((req, res) => {
  let raw = ''; req.on('data', chunk => raw += chunk); req.on('end', () => {
   const input = JSON.parse(raw); requests.push(input); const n = requests.length;
   if (n === 2) assert.match(input.messages.at(-1).content, /ERR_ASSERTION|Expected values/);
   if (n === 3) assert.match(input.messages.at(-1).content, /VERIFICATION PASSED/);
   const plan = { changes: n < 3 ? [{ file: 'add.js', content: [n === 1 ? 'module.exports=(a,b)=>a-b;' : 'module.exports=(a,b)=>a+b;'] }] : [], commands: n === 1 ? ['echo must-not-run > marker.txt'] : [], canSolve: true, done: n === 3 };
   res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  });
 });
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 try {
  const settings = vscode.workspace.getConfiguration('plugllm');
  for (const [key, value] of Object.entries({ serverUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'mock', autoApprove: true, ragEnabled: false, buildCommand: '', verifyCommand: '', maxIterations: 8 })) await settings.update(key, value, vscode.ConfigurationTarget.Global);
  const { provider } = await vscode.extensions.getExtension('hse-local.plugllm-ragy').activate();
  await vscode.commands.executeCommand('plugllm.open');
  const deadline = Date.now() + 10000; while (!provider.webviewReady && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(provider.webviewReady, true);
  await provider.ask('Измени функцию и исправь ошибки, выявленные тестами после правки.');
  assert.equal(requests.length, 3);
  assert.equal(await fs.readFile(path.join(root, 'add.js'), 'utf8'), 'module.exports=(a,b)=>a+b;');
  assert.equal(await fs.readFile(path.join(root, 'add.test.js'), 'utf8'), testSource);
  await assert.rejects(fs.stat(path.join(root, 'marker.txt')), { code: 'ENOENT' });
  assert.ok(provider.messages.some(m => /Доступные проверки пройдены/.test(m.text)));
  assert.ok(provider.messages.some(m => /npm run test/.test(m.text)));
  assert.ok(vscode.window.terminals.some(t => t.name === 'PlugLLM · Agent'));
  await fs.writeFile(path.join(root, 'check-loop-host-result.json'), JSON.stringify({ passed: true, modelRequests: requests.length, checks: ['Webview + native terminal', 'WorkspaceEdit before validation', 'automatic npm test discovery', 'done:false checked immediately', 'failed test feedback to model', 'queued command skipped', 'model repair tested successfully', 'original tests unchanged'] }, null, 2));
 } finally { server.closeAllConnections(); server.close(); }
}
module.exports = { run };
