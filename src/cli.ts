#!/usr/bin/env node
import { config, help, version } from './config.js';

async function main() {
  const args = process.argv.slice(2);
  const exportDoc = args.length === 1 && args[0] === 'openapi';
  let cfg;
  try {
    cfg = config(exportDoc ? [] : args);
  } catch {
    process.stderr.write('Invalid CLI options. See --help.\n');
    process.exitCode = 2;
    return;
  }
  if (cfg.help || cfg.version) {
    process.stdout.write((cfg.help ? help : version) + '\n');
    return;
  }
  if (Object.keys(process.env).some((k) => (k.endsWith('TRACE') || k === 'NODE_DEBUG') && process.env[k])) {
    process.stderr.write('Disable SDK and Node network tracing before starting the bridge.\n');
    process.exitCode = 2;
    return;
  }
  // SDK diagnostics can include signed request details. Only bridge-owned status is emitted.
  for (const method of ['log', 'info', 'debug', 'warn', 'error', 'trace'] as const)
    console[method] = () => {};
  if (exportDoc) {
    const { openapi } = await import('./openapi.js');
    process.stdout.write(JSON.stringify(openapi(), null, 2) + '\n');
    return;
  }
  const { service } = await import('./service.js');
  const dispatch = service(cfg);
  if (cfg.http) {
    const { listen } = await import('./http.js');
    const close = await listen(cfg, dispatch);
    let closing = false;
    const stop = async () => {
      if (closing) return;
      closing = true;
      const timer = setTimeout(() => process.exit(1), 30000).unref();
      await close();
      clearTimeout(timer);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } else {
    let stopping = false;
    const stop = () => {
      stopping = true;
      process.stdin.destroy();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const { stdio } = await import('./stdio.js');
    try {
      await stdio(dispatch);
    } catch (err) {
      if (!stopping) throw err;
    }
  }
}
main().catch(() => {
  process.stderr.write('Bridge stopped. Check transport configuration.\n');
  process.exitCode = 1;
});
