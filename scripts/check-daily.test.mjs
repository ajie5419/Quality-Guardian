import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  changedFiles,
  computeGitSnapshot,
  executeChecks,
  planChecks,
} from './check-daily.mjs';

const script = path.resolve('scripts/check-daily.mjs');

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'qgs-daily-'));
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '/dev/null');
  const write = (file, contents = 'fixture') => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), contents);
  };
  const writeExec = (file, contents) => {
    write(file, contents);
    chmodSync(path.join(root, file), 0o755);
  };
  return { root, git, write, writeExec };
}

const pnpmStub = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2).join(' ');
fs.appendFileSync('.git/checks.log', args + '\\n');
if (process.env.QG_STDOUT) console.log(process.env.QG_STDOUT);
if (process.env.QG_STDERR) console.error(process.env.QG_STDERR);
const fail = process.env.QG_FAIL_MATCH;
if (fail && args.includes(fail)) process.exit(1);
process.exit(Number(process.env.QG_EXIT || 0));
`;

function runCli(root, args = [], env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
      ...env,
    },
  });
}

it('plans only formatting for prose without repository-wide gates', () => {
  const { root, write } = fixture();
  try {
    write('docs/testing.md');
    write('README.md');
    const plan = planChecks(['docs/testing.md', 'README.md'], root);
    expect(plan.kinds).toEqual(['文档']);
    expect(
      plan.commands.every((command) =>
        command.startsWith('pnpm exec prettier --check'),
      ),
    ).toBe(true);
    const joined = plan.commands.join('\n');
    expect(joined).not.toMatch(/eslint|check:type|pnpm lint/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('runs docs-drift only for state, map and documented facts', () => {
  const { root, write } = fixture();
  try {
    write('PROJECT_STATE.md', '- 版本: 1\n');
    write('code_map.md');
    const checksOnly = (files) =>
      planChecks(files, root).commands.filter(
        (command) => !command.startsWith('pnpm exec prettier'),
      );
    for (const statement of [
      ['PROJECT_STATE.md'],
      ['code_map.md'],
      ['scripts/check-docs-drift.sh'],
    ]) {
      expect(checksOnly(statement)).toEqual(['pnpm run check:docs-drift']);
    }
    expect(
      checksOnly(['apps/backend/modules/inspection/example.ts']),
    ).toContain('pnpm run check:docs-drift');
    expect(planChecks(['PROJECT_STATE.md'], root).notes.join('\n')).toContain(
      'pnpm run docs:sync',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('advises on prose changes without executing checks or sync', () => {
  const { root, git, write, writeExec } = fixture();
  try {
    write('README.md');
    write(
      'scripts/check-docs-drift.sh',
      "echo 'UNEXPECTED_CHECK_EXECUTION'; exit 1",
    );
    write(
      'scripts/sync-project-state.sh',
      "echo 'UNEXPECTED_SYNC_EXECUTION'; exit 1",
    );
    writeExec('bin/pnpm', pnpmStub);
    git('add', '.');
    git('commit', '--quiet', '-m', 'fixture');
    write('docs/testing.md', '# Notes\n');
    const result = runCli(root, ['--base', 'HEAD']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('pnpm exec prettier --check');
    expect(result.stdout).not.toContain('check:docs-drift');
    const executed = runCli(root, ['--base', 'HEAD', '--run']);
    expect(executed.status).toBe(0);
    expect(executed.stdout).not.toContain('UNEXPECTED_CHECK_EXECUTION');
    expect(executed.stdout).not.toContain('UNEXPECTED_SYNC_EXECUTION');
    expect(
      readFileSync(path.join(root, '.git/checks.log'), 'utf8').trim(),
    ).toBe('exec prettier --check docs/testing.md');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('backend selects local typecheck, lint and sibling tests', () => {
  const { root, write } = fixture();
  try {
    const source = 'apps/backend/modules/inspection/example.service.ts';
    write(source);
    write(source.replace('.ts', '.test.ts'));
    const plan = planChecks([source], root);
    expect(
      plan.commands.includes('pnpm --dir apps/backend exec tsc --noEmit'),
    ).toBeTruthy();
    expect(
      plan.commands.some((command) => command.startsWith('pnpm exec eslint')),
    ).toBeTruthy();
    expect(
      plan.commands.some((command) =>
        command.includes('example.service.test.ts'),
      ),
    ).toBeTruthy();
    expect(plan.commands).not.toContain('pnpm lint');
    expect(plan.commands).not.toContain('pnpm run check:type');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('frontend styles retain format and style checks with runtime advice', () => {
  const { root, write } = fixture();
  try {
    const source = "apps/web-antd/src/views/qms/a'b.scss";
    write(source);
    const plan = planChecks([source], root);
    expect(
      plan.commands.includes('pnpm --filter @qgs/web-antd run typecheck'),
    ).toBeTruthy();
    expect(
      plan.commands.some((command) =>
        command.startsWith('pnpm exec stylelint'),
      ),
    ).toBeTruthy();
    expect(
      plan.commands.some((command) => command.startsWith('pnpm exec prettier')),
    ).toBeTruthy();
    expect(
      plan.commands.some((command) => command.includes(String.raw`'\''`)),
    ).toBeTruthy();
    expect(plan.notes.join('\n')).toMatch(/静态检查通过不等于运行验收/u);
    expect(
      planChecks(['apps/weapp/src/pages/home.vue'], root).notes.join('\n'),
    ).toMatch(/typecheck.*跳过/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('classifies owning app before generic config and reports unknown scope', () => {
  const { root, write } = fixture();
  try {
    write('apps/backend/package.json', '{"name":"fixture"}');
    write('apps/web-antd/vite.config.mts');
    const declaredChecks = (files) =>
      planChecks(files, root).commands.filter(
        (command) =>
          !command.startsWith('pnpm exec') &&
          !command.startsWith('node --check'),
      );
    expect(declaredChecks(['apps/backend/package.json'])).toEqual([
      'pnpm --dir apps/backend exec tsc --noEmit',
      'pnpm run check:qms-arch',
    ]);
    expect(declaredChecks(['apps/web-antd/vite.config.mts'])).toEqual([
      'pnpm --filter @qgs/web-antd run typecheck',
    ]);
    expect(
      planChecks(['apps/web-antd/vite.config.mts'], root).commands,
    ).toContain(`pnpm exec eslint 'apps/web-antd/vite.config.mts'`);
    const e2e = planChecks(['apps/web-antd/e2e/quality-loss.spec.ts'], root);
    expect(
      e2e.commands.some((command) => command.startsWith('rtk vitest')),
    ).toBe(false);
    expect(
      e2e.commands.some((command) => command.includes('run typecheck')),
    ).toBe(false);
    expect(e2e.notes.join('\n')).toContain(
      'QGS_E2E_SCOPE=quality-loss pnpm test:e2e',
    );
    const unknown = planChecks(['.gitignore'], root);
    expect(unknown.kinds).toEqual(['未知']);
    expect(unknown.commands).toEqual([]);
    expect(unknown.notes.join('\n')).toContain('无法归类');
    const uncertain = planChecks([], root, { uncertain: true });
    expect(uncertain.commands).toEqual([]);
    expect(uncertain.notes.join('\n')).toContain('不回退到全量');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('scopes shared packages to their direct consumers without a global lint', () => {
  const { root, write } = fixture();
  try {
    write('packages/qgs-shared/src/index.ts', 'export {};');
    const plan = planChecks(['packages/qgs-shared/src/index.ts'], root);
    expect(plan.kinds).toEqual(['共享包']);
    const checks = plan.commands.filter(
      (command) =>
        !command.startsWith('pnpm exec') && !command.startsWith('node --check'),
    );
    expect(checks).toEqual([
      'pnpm --dir apps/backend exec tsc --noEmit',
      'pnpm --filter @qgs/web-antd run typecheck',
    ]);
    expect(plan.commands).not.toContain('pnpm run check:type');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('targeted test recommendations for core chains', () => {
  it.each([
    'apps/backend/modules/inspection/non-conformance-ARCHITECTURE.md',
    'packages/qgs-shared/src/rbac-login.md',
  ])('does not infer business checks from prose: %s', (file) => {
    const plan = planChecks([file]);
    expect(plan.kinds).toEqual(['文档']);
    expect(
      plan.commands.some((command) =>
        /vitest|tsc|check:qms-arch|check:docs-drift/u.test(command),
      ),
    ).toBe(false);
  });

  it.each([
    'packages/qgs-shared/src/domain-modules/qms/system-auth.ts',
    'apps/web-antd/src/api/system/login-log.ts',
    'apps/web-antd/src/api/core/auth.ts',
  ])('retains auth recommendations beyond backend: %s', (file) => {
    expect(planChecks([file]).commands.join('\n')).toContain('3.auth.test.ts');
  });

  it('retains shared scope tests and frontend inspection reminders', () => {
    expect(
      planChecks([
        'packages/qgs-shared/src/domain-modules/qms/rbac-config.ts',
      ]).commands.join('\n'),
    ).toContain('rbac-authorize.service.test.ts');
    expect(
      planChecks([
        'apps/web-antd/src/api/qms/inspection-request.ts',
      ]).notes.join('\n'),
    ).toContain('核心报检-检验-NC');
  });

  it('recommends auth and token test suites when auth files change', () => {
    const plan = planChecks(['apps/backend/middleware/3.auth.ts']);
    expect(
      plan.commands.some(
        (cmd) =>
          cmd.includes('3.auth.test.ts') &&
          cmd.includes('auth.service.test.ts'),
      ),
    ).toBeTruthy();
    expect(plan.commands.join('\n')).toContain('rtk vitest run');
  });

  it('recommends data scope and rbac suites when data-scope files change', () => {
    const plan = planChecks([
      'apps/backend/modules/data-scope/data-scope.service.ts',
    ]);
    expect(
      plan.commands.some(
        (cmd) =>
          cmd.includes('data-scope.service.test.ts') &&
          cmd.includes('scoped-repository.test.ts') &&
          cmd.includes('rbac-authorize.service.test.ts'),
      ),
    ).toBeTruthy();
    expect(plan.commands.join('\n')).toContain('rtk vitest run');
  });

  it('distinguishes the inspection chain notice from an unrelated backend file', () => {
    const declared = (file) =>
      planChecks([file]).commands.filter(
        (command) =>
          !command.startsWith('pnpm exec') && !command.startsWith('rtk vitest'),
      );
    const chain = planChecks([
      'apps/backend/modules/inspection/inspection-request-close.service.ts',
    ]);
    const unrelated = planChecks(['apps/backend/modules/team/team.service.ts']);
    expect(unrelated.notes.length).toBeGreaterThan(0);
    expect(chain.notes.length).toBeGreaterThan(unrelated.notes.length);
    expect(declared('apps/backend/modules/team/team.service.ts')).toEqual(
      declared(
        'apps/backend/modules/inspection/inspection-request-close.service.ts',
      ),
    );
  });
});

describe('executeChecks and snapshot cache', () => {
  it('invalidates on untracked addition, content change and deletion in real Git', () => {
    const { root, git, write } = fixture();
    try {
      write('README.md');
      git('add', '.');
      git('commit', '--quiet', '-m', 'fixture');
      const clean = computeGitSnapshot(root);
      write('new-code.js', 'valid');
      const added = computeGitSnapshot(root);
      expect(added).not.toBe(clean);
      const commands = [
        `node -e "const fs=require('node:fs'); process.exit(fs.readFileSync('new-code.js','utf8')==='valid'?0:9)"`,
      ];
      const options = { root, reuseContext: {} };
      expect(executeChecks(commands, options).results[0].status).toBe('PASS');
      expect(executeChecks(commands, options).results[0].status).toBe('SKIP');
      write('new-code.js', 'broken');
      expect(computeGitSnapshot(root)).not.toBe(added);
      const failed = executeChecks(commands, options);
      expect(failed.allPassed).toBe(false);
      expect(failed.results[0]).toMatchObject({ status: 'FAIL', exitCode: 9 });
      expect(
        executeChecks(commands, { ...options, useCache: false }).results[0]
          .exitCode,
      ).toBe(9);
      rmSync(path.join(root, 'new-code.js'));
      expect(computeGitSnapshot(root)).toBe(clean);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('isolates linked checkouts even at identical commits and contents', () => {
    const { root, git, write } = fixture();
    const other = path.join(root, '..', `${path.basename(root)}-linked`);
    try {
      write('README.md');
      git('add', '.');
      git('commit', '--quiet', '-m', 'fixture');
      git('worktree', 'add', '--detach', other, 'HEAD');
      expect(computeGitSnapshot(root)).not.toBe(computeGitSnapshot(other));
      const reuseContext = {};
      const commands = ['node -e "process.exit(0)"'];
      expect(
        executeChecks(commands, { root, reuseContext }).results[0].status,
      ).toBe('PASS');
      expect(
        executeChecks(commands, { root: other, reuseContext }).results[0]
          .status,
      ).toBe('PASS');
    } finally {
      rmSync(other, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('disables reuse for secret, unknown and symlink paths without content fingerprints', () => {
    const { root, git, write } = fixture();
    try {
      write('README.md');
      git('add', '.');
      git('commit', '--quiet', '-m', 'fixture');
      const options = { root, reuseContext: {} };
      for (const file of ['.env', 'private-key.js', 'settings.json']) {
        write(file, 'synthetic fixture only');
        expect(computeGitSnapshot(root)).toBeNull();
        const commands = ['node -e "process.exit(0)"'];
        expect(executeChecks(commands, options).results[0].status).toBe('PASS');
        expect(executeChecks(commands, options).results[0].status).toBe('PASS');
        rmSync(path.join(root, file));
      }
      symlinkSync('/nonexistent/secret', path.join(root, 'source.js'));
      expect(computeGitSnapshot(root)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'rejects PASS when the workspace changes (streamOutput=%s)',
    (streamOutput) => {
      const { root, git, write } = fixture();
      try {
        write('README.md');
        git('add', '.');
        git('commit', '--quiet', '-m', 'fixture');
        const result = executeChecks(
          [
            'node -e "process.exit(0)"',
            `node -e "require('node:fs').writeFileSync('new-code.js','changed')"`,
            'node -e "process.exit(0)"',
          ],
          { root, reuseContext: {}, streamOutput },
        );
        expect(result.allPassed).toBe(false);
        expect(result.results).toHaveLength(2);
        expect(result.results.every((item) => item.status === 'FAIL')).toBe(
          true,
        );
        expect(result.results[1].stderr).toContain('工作树');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('requires an explicit stable runtime context and invalidates when it is replaced', () => {
    const { root, git, write } = fixture();
    try {
      write('README.md');
      git('add', '.');
      git('commit', '--quiet', '-m', 'fixture');
      const commands = ['node -e "process.exit(0)"'];
      expect(executeChecks(commands, { root }).results[0].status).toBe('PASS');
      expect(executeChecks(commands, { root }).results[0].status).toBe('PASS');
      const options = { root, reuseContext: {} };
      expect(executeChecks(commands, options).results[0].status).toBe('PASS');
      expect(executeChecks(commands, options).results[0].status).toBe('SKIP');
      expect(
        executeChecks(commands, { root, reuseContext: {} }).results[0].status,
      ).toBe('PASS');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('executes planned commands and records results', () => {
    const { root, git, write } = fixture();
    write('README.md');
    git('add', '.');
    git('commit', '--quiet', '-m', 'fixture');
    const reuseContext = {};
    try {
      const commands = [
        'node -e "process.exit(0)"',
        'node -e "process.exit(0)"',
      ];

      const res = executeChecks(commands, {
        root,
        reuseContext,
        useCache: true,
      });
      expect(res.allPassed).toBe(true);
      expect(res.results.length).toBe(2);
      expect(res.results[0].status).toBe('PASS');
      expect(res.results[0].cached).toBe(false);

      // Second run with same snapshot reuses cache
      const res2 = executeChecks(commands, {
        root,
        reuseContext,
        useCache: true,
      });
      expect(res2.allPassed).toBe(true);
      expect(res2.results[0].status).toBe('SKIP');
      expect(res2.results[0].cached).toBe(true);
      expect(res2.results[1].status).toBe('SKIP');

      // noCache bypasses cache
      const res3 = executeChecks(commands, {
        root,
        reuseContext,
        useCache: false,
      });
      expect(res3.allPassed).toBe(true);
      expect(res3.results[0].status).toBe('PASS');
      expect(res3.results[0].cached).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('stops and reports on command failure without swallowing errors', () => {
    const tempCacheDir = mkdtempSync(path.join(tmpdir(), 'qgs-cache-fail-'));
    try {
      const commands = [
        'node -e "process.exit(0)"',
        'node -e "console.error(\'failed_msg\'); process.exit(42)"',
        'node -e "process.exit(0)"',
      ];
      const res = executeChecks(commands, {
        cacheDir: tempCacheDir,
        snapshot: 'fail-snap',
        useCache: true,
      });
      expect(res.allPassed).toBe(false);
      expect(res.results.length).toBe(2);
      expect(res.results[0].status).toBe('PASS');
      expect(res.results[1].status).toBe('FAIL');
      expect(res.results[1].exitCode).toBe(42);
      expect(res.results[1].stderr).toContain('failed_msg');
    } finally {
      rmSync(tempCacheDir, { recursive: true, force: true });
    }
  });

  it('changes snapshot when git worktree modifies', () => {
    const { root, git, write } = fixture();
    try {
      write('README.md', 'v1');
      git('add', '.');
      git('commit', '-m', 'c1');
      const snap1 = computeGitSnapshot(root);
      write('README.md', 'v2');
      const snap2 = computeGitSnapshot(root);
      expect(snap1).not.toBe(snap2);
      git('add', '.');
      const snap3 = computeGitSnapshot(root);
      expect(snap3).not.toBe(snap1);
      expect(snap3).not.toBe(snap2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('cli --run executes the shared plan and reports summary', () => {
    const { root, git, write, writeExec } = fixture();
    try {
      write('README.md', 'docs change');
      writeExec('bin/pnpm', pnpmStub);
      git('add', '.');
      git('commit', '--quiet', '-m', 'fixture');
      write('PROJECT_STATE.md', '- 版本: 1\n');
      const res = runCli(root, ['--base', 'HEAD', '--run']);
      expect(res.status).toBe(0);
      expect(
        readFileSync(path.join(root, '.git/checks.log'), 'utf8')
          .trim()
          .split('\n'),
      ).toEqual([
        'run check:docs-drift',
        'exec prettier --check PROJECT_STATE.md',
      ]);
      const again = runCli(root, ['--base', 'HEAD', '--run']);
      expect(again.status).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('shows progress and child output before the child finishes', async () => {
    const { root, git, write, writeExec } = fixture();
    let child;
    try {
      write('.gitignore', 'release\n');
      write('README.md');
      // An ignored release signal avoids changing the checked Git snapshot.
      writeExec(
        'bin/pnpm',
        `#!/usr/bin/env node
const fs = require('node:fs');
console.log('CHILD_WAITING');
console.error('CHILD_STDERR');
const timer = setInterval(() => {
  if (fs.existsSync('release')) { clearInterval(timer); process.exit(0); }
}, 20);
setTimeout(() => process.exit(8), 5000).unref();
`,
      );
      git('add', '.');
      git('commit', '--quiet', '-m', 'fixture');
      write('PROJECT_STATE.md', '- 版本: 1\n');
      child = spawn(process.execPath, [script, '--base', 'HEAD', '--run'], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
        },
      });
      let output = '';
      let errors = '';
      const finished = new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      });
      child.stderr.on('data', (chunk) => {
        errors += chunk;
      });
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('No live output')),
          4000,
        );
        child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('CHILD_WAITING')) {
            clearTimeout(timeout);
            resolve();
          }
        });
        child.on('error', (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        child.on('close', () => {
          clearTimeout(timeout);
          reject(new Error('Exited before release'));
        });
      });
      expect(child.exitCode).toBeNull();
      expect(output).toContain('[1/2] RUN');
      expect(output).toContain('pnpm run docs:sync');
      expect(output).not.toContain('[1/2] PASS');
      write('release');
      expect(await finished).toBe(0);
      expect(output).toMatch(/\[1\/2\] PASS.*\(\d+ms\)/u);
      expect(output).toMatch(/\[2\/2\] PASS.*\(\d+ms\)/u);
      expect(errors).toContain('CHILD_STDERR');
    } finally {
      child?.kill();
      rmSync(root, { recursive: true, force: true });
    }
  }, 10_000);

  it.each([0, 42])(
    'json captures logs, notes and exit code %s without human output',
    (exitCode) => {
      const { root, git, write, writeExec } = fixture();
      try {
        write('README.md');
        writeExec('bin/pnpm', pnpmStub);
        git('add', '.');
        git('commit', '--quiet', '-m', 'fixture');
        write('PROJECT_STATE.md', '- 版本: 1\n');
        const env = {
          QG_STDOUT: 'JSON_CHILD_LOG',
          QG_STDERR: 'JSON_CHILD_ERROR',
          QG_EXIT: String(exitCode),
        };
        const result = runCli(root, ['--base', 'HEAD', '--run', '--json'], env);
        expect(result.status).toBe(exitCode);
        expect(result.stderr).toBe('');
        const report = JSON.parse(result.stdout);
        expect(report.allPassed).toBe(exitCode === 0);
        expect(report.results[0].status).toBe(exitCode === 0 ? 'PASS' : 'FAIL');
        expect(report.results[0].stdout).toContain('JSON_CHILD_LOG');
        expect(report.results[0].stderr).toContain('JSON_CHILD_ERROR');
        expect(report.notes).toEqual(
          planChecks(['PROJECT_STATE.md'], root).notes,
        );
        expect(report.summary).toEqual(
          exitCode === 0
            ? { PASS: 2, FAIL: 0, SKIP: 0, notRun: 0 }
            : { PASS: 0, FAIL: 1, SKIP: 0, notRun: 1 },
        );
        const human = runCli(root, ['--base', 'HEAD', '--run'], env);
        expect(human.status).toBe(exitCode);
        expect(human.stdout).toContain('JSON_CHILD_LOG');
        expect(human.stderr).toContain('JSON_CHILD_ERROR');
        expect(human.stdout).toContain(
          exitCode === 0 ? '[2/2] PASS' : '[1/2] FAIL',
        );
        if (exitCode) expect(human.stderr).toContain('(exit: 42)');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('keeps business reminders in execution mode and stops the plan on failure', () => {
    const { root, git, write, writeExec } = fixture();
    try {
      write('README.md');
      writeExec('bin/pnpm', pnpmStub);
      git('add', '.');
      git('commit', '--quiet', '-m', 'fixture');
      const source = 'packages/qgs-shared/src/inspection-request.ts';
      write(source, 'export {};');
      const env = { QG_FAIL_MATCH: 'typecheck' };
      const result = runCli(root, ['--base', 'HEAD', '--run'], env);
      expect(result.status).toBe(1);
      expect(
        readFileSync(path.join(root, '.git/checks.log'), 'utf8').trim(),
      ).toBe(
        [
          '--dir apps/backend exec tsc --noEmit',
          '--filter @qgs/web-antd run typecheck',
        ].join('\n'),
      );
      const json = runCli(root, ['--base', 'HEAD', '--run', '--json'], env);
      expect(json.status).toBe(1);
      const report = JSON.parse(json.stdout);
      expect(report.summary.notRun).toBeGreaterThan(0);
      expect(report.results.map((item) => item.exitCode)).toEqual([0, 1]);
      for (const args of [
        ['--json'],
        ['--json', '--help'],
        ['--json', '--unknown'],
      ]) {
        const output = runCli(root, ['--base', 'HEAD', ...args]);
        expect(output.status).toBe(args.includes('--unknown') ? 2 : 0);
        expect(() => JSON.parse(output.stdout)).not.toThrow();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
it('real Git includes commits, staged, unstaged, untracked and renamed/deleted code', () => {
  const { root, git, write } = fixture();
  try {
    write('apps/backend/old.ts');
    write('apps/backend/delete.ts');
    write('README.md');
    git('add', '.');
    git('commit', '--quiet', '-m', 'fixture');
    git('branch', 'base');
    write('apps/web-antd/committed.ts');
    git('add', '.');
    git('commit', '--quiet', '-m', 'committed');
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    git('mv', 'apps/backend/old.ts', 'docs/renamed.md');
    git('rm', 'apps/backend/delete.ts');
    write('README.md', 'changed');
    write('docs/untracked.md');
    const result = changedFiles(root, 'base');
    expect(result.files).toEqual([
      'README.md',
      'apps/backend/delete.ts',
      'apps/backend/old.ts',
      'apps/web-antd/committed.ts',
      'docs/renamed.md',
      'docs/untracked.md',
    ]);
    const plan = planChecks(result.files, root);
    expect(
      plan.commands.includes('pnpm --dir apps/backend exec tsc --noEmit'),
    ).toBeTruthy();
    expect(
      plan.commands.includes('pnpm --filter @qgs/web-antd run typecheck'),
    ).toBeTruthy();
    const statusBefore = git('status', '--porcelain');
    const cli = runCli(root, ['--base', 'base']);
    expect(cli.status).toBe(0);
    expect(cli.stdout).toMatch(/6 个文件/u);
    expect(git('status', '--porcelain')).toBe(statusBefore);
    const invalid = runCli(root, ['--base', 'missing']);
    expect(invalid.status).toBe(2);
    expect(invalid.stderr).toMatch(/无法生成检查建议/u);
    expect(!invalid.stdout.includes('通过')).toBeTruthy();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
