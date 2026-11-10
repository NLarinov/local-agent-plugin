'use strict';
// Runs the production agent against an explicitly supplied workspace. The model
// supplies every source change; this harness only applies and verifies its plans.
const fs = require('node:fs/promises'), path = require('node:path');
const { runTask } = require('../src/agent');
const { chat } = require('../src/transport');
const { collectContext, prepareChanges, assertUnchanged } = require('../src/workspace');
const { runCommand } = require('../src/process');
const { planChecks } = require('../src/validation');
async function main() {
 const root=await fs.realpath(process.argv[2]);
 const artifactDir=path.resolve(process.argv[3]);
 const model=process.argv[4] || 'plugllm-qwen3-coder:30b';
 await fs.mkdir(artifactDir,{recursive:true});
 const controller=new AbortController();
 process.on('SIGINT',()=>controller.abort(new Error('Stopped by supervisor')));
 process.on('SIGTERM',()=>controller.abort(new Error('Stopped by supervisor')));
 const config={serverUrl:'http://127.0.0.1:11434/v1',model,temperature:0.1,requestTimeoutMs:600000,ragEnabled:false,maxIterations:100,contextMaxChars:48000,contextFileChars:12000,buildCommand:'',verifyCommand:'',commandTimeoutMs:120000,errorStack:'auto'};
 let requests=0;const events=[];
 const task=process.env.PLUGLLM_GAME_TASK || 'Исправь текущий проект и доведи до работающей браузерной игры «Динозаврик»: прыжок по пробелу/клику/касанию, движущиеся препятствия, столкновения, счёт и перезапуск. Сначала разберись с существующими ошибками тестов и модулей. Сохрани существующую проверку startGame() === "Game started", не удаляй и не ослабляй тесты. Сервер должен отдавать игру и её ресурсы на http://127.0.0.1:3000, запускаться командой npm start. Добавь осмысленные тесты игровой логики. Сам запусти сервер через commands action:start, проверь HTTP-ответы командой curl или Node и останови временную сессию после проверки. В завершении кратко сообщи результат тестов и команду запуска. Не меняй файлы вне workspace, не трогай секреты и настройки среды.';
 const result=await runTask({task,config,signal:controller.signal,
  send:async(messages,signal)=>{
   const n=++requests;
   await fs.writeFile(path.join(artifactDir,`request-${n}.json`),JSON.stringify(messages,null,2));
   console.log('MODEL_REQUEST',n,new Date().toISOString());
   const answer=await chat(config,messages,signal);
   await fs.writeFile(path.join(artifactDir,`response-${n}.txt`),answer);
   console.log('MODEL_RESPONSE',n,answer);
   return answer;
  },
  context:(signal,priorityFiles,diagnosticText)=>collectContext(root,{maxChars:Math.floor(config.contextMaxChars*0.3),fileChars:config.contextFileChars,priorityFiles,diagnosticText,signal}),
  getChecks:(files,signal)=>planChecks(root,files,config,signal),
  prepare:changes=>prepareChanges(root,changes),approveChanges:async()=>true,
  apply:async(changes,signal)=>{await assertUnchanged(root,changes);signal.throwIfAborted();for(const c of changes){await fs.mkdir(path.dirname(c.target),{recursive:true});await fs.writeFile(c.target,c.after);}},
  approveCommand:async(command)=>{console.log('APPROVED_COMMAND',command);return true;},
  run:(command,opts)=>runCommand(command,{...opts,cwd:root,timeoutMs:opts.timeoutMs??config.commandTimeoutMs,verifyGraceMs:opts.verify?3000:0}),
  emit:(type,data)=>{events.push({at:new Date().toISOString(),type,data});console.log(type,typeof data==='string'?data:JSON.stringify(data));},
  save:history=>fs.writeFile(path.join(artifactDir,'history.json'),JSON.stringify(history,null,2))
 });
 await fs.writeFile(path.join(artifactDir,'result.json'),JSON.stringify({model,root,requests,status:result.status,message:result.message,events},null,2));
 console.log('AGENT_RESULT',JSON.stringify({status:result.status,requests,message:result.message}));
 if(result.status!=='success')process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;});
