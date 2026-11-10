'use strict';
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { runTask } = require('../src/agent');
const { chat } = require('../src/transport');
const { collectContext, prepareChanges, assertUnchanged } = require('../src/workspace');
const { runCommand } = require('../src/process');
const { planChecks } = require('../src/validation');
async function main() {
 if (!process.argv[2]) throw new Error('Usage: node scripts/live-recovery-smoke.js <fixture-directory>');
 const source = await fs.realpath(process.argv[2]);
 const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-recovery-')));
 const config = { serverUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:3b', temperature: 0.1, requestTimeoutMs: 180000, ragEnabled: false, maxIterations: 8, contextMaxChars: 24000, buildCommand: '', verifyCommand: '', errorStack: 'auto' };
 let requests = 0;
 try {
  await fs.mkdir(path.join(root, 'test'));
  for (const file of ['game.js','logger.js','app.js','index.js','package.json','package-lock.json','test/game.test.js']) await fs.copyFile(path.join(source,file),path.join(root,file));
  await fs.symlink(path.join(source, 'node_modules'),path.join(root,'node_modules'));
  const original = await fs.readFile(path.join(root,'game.js'),'utf8');
  const history = [{ role:'user',content:'Создай игру с динозавриком. Сейчас сначала исправь падающий тест существующего модуля, затем продолжим игру.' },
   {role:'assistant',content:JSON.stringify({changes:[{file:'game.js',content:original.split('\n')}],commands:[],canSolve:true,done:false})},
   {role:'user',content:"Command failed: npm run test\nCannot find module './game' from 'test/game.test.js'"},
   {role:'user',content:'Host result: stalled. 3 unchanged edits.'}];
  const result = await runTask({ task:'Исправь ошибки существующего теста и реализации game/logger. Сохрани проверку game.startGame() === "Game started", не ослабляй тест. Не добавляй возможности игры, пока этот тест не проходит.', history, config, signal:new AbortController().signal,
   send: async (m,s) => { requests++; const answer=await chat(config,m,s); console.log('MODEL',requests,answer); return answer; },
   context:(s,priorityFiles,diagnosticText)=>collectContext(root,{maxChars:7200,fileChars:6000,priorityFiles,diagnosticText,signal:s}),
   getChecks:(files,s)=>planChecks(root,files,config,s),
   prepare:changes=>{if(changes.some(c=>!['game.js','logger.js','test/game.test.js'].includes(c.file))) throw new Error('Smoke fixture permits only game/logger/test edits'); return prepareChanges(root,changes);},
   approveChanges:async()=>true,
   apply:async changes=>{await assertUnchanged(root,changes); for(const change of changes) await fs.writeFile(change.target,change.after);},
   approveCommand:async command=>command.startsWith('node --check ') || ['npm run test','npm test'].includes(command),
   run:(cmd,opts)=>runCommand(cmd,{...opts,cwd:root,timeoutMs:30000}),
   emit:(type,data)=>{if(type!=='plan') console.log(type, data);}
  });
  const check = await runCommand('npm run test -- --runInBand', {cwd:root,timeoutMs:30000});
  const test = await fs.readFile(path.join(root,'test/game.test.js'),'utf8');
  const preservedAssertion = /startGame\(\)/.test(test) && /toBe\(['"]Game started['"]\)/.test(test);
  console.log('RECOVERY_RESULT',JSON.stringify({status:result.status,requests,testPassed:check.ok,preservedAssertion,files:await Promise.all(['game.js','logger.js','test/game.test.js'].map(async file=>({file,content:await fs.readFile(path.join(root,file),'utf8')})))}));
  if(!check.ok || !preservedAssertion || result.status!=='success') process.exitCode=1;
 } finally { await fs.rm(root,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
