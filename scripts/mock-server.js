'use strict';
const http = require('node:http');
function createMockServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/search') { res.end(JSON.stringify({ results: [{ title: 'Agent loop', text: 'Исправь ошибку сборки и повтори проверку.', score: 0.9 }] })); return; }
      if (req.url !== '/v1/chat/completions') { res.writeHead(404); res.end('{}'); return; }
      let payload;
      try { payload = JSON.parse(body); } catch { res.writeHead(400); res.end('{}'); return; }
      requests.push(payload);
      const fixing = payload.messages.some(x => x.content.includes('Command failed:'));
      const plan = { message: fixing ? 'Исправляю синтаксическую ошибку после сборки.' : 'Демонстрация: сначала создаю файл с ошибкой, чтобы показать обратную связь.',
        changes: [{ file: 'src/hello.js', content: fixing ? ['console.log("Hello from PlugLLM + RAGy");', ''] : ['console.log("broken";', ''] }], commands: [], canSolve: true };
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(plan) } }] }));
    });
  });
  return { server, requests };
}
if (require.main === module) {
  const { server } = createMockServer();
  server.listen(8765, '127.0.0.1', () => console.log('Demo mock API + RAG: http://127.0.0.1:8765 (это тестовый сервер, не LLM)'));
}
module.exports = { createMockServer };
