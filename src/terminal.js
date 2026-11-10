'use strict';
const { runCommand } = require('./process');

// A VS Code integrated terminal backed by our managed shell processes.
// Unlike sendText(), this retains reliable exit codes, bounded capture and tree cancellation.
class AgentTerminal {
  constructor(vscode, { onStop, onOutput = () => {}, execute = runCommand }) {
    this.vscode = vscode; this.onStop = onStop; this.onOutput = onOutput; this.execute = execute;
    this.session = undefined; this.running = 0;
  }
  show() {
    if (!this.session) {
      const write = new this.vscode.EventEmitter();
      const session = { write, opened: false, pending: '', closed: false };
      this.session = session;
      session.terminal = this.vscode.window.createTerminal({ name: 'PlugLLM · Agent', pty: {
        onDidWrite: write.event,
        open: () => {
          session.opened = true;
          write.fire('PlugLLM · команды агента\r\nCtrl+C или закрытие терминала останавливает задачу.\r\n');
          if (session.pending) { write.fire(session.pending); session.pending = ''; }
        },
        close: () => {
          session.closed = true; write.dispose();
          if (this.session === session) { this.session = undefined; this.onStop(); }
        },
        handleInput: data => { if (data.includes('\x03')) this.onStop(); }
      } });
    }
    this.session.terminal.show(true);
    return this.session;
  }
  write(session, text) {
    if (session.closed) return;
    const normalized = text.replace(/\r?\n/g, '\r\n');
    if (session.opened) session.write.fire(normalized);
    else session.pending = (session.pending + normalized).slice(-64000);
  }
  async run(command, options) {
    options.signal?.throwIfAborted();
    const session = this.show();
    this.running++;
    const tag = options.sessionId ? `[${options.sessionId.slice(0, 8)}] ` : '';
    this.write(session, `\n${tag}[${options.cwd}]\n$ ${command}\n`);
    this.onOutput(`\n$ ${command}\n`);
    try {
      const result = await this.execute(command, { ...options, onOutput: text => { this.write(session, tag + text); this.onOutput(tag + text); options.onOutput?.(text); } });
      this.write(session, `\n${tag}[${result.alive ? 'проверка запуска пройдена; процесс остановлен' : result.timedOut ? 'таймаут' : `код завершения: ${result.code ?? result.signal ?? 'неизвестен'}`}]\n`);
      return result;
    } catch (error) {
      this.write(session, `\n${tag}[${options.signal?.aborted ? 'остановлено' : `ошибка: ${error.message}`}]\n`);
      throw error;
    } finally { this.running--; }
  }
  dispose() {
    if (this.running) this.onStop();
    this.session?.terminal.dispose();
  }
}
module.exports = { AgentTerminal };
