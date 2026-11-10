'use strict';
const vscode = require('vscode'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), http = require('node:http');
async function run() {
 const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
 const node = process.env.PLUGLLM_TEST_NODE; assert.ok(node);
 const marker = 'terminal-result-' + Date.now();
 await fs.writeFile(path.join(root, 'seed.txt'), marker);
 const read = `'${node}' -p 'require("node:fs").readFileSync("seed.txt","utf8")'`;
 const create = `'${node}' -e 'require("node:fs").writeFileSync("command-created.txt","created in shell"); console.log("SHELL_WRITE_OK")'`;
 const build = `'${node}' -e 'const fs=require("node:fs"); if(fs.readFileSync("result.txt","utf8")!==fs.readFileSync("seed.txt","utf8")) process.exit(1)'`;
 const requests = []; let stopPhase = false;
 const server = http.createServer((req, res) => {
  let data = ''; req.on('data', x => data += x); req.on('end', () => {
   const payload = JSON.parse(data); requests.push(payload); let plan;
   if (stopPhase) plan = { changes: [], commands: [`'${node}' -e 'console.log("STOP_TEST_STARTED"); setInterval(()=>{},1000)'`], canSolve: true, done: false };
   else if (requests.length === 1) plan = { changes: [], commands: [read], canSolve: true, done: false };
   else if (requests.length === 2) {
    assert.ok(payload.messages.some(x => x.content.startsWith('Command result:') && x.content.includes(marker)));
    plan = { changes: [{ file: 'result.txt', content: [marker] }], commands: [create], canSolve: true, done: false };
   } else {
    assert.ok(payload.messages.some(x => x.content.includes('SHELL_WRITE_OK')));
    plan = { changes: [], commands: [], canSolve: true, done: true, message: 'Команды прочитали и создали файлы; результат проверен.' };
   }
   res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  });
 });
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 try {
  const settings = vscode.workspace.getConfiguration('plugllm');
  for (const [key, value] of Object.entries({ serverUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'mock', autoApprove: false, ragEnabled: false, buildCommand: build, verifyCommand: '', maxIterations: 5 })) await settings.update(key, value, vscode.ConfigurationTarget.Global);
  const { provider } = await vscode.extensions.getExtension('hse-local.plugllm-ragy').activate();
  await vscode.commands.executeCommand('plugllm.open');
  const deadline = Date.now() + 10000; while (!provider.webviewReady && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(provider.webviewReady, true);
  assert.equal(provider.autonomous, false);
  await vscode.commands.executeCommand('plugllm.toggleAutonomous');
  assert.equal(provider.context.workspaceState.get('autonomous'), true);
  let terminalText = ''; const previousOutput = provider.terminal.onOutput;
  provider.terminal.onOutput = text => { terminalText += text; previousOutput(text); if (stopPhase && text.trim() === 'STOP_TEST_STARTED') provider.stop(); };
  await provider.ask('Прочитай seed.txt через терминал, создай result.txt с прочитанным значением и command-created.txt командой.');
  assert.equal(requests.length, 3);
  assert.equal(await fs.readFile(path.join(root, 'result.txt'), 'utf8'), marker);
  assert.equal(await fs.readFile(path.join(root, 'command-created.txt'), 'utf8'), 'created in shell');
  assert.ok(terminalText.includes(marker) && terminalText.includes('SHELL_WRITE_OK'));
  assert.ok(vscode.window.terminals.some(t => t.name === 'PlugLLM · Agent'));
  assert.ok(provider.messages.some(x => /проверки пройдены/.test(x.text)));
  // Show and inspect a diff explicitly; autonomous edits do not steal editor focus.
  provider.proposed = [{ file: 'result.txt', before: 'before', after: marker }]; await provider.showDiff(0); assert.ok(provider.previews.size >= 2); provider.proposed = [];
  stopPhase = true; await provider.ask('Запусти длительную тестовую команду');
  assert.equal(requests.length, 4); assert.equal(provider.controller, undefined); assert.equal(provider.terminal.running, false);
  assert.ok(provider.messages.some(x => /Остановлено\./.test(x.text)));
  await vscode.commands.executeCommand('plugllm.toggleAutonomous'); assert.equal(provider.context.workspaceState.get('autonomous'), false);
  await fs.writeFile(path.join(root, 'terminal-host-result.json'), JSON.stringify({ passed: true, modelRequests: requests.length, checks: ['webview handshake', 'workspace autonomous toggle persisted', 'native VS Code terminal', 'successful stdout returned to model', 'multi-step command execution', 'shell file creation', 'final build', 'diff preview', 'Stop during real command', 'autonomous off'] }, null, 2));
 } finally { server.closeAllConnections(); server.close(); }
}
module.exports = { run };
