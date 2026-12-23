import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'siebly-bridge-package-'));
function run(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', timeout: 180000 }).trim();
}
try {
  const [pack] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', dir], root));
  assert.ok(pack.files.some((f) => f.path === 'dist/cli.js'));
  assert.ok(
    pack.files.every(
      (f) => f.path.startsWith('dist/') || ['package.json', 'README.md', 'LICENSE'].includes(f.path),
    ),
  );
  const commit = run('git', ['rev-parse', 'HEAD'], root);
  const { connect } = await import('./client.mjs');
  for (const [label, source] of [
    ['tarball', join(dir, pack.filename)],
    ['git', 'git+' + pathToFileURL(root).href + '#' + commit],
  ]) {
    const cwd = join(dir, label);
    await mkdir(cwd);
    await writeFile(join(cwd, 'package.json'), '{"name":"package-test","private":true}');
    run('npm', ['install', '--no-fund', '--no-audit', source], cwd);
    const command = join(cwd, 'node_modules', '.bin', 'siebly-sdk-bridge');
    assert.match(run(command, ['--help'], cwd), /--max-notional-usd/);
    const doc = JSON.parse(run(command, ['openapi'], cwd));
    assert.equal(doc.openapi, '3.1.0');
    for (const mode of ['stdio', 'http']) {
      const session = await connect(mode, {
        command,
        prefix: [],
        env: {
          NODE_OPTIONS: '--import=' + new URL('../test/offline.mjs', import.meta.url).href,
        },
      });
      try {
        if (mode === 'stdio')
          assert.equal((await session.call('bridge.exchanges')).result.exchanges.length, 10);
        else {
          assert.equal((await (await session.http('/healthz')).json()).ok, true);
          assert.deepEqual(await (await session.http('/openapi.json')).json(), doc);
        }
      } finally {
        await session.close();
      }
    }
    console.log(label + ' OK (help, OpenAPI export, stdio discovery, HTTP health and schema)');
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
