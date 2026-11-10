'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { runCommand, extractErrors } = require('../src/process');
const command = source => `'${process.execPath.replace(/'/g, "'\\''")}' -e '${source.replace(/'/g, "'\\''")}'`;
test('stack-aware diagnostics retain location and last 3 errors', () => {
 const result = extractErrors('info\na.ts(1,1): error TS1001: one\nb.ts(2,1): error TS2002: two\nc.ts(3,1): error TS3003: three\nd.ts(4,1): error TS4004: four\nA complete log error', 'typescript');
 assert.ok(!result.includes('one')); assert.ok(result.includes('four')); assert.equal(result.split('\n').length, 3);
 assert.match(extractErrors('error[E0308]: mismatched types\n --> src/main.rs:7:2\n  |\n7 | bad', 'cargo'), /main.rs:7/);
 assert.match(extractErrors('  File "main.py", line 4\n    x +\nSyntaxError: invalid syntax', 'python'), /main.py/);
 assert.match(extractErrors('[ERROR] Compilation failure\n[INFO] done', 'maven'), /Compilation failure/);
});
test('build exit code, output and timeout', async () => {
 const bad = await runCommand(command('console.error("SyntaxError: broken"); process.exit(2)')); assert.equal(bad.ok, false); assert.equal(bad.code, 2); assert.match(bad.output, /broken/);
 const timed = await runCommand(command('setInterval(()=>{},1000)'), { timeoutMs: 100 }); assert.equal(timed.timedOut, true); assert.equal(timed.ok, false);
});
test('verify distinguishes crash, successful exit and live server', async () => {
 assert.equal((await runCommand(command('process.exit(3)'), { verifyGraceMs: 200 })).ok, false);
 assert.equal((await runCommand(command('process.exit(0)'), { verifyGraceMs: 200 })).ok, true);
 const live = await runCommand(command('setInterval(()=>{},1000)'), { verifyGraceMs: 100 }); assert.equal(live.ok, true); assert.equal(live.alive, true);
});
test('Stop interrupts SIGTERM-resistant child process', async () => {
 const controller = new AbortController(); let pid;
 const promise = runCommand(command('process.on("SIGTERM",()=>{}); console.log(process.pid); setInterval(()=>{},1000)'), { signal: controller.signal, onOutput: chunk => { pid = Number(chunk.trim()); controller.abort(new Error('test stop')); } });
 await assert.rejects(promise, /test stop/); assert.ok(pid); assert.throws(() => process.kill(pid, 0), /ESRCH/);
});

test('JavaScript runtime diagnostics preserve the failing source location and code frame', () => {
 const output = "FAIL test/game.test.js\nTypeError: logger.log is not a function\n  1 | const logger = require('./logger');\n> 2 | logger.log('started');\n    |        ^\n  at Object.log (game.js:2:8)\n  at Object.require (test/game.test.js:1:14)";
 const errors = extractErrors(output);
 assert.match(errors, /TypeError/); assert.match(errors, /game.js:2:8/); assert.match(errors, /test\/game.test.js:1:14/);
});
