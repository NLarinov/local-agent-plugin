// Run with VS Code --extensionTestsPath. Uses a disposable profile/workspace.
'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createMockServer } = require('../scripts/mock-server');
async function run() {
 const { server, requests } = createMockServer();
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 try {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const settings = vscode.workspace.getConfiguration('plugllm');
  const url = `http://127.0.0.1:${server.address().port}`;
  const node = process.env.PLUGLLM_TEST_NODE;
  assert.ok(node, 'Set PLUGLLM_TEST_NODE to a real Node executable');
  for (const [key, value] of Object.entries({ serverUrl: url, model: 'mock', autoApprove: true, ragEnabled: true, ragUrl: url, buildCommand: `'${node}' --check src/hello.js`, verifyCommand: `'${node}' src/hello.js` })) await settings.update(key, value, vscode.ConfigurationTarget.Global);
  const extension = vscode.extensions.getExtension('hse-local.plugllm-ragy'); assert.ok(extension);
  const { provider } = await extension.activate();
  await vscode.commands.executeCommand('plugllm.open');
  const deadline = Date.now() + 10000;
  while (!provider.webviewReady && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(provider.webviewReady, true, 'Webview script must load and complete message handshake');
  await provider.ask('Создай hello world и проверь сборку');
  assert.equal(await fs.readFile(path.join(root, 'src/hello.js'), 'utf8'), 'console.log("Hello from PlugLLM + RAGy");\n');
  assert.equal(requests.length, 2); assert.ok(provider.messages.some(x => /проверки пройдены/.test(x.text)));
  assert.ok(provider.context.workspaceState.get('history').length > 0);
  provider.proposed = [{ file: 'src/hello.js', before: 'old', after: 'new' }];
  await provider.showDiff(0); assert.ok(provider.previews.size >= 2, 'Before/after diff works in autonomous mode');
  provider.proposed = [];
  // Review command must SEND the selection, not fill the input box.
  await settings.update('buildCommand', '', vscode.ConfigurationTarget.Global);
  await settings.update('verifyCommand', '', vscode.ConfigurationTarget.Global);
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, 'src/hello.js')));
  const editor = await vscode.window.showTextDocument(doc); editor.selection = new vscode.Selection(0, 0, 0, 10);
  const review = `Review this code:\n${doc.getText(editor.selection)}`;
  const beforeReview = requests.length;
  await vscode.commands.executeCommand('plugllm.sendToAI');
  assert.ok(requests[beforeReview]?.messages.some(x => x.role === 'user' && x.content === review));
  assert.ok(provider.context.workspaceState.get('history').some(x => x.content === review));
  await fs.writeFile(path.join(root, 'host-test-result.json'), JSON.stringify({ passed: true, modelRequests: requests.length, checks: ['activation', 'webview registration', 'diff previews', 'WorkspaceEdit nested file creation', 'build repair loop', 'verification', 'workspaceState persistence', 'sendToAI selection dispatch'] }, null, 2));
 } finally { server.closeAllConnections(); server.close(); }
}
module.exports = { run };
