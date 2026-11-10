'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), http = require('node:http');
const { baseUrl, chat, requestJSON, retrieve } = require('../src/transport');
async function server(t, handler) { const app = http.createServer(handler); await new Promise(resolve => app.listen(0, '127.0.0.1', resolve)); t.after(() => { app.closeAllConnections(); app.close(); }); return `http://127.0.0.1:${app.address().port}`; }
test('URL normalization preserves custom prefixes', () => {
 assert.equal(baseUrl('http://localhost:11434'), 'http://localhost:11434/v1'); assert.equal(baseUrl('http://localhost/api/v1/'), 'http://localhost/api/v1'); assert.equal(baseUrl('http://localhost/v1/chat/completions'), 'http://localhost/v1');
 assert.throws(() => baseUrl('file:///tmp')); assert.throws(() => baseUrl('https://user:password@example.com'));
});
test('real HTTP chat sends model, temperature and messages', async t => {
 let payload; const url = await server(t, (req, res) => { let text = ''; req.on('data', x => text += x); req.on('end', () => { payload = JSON.parse(text); assert.equal(req.url, '/v1/chat/completions'); res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })); }); });
 assert.equal(await chat({ serverUrl: url, model: 'local', temperature: 0.6 }, [{ role: 'user', content: 'hello' }]), 'ok'); assert.equal(payload.temperature, 0.6); assert.equal(payload.stream, false); assert.equal(payload.model, 'local');
});
test('HTTP errors and timeout reject without hanging', async t => {
 const bad = await server(t, (_, res) => { res.writeHead(400); res.end('context length exceeded'); }); await assert.rejects(requestJSON(bad), /HTTP 400.*context/);
 const slow = await server(t, () => {}); await assert.rejects(requestJSON(slow, { timeoutMs: 40 }), /Таймаут/);
});
test('Stop destroys HTTP request', async t => { const controller = new AbortController(); const url = await server(t, () => controller.abort()); await assert.rejects(requestJSON(url, { signal: controller.signal }), { name: 'AbortError' }); });
test('RAGy /search contract does not forward model API key', async t => {
 const url = await server(t, (req, res) => { assert.equal(req.url, '/search'); assert.equal(req.headers.authorization, undefined); res.end(JSON.stringify({ results: [{ title: 'Doc', text: 'Passage', score: 0.8 }] })); });
 assert.equal((await retrieve({ ragEnabled: true, ragUrl: url, ragTopK: 3, apiKey: 'not-for-rag' }, 'task'))[0].title, 'Doc');
});
