'use strict';
const vscode = acquireVsCodeApi();
const el = id => document.getElementById(id);
let busy = false;
const saved = vscode.getState();
el('prompt').value = saved?.draft || '';
function submit() {
  const text = el('prompt').value.trim();
  if (!text || busy) return;
  vscode.postMessage({ type: 'ask', text }); el('prompt').value = ''; vscode.setState({ draft: '' });
}
el('form').addEventListener('submit', event => { event.preventDefault(); submit(); });
el('prompt').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); } });
el('prompt').addEventListener('input', () => vscode.setState({ draft: el('prompt').value }));
for (const type of ['stop', 'clear', 'settings', 'terminal']) el(type).addEventListener('click', () => vscode.postMessage({ type }));
el('autonomous').addEventListener('change', () => vscode.postMessage({ type: 'autonomous', enabled: el('autonomous').checked }));
document.querySelectorAll('[data-prompt]').forEach(button => button.addEventListener('click', () => { el('prompt').value = button.dataset.prompt; el('prompt').focus(); }));
const welcome = el('welcome');
window.addEventListener('message', ({ data }) => {
  if (data.type !== 'state') return;
  busy = data.busy; el('send').disabled = busy; el('stop').hidden = !busy; el('clear').disabled = busy;
  el('autonomous').checked = Boolean(data.autonomous); el('autonomous').disabled = busy;
  el('modeHint').textContent = data.autonomous ? 'Автономно: правки и команды без подтверждения. Стоп — прервать.' : 'Правки и команды — после подтверждения.';
  el('status').textContent = busy ? 'В работе…' : 'Готов к работе';
  el('model').textContent = data.model; el('rag').textContent = data.rag ? 'RAG ON' : 'RAG OFF';
  const list = el('messages'), atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.replaceChildren();
  if (!data.messages.length) list.append(welcome);
  for (const message of data.messages) {
    const article = document.createElement('article'); article.className = message.role;
    const label = document.createElement('small'); label.textContent = { user: 'ВЫ', assistant: 'PLUGLLM', sources: 'БАЗА ЗНАНИЙ', status: 'ХОД РАБОТЫ' }[message.role] || 'PLUGLLM';
    const body = document.createElement('p'); body.textContent = message.text; article.append(label, body);
    for (const file of message.files || []) { const line = document.createElement('div'); line.className = 'file'; line.textContent = '↳ ' + file; article.append(line); }
    for (const command of message.commands || []) { const code = document.createElement('pre'); code.textContent = '$ ' + command; article.append(code); }
    list.append(article);
  }
  if (atBottom) list.scrollTop = list.scrollHeight;
  el('diffs').replaceChildren();
  for (const [index, file] of (data.files || []).entries()) {
    const button = document.createElement('button'); button.textContent = 'Посмотреть diff: ' + file;
    button.addEventListener('click', () => vscode.postMessage({ type: 'diff', index })); el('diffs').append(button);
  }
});
vscode.postMessage({ type: 'ready' });
