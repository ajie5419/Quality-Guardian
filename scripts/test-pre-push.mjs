import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { collectPushChanges, runChecks } from './run-pre-push.mjs';

const exec = promisify(execFile);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const hook = join(root, 'node_modules/.bin/lefthook');
const zeros = '0'.repeat(40);

/** Real Git pushes plus Lefthook stdin forwarding; project checks are stubbed. */
async function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'qg-prepush-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = async (...args) => {
    const result = await exec(
      'git',
      ['-c', 'core.hooksPath=/dev/null', ...args],
      { cwd },
    );
    return result.stdout.trim();
  };
  await git('init', '--initial-branch=main');
  await git('config', 'user.name', 'Hook test');
  await git('config', 'user.email', 'hook-test@example.invalid');
  await git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(cwd, 'scripts'));
  mkdirSync(join(cwd, 'bin'));
  mkdirSync(join(cwd, 'apps/backend/modules/inspection'), { recursive: true });
  copyFileSync(join(root, 'lefthook.yml'), join(cwd, 'lefthook.yml'));
  for (const name of ['check-daily.mjs', 'run-pre-push.mjs']) {
    copyFileSync(join(root, 'scripts', name), join(cwd, 'scripts', name));
  }
  writeFileSync(join(cwd, 'README.md'), '# Original\n');
  writeFileSync(
    join(cwd, 'apps/backend/modules/inspection/foo.ts'),
    'export const value = 1;\n',
  );
  writeFileSync(
    join(cwd, 'bin/pnpm'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2).join(' ');
fs.appendFileSync('.git/checks.log', args + '\\n');
if (process.env.QG_FAIL_MATCH && args.includes(process.env.QG_FAIL_MATCH)) process.exit(1);
process.exit(0);
`,
  );
  chmodSync(join(cwd, 'bin/pnpm'), 0o755);
  await git('add', '.');
  await git('commit', '-m', 'test: baseline');
  const base = await git('rev-parse', 'HEAD');
  const commit = async () => {
    await git('add', '.');
    await git('commit', '-m', 'test: change');
    const head = await git('rev-parse', 'HEAD');
    return { head, input: `refs/heads/main ${head} refs/heads/main ${base}\n` };
  };
  return { cwd, base, commit, git };
}

function checkedCommands(cwd) {
  try {
    return readFileSync(join(cwd, '.git/checks.log'), 'utf8')
      .trim()
      .split('\n')
      .sort();
  } catch {
    return [];
  }
}

test('collects every pushed update, deletion and rename from real Git', async (t) => {
  await t.test('prose-only update yields no checks', async (subtest) => {
    const f = await fixture(subtest);
    writeFileSync(join(f.cwd, 'README.md'), '# Updated\n');
    const { input } = await f.commit();
    const result = collectPushChanges(input, f.cwd);
    assert.deepEqual(result.files, ['README.md']);
    assert.equal(result.uncertain, false);
  });

  await t.test('deletion keeps the owning app checks', async (subtest) => {
    const f = await fixture(subtest);
    rmSync(join(f.cwd, 'apps/backend/modules/inspection/foo.ts'));
    const { input } = await f.commit();
    const result = collectPushChanges(input, f.cwd);
    assert.equal(result.uncertain, false);
    assert.deepEqual(result.files, ['apps/backend/modules/inspection/foo.ts']);
  });

  await t.test('code renamed to prose reports both paths', async (subtest) => {
    const f = await fixture(subtest);
    renameSync(
      join(f.cwd, 'apps/backend/modules/inspection/foo.ts'),
      join(f.cwd, 'CHANGELOG.md'),
    );
    const { input } = await f.commit();
    const result = collectPushChanges(input, f.cwd);
    assert.deepEqual(result.files, [
      'CHANGELOG.md',
      'apps/backend/modules/inspection/foo.ts',
    ]);
  });

  await t.test(
    'every pushed ref contributes and local WIP is included',
    async (subtest) => {
      const f = await fixture(subtest);
      writeFileSync(
        join(f.cwd, 'apps/backend/modules/inspection/foo.ts'),
        'export const value = 2;\n',
      );
      const first = await f.commit();
      writeFileSync(
        join(f.cwd, 'apps/backend/modules/inspection/bar.ts'),
        'export const other = 1;\n',
      );
      const second = await f.commit();
      const combined = `${first.input}refs/heads/topic ${second.head} refs/heads/topic ${first.head}\n`;
      const result = collectPushChanges(combined, f.cwd);
      assert.deepEqual(result.files, [
        'apps/backend/modules/inspection/bar.ts',
        'apps/backend/modules/inspection/foo.ts',
      ]);
      writeFileSync(
        join(f.cwd, 'apps/backend/modules/inspection/local.ts'),
        'export const local = 1;\n',
      );
      assert.ok(
        collectPushChanges(second.input, f.cwd).files.includes(
          'apps/backend/modules/inspection/local.ts',
        ),
      );
    },
  );

  await t.test(
    'new branch uses the available main merge-base',
    async (subtest) => {
      const f = await fixture(subtest);
      await f.git('checkout', '-b', 'topic');
      writeFileSync(join(f.cwd, 'README.md'), '# Updated\n');
      const { head } = await f.commit();
      const result = collectPushChanges(
        `refs/heads/topic ${head} refs/heads/topic ${zeros}\n`,
        f.cwd,
      );
      assert.equal(result.uncertain, false);
      assert.deepEqual(result.files, ['README.md']);
    },
  );

  await t.test(
    'unknown base, non-HEAD and malformed input stay explicit',
    async (subtest) => {
      const f = await fixture(subtest);
      writeFileSync(join(f.cwd, 'README.md'), '# Updated\n');
      await f.commit();
      const head = await f.git('rev-parse', 'HEAD');
      const unavailableBase = collectPushChanges(
        `refs/heads/main ${head} refs/heads/main ${'f'.repeat(40)}\n`,
        f.cwd,
      );
      assert.equal(unavailableBase.uncertain, true);
      const missing = collectPushChanges(
        `refs/heads/main ${'f'.repeat(40)} refs/heads/main ${f.base}\n`,
        f.cwd,
      );
      assert.equal(missing.uncertain, true);

      const nonHead = collectPushChanges(
        `refs/heads/main ${f.base} refs/heads/main ${zeros}\n`,
        f.cwd,
      );
      assert.equal(nonHead.uncertain, true);

      const malformed = collectPushChanges('invalid\n', f.cwd);
      assert.equal(malformed.uncertain, true);
      assert.equal(collectPushChanges('', f.cwd).uncertain, true);

      const tag = collectPushChanges(
        `refs/tags/v1 ${f.base} refs/tags/v1 ${zeros}\n`,
        f.cwd,
      );
      assert.equal(tag.uncertain, true);
    },
  );
});

test('runChecks blocks a push whose full range is unproven', async (t) => {
  const f = await fixture(t);
  const originalError = console.error;
  const originalLog = console.log;
  console.error = () => {};
  console.log = () => {};
  try {
    assert.equal(runChecks('', { root: f.cwd }), 2);
    assert.deepEqual(checkedCommands(f.cwd), []);
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
});

test('real Lefthook forwards push input and the shared plan result', async (t) => {
  const backend = 'apps/backend/modules/inspection/foo.ts';
  const backendChecks = [
    '--dir apps/backend exec tsc --noEmit',
    'run check:qms-arch',
    'run check:docs-drift',
    `exec eslint ${backend}`,
    `exec prettier --check ${backend}`,
  ];
  for (const [name, change, failed, expected] of [
    [
      'prose',
      (cwd) => writeFileSync(join(cwd, 'README.md'), '# Updated\n'),
      '',
      ['exec prettier --check README.md'],
    ],
    [
      'code',
      (cwd) => writeFileSync(join(cwd, backend), 'export const value = 2;\n'),
      '',
      backendChecks,
    ],
    [
      'type failure',
      (cwd) => writeFileSync(join(cwd, backend), 'export const value = 2;\n'),
      'tsc',
      ['--dir apps/backend exec tsc --noEmit'],
    ],
  ]) {
    await t.test(name, async (subtest) => {
      const f = await fixture(subtest);
      change(f.cwd);
      const { input } = await f.commit();
      const child = execFile(
        hook,
        ['run', 'pre-push', '--no-auto-install', '--no-tty'],
        {
          cwd: f.cwd,
          env: {
            ...process.env,
            PATH: `${join(f.cwd, 'bin')}:${process.env.PATH}`,
            QG_FAIL_MATCH: failed,
            LEFTHOOK: '1',
            LEFTHOOK_EXCLUDE: '',
          },
          timeout: 20_000,
        },
      );
      child.stdin.end(input);
      const status = await new Promise((done) =>
        child.on('exit', (code) => done(code)),
      );
      assert.equal(status, failed ? 1 : 0);
      const log = checkedCommands(f.cwd);
      assert.deepEqual(log, [...expected].sort());
      assert.ok(log.every((line) => !line.startsWith('lint')));
      assert.ok(log.every((line) => !line.includes('check:type')));
    });
  }
});
