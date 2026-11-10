'use strict';
const { randomUUID } = require('node:crypto');

// Task-scoped jobs. The process runner still owns timeouts and process-tree cleanup.
class CommandSessions {
  constructor(run, signal, { timeoutMs = 120000, maxRunning = 4 } = {}) {
    this.run = run; this.signal = signal; this.timeoutMs = timeoutMs;
    this.maxRunning = maxRunning; this.jobs = new Map(); this.closed = false;
  }
  active() { return [...this.jobs.values()].filter(job => job.state === 'running'); }
  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Неизвестная сессия: ${id}. Используй sessionId из результата start.`);
    return job;
  }
  snapshot(job, consume = false) {
    const start = Math.max(job.readOffset, job.total - job.output.length);
    const output = job.output.slice(start - (job.total - job.output.length));
    const result = { sessionId: job.id, command: job.command, state: job.state,
      elapsedMs: Date.now() - job.started, timeoutMs: job.timeoutMs,
      ...job.result, output: output.slice(-6000), truncated: output.length > 6000 || job.readOffset < job.total - job.output.length };
    if (consume) job.readOffset = job.total;
    return result;
  }
  summary() {
    return [...this.jobs.values()].filter(job => job.state === 'running' || !job.reported)
      .map(job => ({ sessionId: job.id, command: job.command.slice(0, 300), state: job.state,
        elapsedMs: Date.now() - job.started, timeoutMs: job.timeoutMs, output: job.output.slice(-1000) }));
  }
  async start(command, { yieldMs = 1000, timeoutMs = this.timeoutMs } = {}) {
    this.signal?.throwIfAborted();
    if (this.closed) throw new Error('Сессии задачи закрыты.');
    if (this.active().length >= this.maxRunning) throw new Error(`Одновременно можно выполнять не более ${this.maxRunning} фоновых команд. Сначала дождись или останови одну из них.`);
    if (this.jobs.size >= 100) throw new Error('Достигнут лимит 100 сессий на задачу.');
    const controller = new AbortController();
    const job = { id: randomUUID(), command, timeoutMs, controller, state: 'running', output: '', total: 0, readOffset: 0, started: Date.now(), reported: false };
    this.jobs.set(job.id, job);
    const abort = () => controller.abort(this.signal.reason);
    this.signal?.addEventListener('abort', abort, { once: true });
    if (this.signal?.aborted) abort();
    const append = text => { job.total += text.length; job.output = (job.output + text).slice(-64000); };
    job.promise = Promise.resolve().then(() => this.run(command, { signal: controller.signal, timeoutMs, sessionId: job.id, onOutput: append }))
      .then(result => {
        if (!job.total && result.output) append(result.output);
        job.result = { ...result }; delete job.result.output;
        job.state = result.timedOut ? 'timed-out' : result.ok ? 'completed' : 'failed';
      }, error => {
        job.state = controller.signal.aborted ? 'stopped' : 'failed';
        job.result = { ok: false, code: null, error: error.message };
        append(`\n${error.message}`);
      }).finally(() => this.signal?.removeEventListener('abort', abort));
    return this.wait(job.id, yieldMs);
  }
  async wait(id, waitMs = 1000) {
    this.signal?.throwIfAborted();
    const job = this.get(id);
    if (job.state === 'running' && waitMs > 0) {
      let timer, abort;
      try {
        await Promise.race([job.promise, new Promise((resolve, reject) => {
          timer = setTimeout(resolve, waitMs);
          abort = () => reject(this.signal.reason);
          this.signal?.addEventListener('abort', abort, { once: true });
          if (this.signal?.aborted) abort();
        })]);
      } finally { clearTimeout(timer); this.signal?.removeEventListener('abort', abort); }
    }
    this.signal?.throwIfAborted();
    return this.snapshot(job, true);
  }
  async stop(id) {
    const job = this.get(id);
    if (job.state === 'running') job.controller.abort(new Error('Процесс остановлен агентом.'));
    await job.promise;
    return this.snapshot(job, true);
  }
  completed() {
    return [...this.jobs.values()].filter(job => job.state !== 'running' && !job.reported).map(job => {
      job.reported = true;
      return { ...this.snapshot(job), output: job.output.slice(-6000) };
    });
  }
  async dispose() {
    this.closed = true;
    for (const job of this.active()) job.controller.abort(new Error('Задача завершена; фоновый процесс остановлен.'));
    await Promise.all([...this.jobs.values()].map(job => job.promise));
  }
}
module.exports = { CommandSessions };
