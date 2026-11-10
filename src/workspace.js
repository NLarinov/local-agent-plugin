'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { editContent } = require('./protocol');

const SKIP = new Set(['.git', '.hg', '.svn', '.venv', 'venv', 'node_modules', '__pycache__', '.next', 'dist', 'build', 'coverage', '.idea', '.vscode', '.aws', '.ssh', '.codex', '.agents', '.tools']);
function allowed(name) {
  const parts = name.replace(/\\/g, '/').split('/');
  return !parts.some(p => SKIP.has(p) || /^\.env(?:\.|$)/i.test(p) || /(?:secret|credential|password|token|private[-_]?key)/i.test(p) || /\.(?:pem|key|p12|pfx|vsix|npz|zip|png|jpe?g|gif|pdf|lock)$/i.test(p));
}
async function safePath(root, relative) {
  if (typeof relative !== 'string' || relative.includes('\0') || relative.includes('\\') || path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative) || relative.split('/').some(p => !p || p === '.' || p === '..') || !allowed(relative)) {
    throw new Error(`Недопустимый путь: ${relative}`);
  }
  const realRoot = await fs.realpath(root);
  const target = path.resolve(realRoot, relative);
  let cursor = realRoot;
  const parts = relative.split('/');
  for (let i = 0; i < parts.length; i++) {
    cursor = path.join(cursor, parts[i]);
    try {
      const stat = await fs.lstat(cursor);
      if (stat.isSymbolicLink() || stat.nlink > 1 && stat.isFile()) throw new Error(`Ссылки не поддерживаются: ${relative}`);
      if (i < parts.length - 1 && !stat.isDirectory()) throw new Error(`Родитель не является папкой: ${relative}`);
      if (i === parts.length - 1 && !stat.isFile()) throw new Error(`Не обычный файл: ${relative}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return target;
}
async function readText(target) {
  try {
    const stat = await fs.stat(target);
    if (stat.size > 300_000) throw new Error('Файл больше 300 KB — автоматическая правка запрещена.');
    const bytes = await fs.readFile(target);
    if (bytes.includes(0)) throw new Error('Двоичный файл не поддерживается.');
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error('Поддерживаются только UTF-8 файлы.');
    return text;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function prepareChanges(root, changes) {
  const prepared = [];
  for (const change of changes) {
    const target = await safePath(root, change.file);
    const before = await readText(target);
    if (before === null && !('content' in change)) throw new Error(`Line edits требуют существующего файла: ${change.file}`);
    const after = editContent(before ?? '', change);
    if (Buffer.byteLength(after) > 300_000) throw new Error('Новый файл больше 300 KB.');
    prepared.push({ file: change.file, target, before, after });
  }
  return prepared;
}
async function assertUnchanged(root, changes) {
  for (const change of changes) {
    const target = await safePath(root, change.file);
    if (target !== change.target || await readText(target) !== change.before) throw new Error(`Файл изменился после предпросмотра: ${change.file}. Запустите задачу заново.`);
  }
}
async function collectContext(root, { maxChars = 10000, fileChars = 4000, activeFile, priorityFiles = [], diagnosticText = '', signal } = {}) {
  const files = [];
  let visited = 0;
  async function walk(dir, prefix = '') {
    signal?.throwIfAborted();
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++visited > 1500 || files.length >= 300) return;
      const relative = prefix + entry.name;
      if (!allowed(relative) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), relative + '/');
      else if (entry.isFile()) files.push(relative);
    }
  }
  await walk(root);
  // Generated dependency metadata must not crowd source/tests out of the prompt.
  const generated = name => /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/.test(name);
  const diagnosticFile = name => diagnosticText.includes(name);
  files.sort((a, b) => Number(diagnosticFile(b)) - Number(diagnosticFile(a)) || Number(priorityFiles.includes(b)) - Number(priorityFiles.includes(a)) || Number(b === activeFile) - Number(a === activeFile) || Number(/(?:README|package.json|pyproject.toml|server.py|extension.js)$/.test(b)) - Number(/(?:README|package.json|pyproject.toml|server.py|extension.js)$/.test(a)));
  let context = `Workspace files (bounded list):\n${files.join('\n')}\n`;
  context = context.slice(0, Math.floor(maxChars / 3));
  for (const file of files) {
    signal?.throwIfAborted();
    if (generated(file)) continue;
    const room = maxChars - context.length - file.length - 100;
    if (room < 200) break;
    try {
      const text = await readText(await safePath(root, file));
      if (text === null) continue;
      const limit = Math.min(fileChars, room);
      const excerpt = text.slice(0, limit);
      context += `\nFILE ${file}${excerpt.length < text.length ? ' [TRUNCATED; use line edits only]' : ''}\n${excerpt}\nEND FILE\n`;
    } catch { /* Skip unreadable, binary and protected files. */ }
  }
  return context;
}
module.exports = { allowed, safePath, readText, prepareChanges, assertUnchanged, collectContext };
