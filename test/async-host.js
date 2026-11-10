'use strict';
const vscode = require('vscode'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), http = require('node:http');
async function run() {
 const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
 await fs.writeFile(path.join(root,'worker.cjs'), 'const fs=require("node:fs"); console.log("worker ready"); const timer=setInterval(()=>{if(fs.existsSync("release.txt")){clearInterval(timer); fs.writeFileSync("background.txt","complete"); console.log("worker complete");}},50);');
 let requests = 0, stopMode = false;
 const server = http.createServer((req,res)=>{
  let body='';req.on('data',x=>body+=x);req.on('end',()=>{
   const input=JSON.parse(body); requests++;
   const current=input.messages.at(-1).content;
   const sessions=JSON.parse(current.split('\n')[1]);
   let changes=[],commands=[],done=false;
   if(stopMode) commands = sessions.length ? [{action:'wait',sessionId:sessions[0].sessionId,waitMs:60000}] : [1,2].map(()=>({action:'start',command:'node -e "setInterval(()=>{},1000)"',yieldMs:0,timeoutMs:60000}));
   else if(requests===1) commands=[{action:'start',command:'node worker.cjs',yieldMs:0,timeoutMs:10000}];
   else if(requests===2){ assert.equal(sessions[0].state,'running'); changes=[{file:'note.txt',content:['independent work']}];commands=['node -e "require(\'node:fs\').writeFileSync(\'release.txt\',\'yes\')"']; }
   else if(sessions.length) commands=[{action:'wait',sessionId:sessions[0].sessionId,waitMs:5000}];
   else done=true;
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({message:'Async smoke',changes,commands,canSolve:true,done})}}]}));
  });
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  const settings=vscode.workspace.getConfiguration('plugllm');
  for(const [key,value] of Object.entries({serverUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'mock',autoApprove:true,ragEnabled:false,buildCommand:'node --check worker.cjs',verifyCommand:'',maxIterations:12})) await settings.update(key,value,vscode.ConfigurationTarget.Global);
  const {provider}=await vscode.extensions.getExtension('hse-local.plugllm-ragy').activate();
  await vscode.commands.executeCommand('plugllm.open');
  await provider.ask('Проверь фоновые команды и независимую правку.');
  assert.equal(await fs.readFile(path.join(root,'note.txt'),'utf8'),'independent work');
  assert.equal(await fs.readFile(path.join(root,'background.txt'),'utf8'),'complete');
  assert.equal(provider.terminal.running,0);
  assert.ok(provider.messages.some(m=>/Сессия .*running/.test(m.text)));
  assert.ok(provider.messages.some(m=>/Доступные проверки пройдены/.test(m.text)));
  const completedRequests=requests;
  await provider.clear();stopMode=true;
  const pending=provider.ask('Запусти две фоновые команды для проверки Stop.');
  const deadline=Date.now()+10000;
  while(provider.terminal.running<2 && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(provider.terminal.running,2);provider.stop();await pending;
  assert.equal(provider.terminal.running,0);
  await fs.writeFile(path.join(root,'async-host-result.json'),JSON.stringify({passed:true,completedRequests,checks:['installed extension native terminal','background process continues during independent edit','wait/output/exit','post-completion validation','Stop cancels two concurrent processes']},null,2));
 } finally {server.closeAllConnections();server.close();}
}
module.exports={run};
