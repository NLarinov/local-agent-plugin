'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { parseChanges, validatePlan, editContent } = require('../src/protocol');
const good = { message: 'Готово', changes: [{ file: 'main.js', content: ['const x = 1;', ''] }], commands: [], canSolve: true };
const json = JSON.stringify(good);
for (const [name, raw] of [
 ['strict JSON', json], ['markdown fence', '```json\n' + json + '\n```'], ['prose wrapper', 'Ответ:\n' + json + '\nГотово'],
 ['literal newline', json.replace('Готово', 'Готово\nтеперь')], ['literal tab', json.replace('Готово', 'Готово\tтеперь')],
 ['invalid escape', json.replace('Готово', 'Готово\\q')], ['trailing comma object', json.slice(0, -1) + ',}'],
 ['trailing comma array', json.replace('"commands":[]', '"commands":["echo ok",]')],
 ['schema extraction', json.replace('{"message":', '{BROKEN HEADER "message":')], ['aggressive quote', json.replace('Готово"', 'Готово\\"')]
]) test('parser: ' + name, () => { const plan = parseChanges(raw); assert.equal(plan.canSolve, true); assert.equal(plan.changes[0].file, 'main.js'); });
test('rejects truncated, partial and wrongly typed plans', () => {
 for (const raw of ['garbage', '{"changes":[]}', json.slice(0, -20), '{"changes":[],"commands":[],"canSolve":"false"}', '{"changes":[{"file":"a","content":7}],"commands":[],"canSolve":true}']) assert.throws(() => parseChanges(raw));
});
test('does not execute code or silently lose malformed commands', () => {
 assert.throws(() => parseChanges('{"changes":[],"commands":[danger()],"canSolve":true}'));
 assert.throws(() => parseChanges('{"changes":[],"commands":["unterminated],"canSolve":true}'));
});
test('valid escaped source code is preserved byte for byte', () => {
 const lines = ['const s = "hello";', 'const re = /\\n/g;', 'const unicode = "Привет 🌍";', 'const win = "C:\\\\tmp";'];
 assert.deepEqual(parseChanges(JSON.stringify({ ...good, changes: [{ file: 'x', content: lines }] })).changes[0].content, lines);
});
test('rejects duplicate paths and mixed edit formats', () => {
 assert.throws(() => validatePlan({ ...good, changes: [...good.changes, ...good.changes] }));
 assert.throws(() => validatePlan({ ...good, changes: [{ file: 'x', content: [], deletions: [] }] }));
});
test('line edits use original inclusive coordinates and preserve CRLF', () => {
 const change = { file: 'a', deletions: [{ startLine: 2, endLine: 3 }], additions: [{ afterLine: 0, content: ['start'] }, { afterLine: 2, content: ['replacement'] }, { afterLine: 4, content: ['end'] }] };
 assert.equal(editContent('a\r\nb\r\nc\r\nd\r\n', change), 'start\r\na\r\nreplacement\r\nd\r\nend\r\n');
});
test('line edits reject invalid ranges and overlapping deletion', () => {
 assert.throws(() => editContent('a', { file: 'a', deletions: [{ startLine: 1, endLine: 2 }], additions: [] }));
 assert.throws(() => editContent('a', { file: 'a', deletions: [], additions: [{ afterLine: 2, content: ['b'] }] }));
 assert.throws(() => editContent('a', { file: 'a', deletions: [{ startLine: 1, endLine: 1 }, { startLine: 1, endLine: 1 }], additions: [] }));
});
test('empty/new/full file and trailing newline semantics', () => {
 assert.equal(editContent('old', { content: ['a', ''] }), 'a\n');
 assert.equal(editContent('', { file: 'a', deletions: [], additions: [{ afterLine: 0, content: ['x'] }] }), 'x');
 assert.equal(editContent('a\n', { file: 'a', deletions: [{ startLine: 1, endLine: 1 }], additions: [] }), '');
});
test('done is explicit boolean with backwards compatibility', () => {
 assert.equal(parseChanges(json).done, true);
 assert.equal(parseChanges(JSON.stringify({ ...good, done: false })).done, false);
 assert.throws(() => parseChanges(JSON.stringify({ ...good, done: 'false' })));
});
test('schema fallback does not silently discard malformed done', () => {
 assert.throws(() => parseChanges('{"message":"x","changes":[],"commands":[],"canSolve":true,"done":broken}'));
});
test('complete command-only JSON may omit empty changes, but malformed changes are never ignored', () => {
 const parsed = parseChanges('{"commands":["pwd"],"canSolve":true,"done":false}');
 assert.deepEqual(parsed.changes, []); assert.deepEqual(parsed.commands, ['pwd']); assert.equal(parsed.done, false);
 assert.throws(() => parseChanges('{"changes":broken,"commands":["pwd"],"canSolve":true}'));
 assert.throws(() => parseChanges('{"changes":"wrong","commands":["pwd"],"canSolve":true}'));
});
