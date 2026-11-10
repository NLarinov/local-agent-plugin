'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { runTask, compactHistory } = require('../src/agent');
function fixture(overrides = {}) {
 const log = { applied: [], saved: [], events: [], requests: [] };
 const options = { task: 'Fix app', history: [], config: { maxIterations: 3, contextMaxChars: 24000, buildCommand: 'build', verifyCommand: '', errorStack: 'typescript' }, signal: new AbortController().signal,
 send: async messages => { log.requests.push(messages); return JSON.stringify({ changes: [{ file: 'a.js', content: ['fixed'] }], commands: [], canSolve: true }); },
 context: async () => 'a.js', prepare: async changes => changes, approveChanges: async () => true, apply: async changes => log.applied.push(changes), approveCommand: async () => true,
 run: async () => ({ ok: true, code: 0, output: '' }), emit: (type, data) => log.events.push({ type, data }), save: async history => log.saved.push([...history]), ...overrides };
 return { options, log };
}
test('failed build feeds errors into next iteration and then succeeds', async () => {
 let count = 0;
 const { options, log } = fixture({ run: async () => ++count === 1 ? { ok: false, code: 1, output: 'main.ts(1,1): error TS2304: missing name' } : { ok: true, code: 0, output: '' } });
 assert.equal((await runTask(options)).status, 'success'); assert.equal(log.applied.length, 2); assert.ok(log.requests[1].some(x => x.content.includes('error TS2304'))); assert.ok(log.requests[1].some(x => x.content.includes('Command failed: build')));
});
test('canSolve false never writes or runs', async () => {
 const { options, log } = fixture({ send: async () => '{"message":"Нет контекста","changes":[],"commands":[],"canSolve":false}', run: async () => assert.fail('must not run') });
 assert.equal((await runTask(options)).status, 'cannot-solve'); assert.equal(log.applied.length, 0);
});
test('declining files or commands terminates', async () => {
 const a = fixture({ approveChanges: async () => false, run: async () => assert.fail('must not build') }); assert.equal((await runTask(a.options)).status, 'declined'); assert.equal(a.log.applied.length, 0);
 const b = fixture({ approveCommand: async () => false, run: async () => assert.fail('must not run') }); assert.equal((await runTask(b.options)).status, 'declined');
});
test('bad JSON has bounded retry and no writes', async () => { const { options, log } = fixture({ send: async () => 'broken' }); assert.equal((await runTask(options)).status, 'limit'); assert.equal(log.applied.length, 0); });
test('failed verification triggers another turn', async () => {
 let count = 0;
 const { options } = fixture({ config: { maxIterations: 2, contextMaxChars: 12000, buildCommand: '', verifyCommand: 'serve', errorStack: 'auto' }, run: async () => ({ ok: ++count > 1, code: 1, output: 'Error: missing module' }) });
 assert.equal((await runTask(options)).status, 'success'); assert.equal(count, 2);
});
test('Stop during approval never applies approved result', async () => {
 const controller = new AbortController(); const { options, log } = fixture({ signal: controller.signal, approveChanges: async () => { controller.abort(new Error('stopped')); return true; } });
 await assert.rejects(runTask(options), /stopped/); assert.equal(log.applied.length, 0);
});
test('automatic compaction, overflow recovery and saving history', async () => {
 const task = `Review this code:\n${'x'.repeat(5000)}\nlast line of selection`;
 const requests = [];
 let summaries = 0;
 const { options, log } = fixture({
  task,
  history: Array.from({ length: 10 }, () => ({ role: 'user', content: 'old '.repeat(1000) })),
  send: async messages => {
   if (messages[0].content.startsWith('Summarize')) return `Short previous task summary ${++summaries}`;
   requests.push(messages);
   if (requests.length === 1) throw new Error('maximum context length exceeded');
   return '{"changes":[],"commands":[],"canSolve":true}';
  }
 });
 assert.equal((await runTask(options)).status, 'success');
 assert.equal(summaries, 2);
 assert.equal(requests.length, 2);
 const [initial, retry] = requests;
 assert.ok(initial[1].content.includes('summary 1'));
 assert.ok(retry[1].content.includes('summary 2'));
 assert.ok(retry[2].content.length < initial[2].content.length);
 assert.ok(retry.at(-1).content.includes(task));
 assert.ok(log.saved.at(-1).some(x => x.content.includes('summary 2')));
});
test('compaction fallback is bounded and preserves recent failure', async () => {
 const history = [{ role: 'user', content: 'goal'.repeat(5000) }, { role: 'assistant', content: 'files changed' }, { role: 'user', content: 'latest error' }];
 const compacted = await compactHistory(history, async () => { throw new Error('offline'); }, new AbortController().signal, 4000, () => {});
 assert.ok(compacted.reduce((s, x) => s + x.content.length, 0) < 4000); assert.equal(compacted.at(-1).content, 'latest error');
});
test('RAG sources enter prompt and outage is nonfatal', async () => {
 const a = fixture(); a.options.config.ragEnabled = true; a.options.retrieve = async () => [{ title: 'Guide', text: 'Use tests' }]; await runTask(a.options); assert.ok(a.log.requests[0].at(-1).content.includes('Use tests'));
 const b = fixture(); b.options.config.ragEnabled = true; b.options.retrieve = async () => { throw new Error('unavailable'); }; assert.equal((await runTask(b.options)).status, 'success'); assert.ok(b.log.events.some(x => typeof x.data === 'string' && x.data.includes('RAGy недоступен')));
});
test('successful shell output is observed before model chooses its next action', async () => {
 let turn = 0, builds = 0; const requests = [];
 const { options } = fixture({ send: async messages => {
  requests.push(messages.map(x => ({ ...x })));
  if (++turn === 1) return JSON.stringify({ changes: [], commands: ['cat config.txt'], canSolve: true, done: true });
  assert.ok(messages.some(x => x.content.includes('ANSWER_FROM_TERMINAL')));
  return JSON.stringify({ changes: [{ file: 'answer.txt', content: ['derived from command'] }], commands: [], canSolve: true, done: true });
 }, run: async command => { if (command === 'build') builds++; return { ok: true, code: 0, output: 'ANSWER_FROM_TERMINAL' }; } });
 assert.equal((await runTask(options)).status, 'success'); assert.equal(turn, 2); assert.equal(builds, 2);
 assert.ok(requests[1].some(x => /Exit code: 0/.test(x.content)));
});
test('done:false runs the build after each edit', async () => {
 let turn = 0, builds = 0;
 const { options, log } = fixture({ send: async () => JSON.stringify({ changes: [{ file: 'a.js', content: ['step ' + ++turn] }], commands: [], canSolve: true, done: turn === 2 }), run: async () => { builds++; return { ok: true, code: 0, output: '' }; } });
 assert.equal((await runTask(options)).status, 'success'); assert.equal(log.applied.length, 2); assert.equal(builds, 2);
});
test('failed shell command returns output and prevents later commands in batch', async () => {
 let turn = 0; const executed = [];
 const { options } = fixture({ send: async messages => {
  if (++turn === 1) return JSON.stringify({ changes: [], commands: ['fail', 'must-not-run'], canSolve: true, done: false });
  assert.ok(messages.some(x => x.content.includes('stderr detail'))); assert.ok(messages.some(x => /Exit code: 7/.test(x.content)));
  return JSON.stringify({ changes: [], commands: [], canSolve: true, done: true });
 }, run: async command => { executed.push(command); return { ok: command !== 'fail', code: command === 'fail' ? 7 : 0, output: 'stderr detail' }; } });
 assert.equal((await runTask(options)).status, 'success'); assert.deepEqual(executed, ['fail', 'build']);
});
test('command loops remain bounded and long output is explicitly truncated', async () => {
 const { options, log } = fixture({ send: async () => JSON.stringify({ changes: [], commands: ['echo again'], canSolve: true, done: false }), run: async () => ({ ok: true, code: 0, output: 'x'.repeat(20000) }) });
 assert.equal((await runTask(options)).status, 'limit');
 const observations = log.saved.flat().filter(x => x.content.startsWith('Command result:'));
 assert.ok(observations.length > 0); assert.ok(observations.every(x => x.content.length < 6500 && x.content.includes('truncated')));
});
test('real-world package.json no-op loop stops after three attempts without writing', async () => {
 const { options, log } = fixture({
  config: { maxIterations: 100, contextMaxChars: 24000, buildCommand: '', verifyCommand: '', errorStack: 'auto' },
  send: async () => JSON.stringify({ message: 'Изменяю package.json', changes: [{ file: 'package.json', deletions: [{ startLine: 1, endLine: 1 }], additions: [{ afterLine: 0, content: ['{"start": "node index.js"}'] }] }], commands: [], canSolve: true, done: false }),
  prepare: async () => [{ file: 'package.json', before: '{"start": "node index.js"}', after: '{"start": "node index.js"}' }],
  approveChanges: async () => assert.fail('no-op must not request approval'), run: async () => assert.fail('no commands')
 });
 const result = await runTask(options);
 assert.equal(result.status, 'stalled'); assert.equal(log.applied.length, 0);
 assert.equal(log.events.filter(x => x.type === 'plan').length, 3);
 assert.ok(result.history.some(x => x.content.includes('NO PROGRESS')));
});
test('identical commands on unchanged state execute twice then warn and stop', async () => {
 let executions = 0;
 const { options, log } = fixture({
  config: { maxIterations: 100, contextMaxChars: 24000, buildCommand: '', verifyCommand: '', errorStack: 'auto' },
  send: async () => JSON.stringify({ changes: [], commands: ['npm start'], done: false, canSolve: true }),
  run: async () => { executions++; return { ok: false, code: 1, output: 'npm error Missing script: start' }; }
 });
 assert.equal((await runTask(options)).status, 'stalled'); assert.equal(executions, 2);
 assert.ok(log.events.some(x => typeof x.data === 'string' && x.data.includes('не выполняю')));
});
test('model can recover from no-op and receives the unresolved build error after editing', async () => {
 let turn = 0, builds = 0; const requests = [];
 const { options, log } = fixture({
  config: { maxIterations: 10, contextMaxChars: 24000, buildCommand: 'build', verifyCommand: '', errorStack: 'auto' },
  send: async messages => {
   requests.push(messages); turn++;
   return JSON.stringify({ changes: turn < 3 ? [] : [{ file: 'a', content: ['fixed'] }], commands: [], canSolve: true, done: turn === 1 || turn === 4 });
  },
  prepare: async c => c.map(x => ({ ...x, before: 'old', after: 'fixed' })),
  run: async () => { builds++; return { ok: turn >= 4, code: turn >= 4 ? 0 : 1, output: turn >= 4 ? 'ok' : 'error: original failure' }; }
 });
 assert.equal((await runTask(options)).status, 'success');
 assert.match(requests[3].at(-1).content, /LAST FAILED CHECK[\s\S]*error: original failure/);
 assert.equal(log.applied.length, 2);
});
test('same line edit may continue when actual file contents advance', async () => {
 let revision = 0;
 const { options } = fixture({
  config: { maxIterations: 10, contextMaxChars: 24000, buildCommand: '', verifyCommand: '', errorStack: 'auto' },
  send: async () => JSON.stringify({ changes: [{ file: 'a', content: ['next'] }], commands: [], canSolve: true, done: revision === 5 }),
  prepare: async () => [{ file: 'a', before: String(revision), after: String(revision + 1) }],
  apply: async () => revision++
 });
 assert.equal((await runTask(options)).status, 'unverified'); assert.equal(revision, 6);
});
test('successful retry clears old failure before the next model turn', async () => {
 let turn = 0, runs = 0;
 const { options } = fixture({
  config: { maxIterations: 6, contextMaxChars: 24000, buildCommand: '', verifyCommand: '', errorStack: 'auto' },
  send: async messages => {
   turn++;
   if (turn === 3) assert.match(messages.at(-1).content, /LAST FAILED CHECK[^\n]*\nNone\.$/);
   return JSON.stringify({ changes: [], commands: turn < 3 ? ['check'] : [], canSolve: true, done: turn === 3 });
  },
  run: async () => ({ ok: ++runs > 1, code: runs > 1 ? 0 : 1, output: runs > 1 ? 'ok' : 'error: temporary failure' })
 });
 assert.equal((await runTask(options)).status, 'unverified');
});
test('failed verification of done:false edits blocks queued commands and drives repair', async () => {
 let turn = 0; const order = [];
 const { options } = fixture({ send: async messages => {
  turn++;
  if (turn === 2) assert.match(messages.at(-1).content, /TS1005/);
  return JSON.stringify({ changes: [{ file: 'a.js', content: [turn === 1 ? 'broken' : 'fixed'] }], commands: turn === 1 ? ['must-not-run'] : [], canSolve: true, done: turn === 2 });
 }, apply: async () => order.push('apply'), run: async cmd => { order.push(cmd); return { ok: turn > 1, code: turn > 1 ? 0 : 1, output: 'a.js: error TS1005: syntax error' }; } });
 assert.equal((await runTask(options)).status, 'success'); assert.deepEqual(order, ['apply', 'build', 'apply', 'build']);
});
test('validates all edited files as a batch and sends validation success back to model', async () => {
 let turn = 0; const order = [];
 const { options } = fixture({ send: async messages => {
  if (++turn === 2) assert.ok(messages.some(x => x.content.includes('VERIFICATION PASSED')));
  return JSON.stringify({ changes: turn === 1 ? [{ file: 'a', content: [] }, { file: 'b', content: [] }] : [], commands: [], canSolve: true, done: turn === 2 });
 }, apply: async changes => order.push('apply:' + changes.length), getChecks: async files => { order.push('check:' + files.join(',')); return { diagnostics: [], checks: [], checked: 2, summary: '2 JSON files', notes: [] }; } });
 assert.equal((await runTask(options)).status, 'unverified'); assert.equal(order[0], 'apply:2'); assert.equal(order[1], 'check:a,b');
});
test('model done:true cannot bypass invalid file diagnostics', async () => {
 let runs = 0;
 const { options } = fixture({ getChecks: async () => ({ diagnostics: ['package.json: use scripts.start'], checks: [] }), run: async () => { runs++; } });
 const result = await runTask(options); assert.equal(result.status, 'limit'); assert.equal(runs, 0);
 assert.match(result.history.map(x => x.content).join('\n'), /scripts.start/);
});
test('Stop during a check does not advance to model commands', async () => {
 const controller = new AbortController(); let calls = 0;
 const { options } = fixture({ signal: controller.signal, send: async () => JSON.stringify({ changes: [{ file: 'a', content: ['x'] }], commands: ['not-allowed'], canSolve: true, done: false }), run: async () => { calls++; controller.abort(new Error('stop-check')); throw controller.signal.reason; } });
 await assert.rejects(runTask(options), /stop-check/); assert.equal(calls, 1);
});
test('syntax-only validation does not erase an unrelated failed model command', async () => {
 let turn = 0;
 const { options } = fixture({
  send: async messages => {
   turn++;
   if (turn === 3) assert.match(messages.at(-1).content, /LAST FAILED CHECK[\s\S]*install failed/);
   return JSON.stringify({ changes: turn === 2 ? [{ file: 'a', content: ['fix'] }] : [], commands: turn === 1 ? ['install'] : [], canSolve: turn < 3, done: false });
  },
  getChecks: async () => ({ checked: 1, checks: [], diagnostics: [], summary: 'JSON only' }),
  run: async () => ({ ok: false, code: 1, output: 'error: install failed' })
 });
 assert.equal((await runTask(options)).status, 'cannot-solve');
});

test('local import failure focuses diagnostics and recovery excludes repeated failed assistant plans', async () => {
 let turn = 0; const priorities = [];
 const { options } = fixture({
  send: async messages => {
   turn++;
   if (turn === 2) {
    assert.match(messages.at(-1).content, /LOCAL IMPORT ERROR/);
    assert.equal(messages.filter(x => x.role === 'assistant').length, 0);
   }
   return JSON.stringify({ changes: [{ file: 'game.js', content: ['unchanged'] }], commands: [], canSolve: turn < 3, done: false });
  },
  context: async (signal, files, diagnostics) => { priorities.push(diagnostics); return 'files'; },
  prepare: async () => [{ file: 'game.js', before: 'unchanged', after: 'unchanged' }],
  run: async () => ({ ok: false, code: 1, output: "Cannot find module './game' from 'test/game.test.js'" })
 });
 assert.equal((await runTask(options)).status, 'cannot-solve');
 assert.match(priorities[1], /test\/game.test.js/);
});
