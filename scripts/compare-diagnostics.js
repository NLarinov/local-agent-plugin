'use strict';
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { runCommand, extractErrors } = require('../src/process');
(async () => {
 const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugllm-diagnostics-'));
 try {
  await fs.writeFile(path.join(root, 'server.py'), 'def ask(query):\n    return missing_handler(query)\n\nask("hello")\n');
  const result = await runCommand('python3 server.py', { cwd: root });
  if (result.ok || !result.output.includes('NameError')) throw new Error('Expected a real Python traceback; ensure python3 is installed.');
  const generic = result.output.split('\n').filter(line => /error|failed|missing/i.test(line) && !/A complete log/.test(line)).slice(-3).join('\n');
  console.log(JSON.stringify({ source: result.output, exitCode: result.code, beforeGeneric: generic, afterPython: extractErrors(result.output, 'python') }, null, 2));
 } finally { await fs.rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
