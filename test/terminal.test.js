'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { AgentTerminal } = require('../src/terminal');
function fakeVSCode() {
 const terminals = [], writes = [];
 class EventEmitter {
  constructor() { this.listeners = []; this.event = callback => { this.listeners.push(callback); return { dispose() {} }; }; }
  fire(text) { writes.push(text); for (const fn of this.listeners) fn(text); }
  dispose() { this.listeners = []; }
 }
 return { terminals, writes, sdk: { EventEmitter, window: { createTerminal(options) {
  const terminal = { options, show() {}, dispose() { options.pty.close(); } }; terminals.push(terminal); return terminal;
 } } } };
}
test('terminal buffers until open, streams output, returns exact exit code and reuses terminal', async () => {
 const fake = fakeVSCode(); const captured = [];
 const terminal = new AgentTerminal(fake.sdk, { onStop() {}, onOutput: text => captured.push(text), execute: async (_, opts) => { opts.onOutput('Привет\n'); return { ok: true, code: 0, output: 'Привет\n' }; } });
 assert.equal((await terminal.run('echo hello', { cwd: '/tmp' })).code, 0);
 assert.equal(fake.writes.length, 0); fake.terminals[0].options.pty.open();
 assert.match(fake.writes.join(''), /Привет\r\n/); assert.match(fake.writes.join(''), /код завершения: 0/);
 await terminal.run('echo second', { cwd: '/tmp' }); assert.equal(fake.terminals.length, 1); assert.ok(captured.join('').includes('Привет'));
});
test('terminal supports concurrent commands and Ctrl+C aborts all active execution', async () => {
 const fake = fakeVSCode(), controller = new AbortController();
 const terminal = new AgentTerminal(fake.sdk, { onStop: () => controller.abort(new Error('stopped via terminal')), execute: (_, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true })) });
 const running = terminal.run('long command', { cwd: '/tmp', signal: controller.signal });
 const overlap = terminal.run('overlap', { cwd: '/tmp', signal: controller.signal, sessionId: 'second' });
 assert.equal(terminal.running, 2);
 fake.terminals[0].options.pty.handleInput('\x03'); await Promise.all([assert.rejects(running, /stopped via terminal/), assert.rejects(overlap, /stopped via terminal/)]); assert.equal(terminal.running, 0);
});
test('closing terminal cancels task and next show creates a new terminal', async () => {
 const fake = fakeVSCode(); let stops = 0;
 const terminal = new AgentTerminal(fake.sdk, { onStop: () => stops++ });
 terminal.show(); fake.terminals[0].dispose(); assert.equal(stops, 1); terminal.show(); assert.equal(fake.terminals.length, 2);
});
test('already cancelled command does not create terminal or execute', async () => {
 const fake = fakeVSCode(), controller = new AbortController(); controller.abort(new Error('cancelled'));
 const terminal = new AgentTerminal(fake.sdk, { onStop() {}, execute: () => assert.fail('must not execute') });
 await assert.rejects(terminal.run('echo no', { signal: controller.signal }), /cancelled/); assert.equal(fake.terminals.length, 0);
});
