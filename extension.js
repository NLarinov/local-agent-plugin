'use strict';
const vscode = require('vscode');
const path = require('node:path');
const crypto = require('node:crypto');
const { runTask } = require('./src/agent');
const { chat, retrieve, baseUrl } = require('./src/transport');
const { AgentTerminal } = require('./src/terminal');
const { planChecks } = require('./src/validation');
const { collectContext, prepareChanges, assertUnchanged } = require('./src/workspace');

let provider;
const MAX_TASK_CHARS = 12000;
function cfg() {
  const settings = vscode.workspace.getConfiguration('plugllm');
  return Object.fromEntries(['serverUrl', 'model', 'temperature', 'maxIterations', 'buildCommand', 'verifyCommand', 'verifyGraceMs', 'commandTimeoutMs', 'requestTimeoutMs', 'autoApprove', 'contextMaxChars', 'contextFileChars', 'errorStack', 'ragEnabled', 'ragUrl', 'ragTopK'].map(key => [key, settings.get(key)]));
}
function abortable(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
function activate(context) {
  const output = vscode.window.createOutputChannel('PlugLLM');
  provider = new Provider(context, output);
  context.subscriptions.push(output, provider,
    vscode.window.registerWebviewViewProvider('plugllm.chat', provider),
    vscode.workspace.registerTextDocumentContentProvider('plugllm-diff', { provideTextDocumentContent: uri => provider.previews.get(uri.toString()) || '' }),
    vscode.commands.registerCommand('plugllm.open', () => vscode.commands.executeCommand('plugllm.chat.focus')),
    vscode.commands.registerCommand('plugllm.stop', () => provider.stop()),
    vscode.commands.registerCommand('plugllm.clear', () => provider.clear()),
    vscode.commands.registerCommand('plugllm.showTerminal', () => provider.terminal.show()),
    vscode.commands.registerCommand('plugllm.toggleAutonomous', () => provider.setAutonomous(!provider.autonomous)),
    vscode.commands.registerCommand('plugllm.setApiKey', async () => {
      const endpoint = baseUrl(cfg().serverUrl);
      const key = await vscode.window.showInputBox({ prompt: `API-ключ для ${endpoint}. Пустая строка удаляет ключ.`, password: true, ignoreFocusOut: true });
      if (key !== undefined) {
        if (key) await context.secrets.store(`apiKey:${endpoint}`, key);
        else await context.secrets.delete(`apiKey:${endpoint}`);
      }
    }),
    vscode.commands.registerCommand('plugllm.sendToAI', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) { vscode.window.showInformationMessage('Сначала выделите код в редакторе.'); return; }
      const text = editor.document.getText(editor.selection);
      if (text.length > MAX_TASK_CHARS) { vscode.window.showWarningMessage('Выделите не более 12 000 символов.'); return; }
      await vscode.commands.executeCommand('plugllm.chat.focus');
      await provider.ask(text, { review: true, active: editor.document.uri });
    })
  );
  return { provider }; // Also allows a host smoke test through extension.exports.
}
function deactivate() { provider?.dispose(); }

class Provider {
  constructor(context, output) {
    this.context = context; this.output = output; this.previews = new Map(); this.proposed = [];
    this.history = context.workspaceState.get('history', []);
    this.messages = context.workspaceState.get('messages', []);
    this.autonomous = context.workspaceState.get('autonomous', cfg().autoApprove);
    this.terminal = new AgentTerminal(vscode, { onStop: () => this.stop(), onOutput: text => this.output.append(text) });
    this.persistQueue = Promise.resolve(); this.serial = 0;
  }
  dispose() { this.stop(); this.terminal.dispose(); this.previews.clear(); }
  stop() { this.controller?.abort(new Error('Остановлено пользователем.')); }
  async setAutonomous(enabled) {
    if (this.controller) { vscode.window.showInformationMessage('Режим можно изменить после остановки задачи.'); return; }
    if (enabled && !vscode.workspace.isTrusted) { vscode.window.showWarningMessage('Автономный режим доступен в доверенном workspace.'); return; }
    this.autonomous = Boolean(enabled);
    await this.context.workspaceState.update('autonomous', this.autonomous);
    this.emit('status', this.autonomous ? 'Автономный режим включён для этого workspace: правки и команды выполняются без подтверждения.' : 'Режим подтверждений: правки и команды требуют разрешения.');
  }
  async clear() {
    if (this.controller) { vscode.window.showInformationMessage('Сначала остановите текущую задачу.'); return; }
    this.history = []; this.messages = []; this.previews.clear(); this.proposed = [];
    await this.persist(); this.refresh();
  }
  persist() {
    const history = this.history.slice(-80), messages = this.messages.slice(-120);
    this.persistQueue = this.persistQueue.catch(() => {}).then(async () => {
      await this.context.workspaceState.update('history', history);
      await this.context.workspaceState.update('messages', messages);
    });
    return this.persistQueue;
  }
  refresh() { this.view?.webview.postMessage({ type: 'state', messages: this.messages.slice(-120), busy: Boolean(this.controller), autonomous: this.autonomous, model: cfg().model, rag: cfg().ragEnabled, files: this.proposed.map(x => x.file) }); }
  emit(type, data) {
    if (type === 'plan') {
      this.messages.push({ role: 'assistant', text: data.message || 'План изменений', files: data.changes.map(x => x.file), commands: data.commands.map(c => typeof c === 'string' ? c : JSON.stringify(c)) });
    } else if (type === 'sources') {
      this.messages.push({ role: 'sources', text: data.length ? `RAGy: ${data.map(x => `${x.title}${typeof x.score === 'number' ? ` (${x.score.toFixed(3)})` : ''}`).join(', ')}` : 'RAGy: подходящих фрагментов нет.' });
    } else this.messages.push({ role: 'status', text: String(data) });
    this.messages = this.messages.slice(-120); this.refresh();
    void this.persist().catch(error => this.output.appendLine(`Ошибка сохранения: ${error.message}`));
  }
  resolveWebviewView(view) {
    this.view = view;
    this.webviewReady = false;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')] };
    view.webview.html = html(view.webview, this.context.extensionUri);
    const disposable = view.webview.onDidReceiveMessage(async msg => {
      try {
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'ready') { this.webviewReady = true; this.refresh(); }
        else if (msg.type === 'ask' && typeof msg.text === 'string') await this.ask(msg.text);
        else if (msg.type === 'stop') this.stop();
        else if (msg.type === 'clear') await this.clear();
        else if (msg.type === 'terminal') this.terminal.show();
        else if (msg.type === 'autonomous' && typeof msg.enabled === 'boolean') await this.setAutonomous(msg.enabled);
        else if (msg.type === 'settings') await vscode.commands.executeCommand('workbench.action.openSettings', 'plugllm');
        else if (msg.type === 'diff' && Number.isInteger(msg.index)) await this.showDiff(msg.index);
      } catch (error) { this.emit('status', error.message); }
    });
    view.onDidDispose(() => { disposable.dispose(); if (this.view === view) this.view = undefined; });
  }
  async showDiff(index) {
    const item = this.proposed[index];
    if (!item) return;
    const key = `${this.serial}/${index}/${encodeURIComponent(path.basename(item.file))}`;
    const left = vscode.Uri.parse(`plugllm-diff:/before/${key}`), right = vscode.Uri.parse(`plugllm-diff:/after/${key}`);
    this.previews.set(left.toString(), item.before ?? ''); this.previews.set(right.toString(), item.after);
    await vscode.commands.executeCommand('vscode.diff', left, right, `${item.file} · предложенные изменения`, { preview: true });
  }
  async ask(text, { review = false, active = vscode.window.activeTextEditor?.document.uri } = {}) {
    if (!review) text = text.trim();
    if (!text || text.length > MAX_TASK_CHARS) { this.emit('status', 'Введите задачу длиной до 12 000 символов.'); return; }
    if (review) text = `Review this code:\n${text}`;
    if (this.controller) { vscode.window.showInformationMessage('Задача уже выполняется. Нажмите Stop, чтобы прервать её.'); return; }
    if (!vscode.workspace.isTrusted) { vscode.window.showWarningMessage('Для изменения файлов нужен доверенный workspace.'); return; }
    const folders = vscode.workspace.workspaceFolders || [];
    if (!folders.length) { this.emit('status', 'Сначала откройте папку проекта в VS Code.'); return; }
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.messages.push({ role: 'user', text }); this.refresh();
    try {
      const folder = folders.length === 1 ? folders[0] : await abortable(vscode.window.showWorkspaceFolderPick({ placeHolder: 'Выберите проект для правок и команд' }), signal);
      signal.throwIfAborted();
      if (!folder) { this.emit('status', 'Папка не выбрана.'); return; }
      if (folder.uri.scheme !== 'file') throw new Error('Нужен локальный файловый workspace.');
      const root = folder.uri.fsPath, config = cfg();
      config.autoApprove = this.autonomous;
      config.apiKey = await this.context.secrets.get(`apiKey:${baseUrl(config.serverUrl)}`);
      signal.throwIfAborted();
      const activeFile = active?.scheme === 'file' ? path.relative(root, active.fsPath).split(path.sep).join('/') : undefined;
      const askApproval = async (prompt, detail, accept) => {
        signal.throwIfAborted();
        if (config.autoApprove) return true;
        const result = await abortable(vscode.window.showWarningMessage(`${prompt}\n${detail}`, { modal: false }, accept, 'Отклонить'), signal);
        signal.throwIfAborted(); return result === accept;
      };
      await runTask({ task: text, history: this.history, config, signal,
        send: (messages, s) => chat(config, messages, s), retrieve: (query, s) => retrieve(config, query, s),
        context: (s, priorityFiles, diagnosticText) => collectContext(root, { maxChars: Math.floor(config.contextMaxChars * 0.3), fileChars: config.contextFileChars, activeFile, priorityFiles, diagnosticText, signal: s }),
        getChecks: (files, s) => planChecks(root, files, config, s),
        prepare: changes => prepareChanges(root, changes),
        approveChanges: async changes => {
          this.proposed = changes; this.serial++; this.refresh();
          if (!config.autoApprove) await this.showDiff(0);
          signal.throwIfAborted();
          return askApproval(`Применить изменения в ${changes.length} файлах?`, `Папка: ${root}\n${changes.map(x => x.file).join('\n')}\nВсе diff доступны в панели PlugLLM.`, 'Применить');
        },
        apply: async (changes, s) => {
          s.throwIfAborted();
          await assertUnchanged(root, changes); s.throwIfAborted();
          const edit = new vscode.WorkspaceEdit();
          for (const change of changes) {
            const uri = vscode.Uri.file(change.target);
            const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
            if (open?.isDirty) throw new Error(`Есть несохранённые правки: ${change.file}. Сохраните файл и повторите задачу.`);
            if (change.before === null) edit.createFile(uri, { contents: Buffer.from(change.after), overwrite: false });
            else {
              const doc = open || await vscode.workspace.openTextDocument(uri); s.throwIfAborted();
              if (doc.isDirty || doc.getText() !== change.before) throw new Error(`Содержимое редактора изменилось: ${change.file}`);
              edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), change.after);
            }
          }
          await assertUnchanged(root, changes); s.throwIfAborted();
          if (!await vscode.workspace.applyEdit(edit)) throw new Error('VS Code не смог применить изменения.');
          // Finish saving an already applied edit even if Stop is clicked during applyEdit.
          for (const change of changes) {
            const doc = vscode.workspace.textDocuments.find(d => d.uri.fsPath === change.target);
            if (doc?.isDirty && !await doc.save()) throw new Error(`Не удалось сохранить ${change.file}`);
          }
          this.proposed = []; this.refresh();
        },
        approveCommand: (command, verify) => askApproval(verify ? 'Разрешить проверку запуска?' : 'Разрешить команду?', `Папка: ${root}\n${command}`, 'Выполнить'),
        run: (command, opts) => this.terminal.run(command, { cwd: root, signal: opts.signal, executable: opts.executable, args: opts.args, env: opts.env, timeoutMs: opts.timeoutMs ?? config.commandTimeoutMs, sessionId: opts.sessionId, onOutput: opts.onOutput, verifyGraceMs: opts.verify ? config.verifyGraceMs : 0 }),
        emit: (type, data) => this.emit(type, data),
        save: async history => { this.history = history; await this.persist(); }
      });
    } catch (error) {
      const message = signal.aborted ? 'Остановлено. Уже применённые файлы сохранены; дальнейших действий нет.' : `Ошибка: ${error.message}`;
      this.emit('status', message);
      this.history.push({ role: 'user', content: `Host stopped: ${message}` });
    } finally {
      this.controller = undefined; this.proposed = []; this.refresh(); await this.persist();
    }
  }
}
function html(webview, extensionUri) {
  const nonce = crypto.randomBytes(24).toString('base64');
  const asset = name => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', name));
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${asset('style.css')}"><title>PlugLLM</title></head><body>
<header><div class="brand"><span class="mark">P<span>↗</span></span><div><strong>PlugLLM</strong><small>CODE · BUILD · REFINE</small></div></div><button id="settings" class="quiet" title="Настройки">⚙</button></header>
<div class="connection"><span class="dot"></span><span id="model">Локальная модель</span><span id="rag">RAG OFF</span></div>
<div class="tools"><button id="terminal" class="quiet">Терминал ↗</button><label class="mode"><input type="checkbox" id="autonomous"> Автономно</label></div>
<main id="messages" aria-live="polite"><section id="welcome"><span class="eyebrow">ИЗ ЗАДАЧИ — В РАБОЧИЙ КОД</span><h1>Что создадим?</h1><p>Опишите задачу. Я подготовлю изменения, покажу diff и проверю результат сборкой.</p><button class="suggestion" data-prompt="Создай простой HTTP-сервер на Node.js без зависимостей и тест для него.">Создать HTTP-сервер <span>↗</span></button><button class="suggestion" data-prompt="Изучи проект и объясни его архитектуру. Пока не меняй файлы.">Разобраться в проекте <span>↗</span></button><div class="steps"><span>01 Контекст</span><span>02 Изменения</span><span>03 Проверка</span></div></section></main>
<section id="diffs" aria-label="Предпросмотр файлов"></section>
<footer><form id="form"><label for="prompt">Задача для агента</label><textarea id="prompt" rows="4" maxlength="12000" placeholder="Например: исправь ошибки сборки…"></textarea><div class="actions"><button type="button" id="clear" class="quiet">Очистить</button><span id="status">Готов к работе</span><button type="button" id="stop" hidden>■ Стоп</button><button type="submit" id="send">Отправить ↑</button></div></form><p class="hint"><span id="modeHint">Правки и команды — после подтверждения.</span><br>Enter — отправить · Shift+Enter — новая строка</p></footer><script nonce="${nonce}" src="${asset('main.js')}"></script></body></html>`;
}
module.exports = { activate, deactivate };
