'use strict';
const http = require('node:http');
const https = require('node:https');

function baseUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Нужен HTTP(S) URL без логина, пароля, query и hash.');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  if (!url.pathname || url.pathname === '/') url.pathname = '/v1';
  return url.toString().replace(/\/$/, '');
}

function requestJSON(url, { body, signal, timeoutMs = 180000, apiKey = '' } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return reject(new Error('Неверный URL сервера.'));
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = { Accept: 'application/json' };
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const req = (target.protocol === 'https:' ? https : http).request(target, { method: payload ? 'POST' : 'GET', headers, signal }, res => {
      let size = 0, chunks = [];
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 4_000_000) { req.destroy(new Error('Ответ сервера превышает 4 MB.')); return; }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const error = new Error(`HTTP ${res.statusCode}: ${text.slice(0, 1500)}`);
          error.status = res.statusCode; reject(error); return;
        }
        try { resolve(JSON.parse(text)); } catch { reject(new Error('Сервер вернул не JSON.')); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Таймаут запроса к модели/серверу.')), timeoutMs);
    req.once('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end(payload);
  });
}

async function chat(config, messages, signal) {
  const data = await requestJSON(`${baseUrl(config.serverUrl)}/chat/completions`, {
    signal, timeoutMs: config.requestTimeoutMs, apiKey: config.apiKey,
    body: { model: config.model, messages, temperature: config.temperature, stream: false }
  });
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('Сервер вернул пустой choices[0].message.content.');
  return content;
}

async function retrieve(config, query, signal) {
  if (!config.ragEnabled) return [];
  const endpoint = new URL(config.ragUrl);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('Неверный URL RAGy.');
  const data = await requestJSON(`${config.ragUrl.replace(/\/+$/, '')}/search`, {
    body: { query: query.slice(0, 4000), k: config.ragTopK }, signal, timeoutMs: config.requestTimeoutMs
  });
  if (!Array.isArray(data.results)) throw new Error('RAGy /search не вернул results[].');
  return data.results.slice(0, config.ragTopK).map(item => ({ title: String(item.title || ''), text: String(item.text || '').slice(0, 3000), url: String(item.url || ''), score: item.score }));
}
module.exports = { baseUrl, requestJSON, chat, retrieve };
