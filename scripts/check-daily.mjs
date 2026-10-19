import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const quote = (value) => `'${value.replaceAll("'", String.raw`'\''`)}'`;

const backendTypecheck = 'pnpm --dir apps/backend exec tsc --noEmit';
const webTypecheck = 'pnpm --filter @qgs/web-antd run typecheck';

// Owning application/package is resolved before generic configuration names so
// a config file inside an app still gets that app's typecheck.
const appOwners = [
  { kind: '后端', prefix: 'apps/backend/' },
  { kind: 'Web 前端', prefix: 'apps/web-antd/' },
  { kind: '小程序', prefix: 'apps/weapp/' },
];

const genericConfig =
  /(?:^|\/)(?:package\.json|pnpm-workspace\.yaml|pnpm-lock\.yaml|turbo\.json|lefthook\.ya?ml|tsconfig[^/]*\.json)$/u;

function classifyFile(file) {
  if (/\.md$/iu.test(file)) return '文档';
  for (const owner of appOwners) {
    if (file.startsWith(owner.prefix)) return owner.kind;
  }
  if (file.startsWith('packages/')) return '共享包';
  if (
    file.startsWith('scripts/') ||
    file.startsWith('internal/') ||
    file.startsWith('tools/') ||
    file.startsWith('.github/') ||
    genericConfig.test(file) ||
    /(?:^|\/)[^/]*config\.[^/]+$/u.test(file) ||
    /\.ya?ml$/iu.test(file)
  ) {
    return '工具';
  }
  return '未知';
}

/**
 * Build a plan from the paths Git actually reported. The plan never expands to
 * a repository-wide lint/type run: unknown ownership is reported as a
 * limitation for the caller to resolve.
 *
 * `options.uncertain` means the caller could not prove the full changed range.
 * `options.notes` carries caller context such as push-base resolution.
 */
export function planChecks(files, root = process.cwd(), options = {}) {
  const { uncertain = false, notes: contextNotes = [] } = options;
  const notes = [];
  const note = (text) => {
    if (!notes.includes(text)) notes.push(text);
  };
  for (const text of contextNotes) note(text);
  note(
    '验证范围只包含实际观察到的改动路径，不替代项目档案 §7 的提交、hook、CI 和发布门禁。',
  );

  const kinds = new Set(files.map((file) => classifyFile(file)));
  const commands = [];
  const add = (command) => {
    if (!commands.includes(command)) commands.push(command);
  };
  const existing = files.filter((file) => existsSync(path.join(root, file)));

  const webAppChange = files.some(
    (file) =>
      file.startsWith('apps/web-antd/') &&
      !file.startsWith('apps/web-antd/e2e/') &&
      !/\.md$/iu.test(file),
  );
  const sharedQms = files.some(
    (file) => file.startsWith('packages/qgs-shared/') && !/\.md$/iu.test(file),
  );
  const sharedCore = files.some(
    (file) =>
      file.startsWith('packages/') &&
      !file.startsWith('packages/qgs-shared/') &&
      !/\.md$/iu.test(file),
  );
  if (kinds.has('后端') || sharedQms) add(backendTypecheck);
  // Playwright specs are outside the web app's tsconfig include list.
  if (webAppChange || sharedQms || sharedCore) add(webTypecheck);
  const qmsViews = files.some(
    (file) =>
      file.startsWith('apps/web-antd/src/views/qms/') && !/\.md$/iu.test(file),
  );
  if (
    kinds.has('后端') ||
    qmsViews ||
    files.some((file) =>
      /^(?:scripts\/(?:check-qms-architecture|qms-)|apps\/backend\/prisma\/schema\.prisma)/u.test(
        file,
      ),
    )
  ) {
    add('pnpm run check:qms-arch');
  }

  const docsFacts = files.filter(
    (file) =>
      file === 'PROJECT_STATE.md' ||
      file === 'code_map.md' ||
      file === 'package.json' ||
      /^apps\/backend\/modules\/.*\.ts$/u.test(file) ||
      /^scripts\/(?:check-docs-drift|sync-project-state)/u.test(file),
  );
  if (docsFacts.length > 0) {
    add('pnpm run check:docs-drift');
    note('改动触及 PROJECT_STATE/模块事实或文档检查器，运行 docs-drift 验证。');
  }
  if (files.includes('PROJECT_STATE.md')) {
    note(
      'PROJECT_STATE.md 的唯一硬数据块由 docs:sync 维护；若 check:docs-drift 报 D1 数字漂移，先运行 pnpm run docs:sync，再复核 diff。',
    );
  }

  if (files.some((file) => file.startsWith('apps/backend/prisma/'))) {
    add('pnpm run check:prisma-migration');
    note('数据库变更还需按数据库契约验证迁移；本命令不会操作数据库。');
  } else if (
    files.some((file) => /^scripts\/check-prisma-migration/u.test(file))
  ) {
    add('pnpm run check:prisma-migration');
  }
  if (files.some((file) => /metric/iu.test(file))) {
    add('pnpm run check:metric-governance');
  }

  const lintFiles = existing.filter((file) =>
    /\.(?:[cm]?[jt]sx?|vue)$/u.test(file),
  );
  const formatFiles = existing.filter((file) =>
    /\.(?:[cm]?[jt]sx?|vue|css|scss|less|json|jsonc|ya?ml|md)$/u.test(file),
  );
  if (lintFiles.length > 0) {
    add(`pnpm exec eslint ${lintFiles.map((file) => quote(file)).join(' ')}`);
  }
  if (formatFiles.length > 0) {
    add(
      `pnpm exec prettier --check ${formatFiles.map((file) => quote(file)).join(' ')}`,
    );
  }
  const styleFiles = existing.filter((file) =>
    /\.(?:vue|css|scss|less)$/u.test(file),
  );
  if (styleFiles.length > 0) {
    add(
      `pnpm exec stylelint --allow-empty-input ${styleFiles.map((file) => quote(file)).join(' ')}`,
    );
  }

  for (const file of existing) {
    if (/^(?:scripts|tools)\/.*\.(?:c|m)?js$/u.test(file)) {
      add(`node --check ${quote(file)}`);
    }
  }

  // Targeted test recommendations for critical business & auth paths.
  const criticalTests = new Set();
  // Include shared and frontend code, but never infer business changes from prose.
  const codeFiles = files.filter((file) =>
    /\.(?:[cm]?[jt]sx?|vue)$/u.test(file),
  );
  const hasAuthChanges = codeFiles.some((file) =>
    /auth|jwt|token|login|wx-auth/u.test(file),
  );
  const hasDataScopeChanges = codeFiles.some((file) =>
    /data-scope|scoped-repository|rbac/u.test(file),
  );
  const hasInspectionChainChanges = codeFiles.some((file) =>
    /inspection-request|inspection-issue|inspection-record|non-conformance/u.test(
      file,
    ),
  );

  if (hasAuthChanges) {
    criticalTests.add('apps/backend/middleware/3.auth.test.ts');
    criticalTests.add('apps/backend/modules/user/auth.service.test.ts');
  }
  if (hasDataScopeChanges) {
    criticalTests.add(
      'apps/backend/modules/data-scope/data-scope.service.test.ts',
    );
    criticalTests.add(
      'apps/backend/modules/data-scope/scoped-repository.test.ts',
    );
    criticalTests.add(
      'apps/backend/modules/rbac/rbac-authorize.service.test.ts',
    );
  }

  const tests = new Set();
  for (const file of files) {
    // Playwright specs are exercised through the E2E runner, never root Vitest.
    if (/(?:^|\/)e2e\//u.test(file)) continue;
    if (!/^(?:apps|packages)\/.*\.(?:ts|vue)$/u.test(file)) continue;
    const candidates = /\.(?:test|spec)\.ts$/u.test(file)
      ? [file]
      : [
          file.replace(/\.(?:ts|vue)$/u, '.test.ts'),
          file.replace(/\.(?:ts|vue)$/u, '.spec.ts'),
        ];
    for (const candidate of candidates) {
      if (existsSync(path.join(root, candidate))) tests.add(candidate);
    }
  }
  for (const critical of criticalTests) {
    if (existsSync(path.join(root, critical))) tests.add(critical);
  }
  const addTest = (file) => {
    if (existsSync(path.join(root, file))) tests.add(file);
  };
  if (files.some((file) => /^scripts\/check-daily/u.test(file))) {
    addTest('scripts/check-daily.test.mjs');
  }
  if (
    files.some((file) =>
      /^scripts\/(?:run-pre-push|test-pre-push)/u.test(file),
    ) &&
    existsSync(path.join(root, 'scripts/test-pre-push.mjs'))
  ) {
    add('node --test scripts/test-pre-push.mjs');
  }
  if (
    files.some((file) =>
      /^scripts\/(?:check-docs-drift|sync-project-state)/u.test(file),
    )
  ) {
    addTest('scripts/check-docs-drift.test.ts');
  }
  if (files.some((file) => /^scripts\/check-metric-governance/u.test(file))) {
    addTest('scripts/check-metric-governance.test.ts');
  }
  if (
    files.some((file) =>
      /^scripts\/(?:check-qms-architecture|qms-|ci-gate)/u.test(file),
    )
  ) {
    addTest('scripts/check-qms-architecture.test.ts');
    addTest('scripts/ci-gate.test.ts');
  }
  if (
    files.some((file) =>
      file.startsWith('internal/lint-configs/commitlint-config/'),
    )
  ) {
    addTest('internal/lint-configs/commitlint-config/index.test.ts');
  }
  if (files.some((file) => file.startsWith('.github/'))) {
    addTest('scripts/ci-gate.test.ts');
  }
  if (tests.size > 0) {
    add(`rtk vitest run ${[...tests].map((file) => quote(file)).join(' ')}`);
  }

  const e2eFiles = files.filter((file) =>
    file.startsWith('apps/web-antd/e2e/'),
  );
  if (e2eFiles.length > 0) {
    const scopesBySpec = {
      'after-sales.spec.ts': 'after-sales',
      'identity-bridge.spec.ts': 'identity-bridge',
      'inspection-management.spec.ts': 'inspection-management',
      'metrology.spec.ts': 'metrology',
      'quality-loss.spec.ts': 'quality-loss',
      'supervision.spec.ts': 'supervision',
      'supplier.spec.ts': 'supplier',
      'work-order.spec.ts': 'work-order',
    };
    const scopes = [
      ...new Set(e2eFiles.map((file) => scopesBySpec[path.basename(file)])),
    ].filter(Boolean);
    // Playwright needs a dedicated authorized environment; keep it advice only.
    note(
      scopes.length === e2eFiles.length
        ? `E2E 变更只在获授权环境执行：${scopes
            .map((scope) => `QGS_E2E_SCOPE=${scope} pnpm test:e2e`)
            .join('；')}（不在根 Vitest 范围）。`
        : 'E2E 辅助文件或跨用例改动影响整个套件：在有容器与浏览器的获授权环境运行 pnpm test:e2e，并核对实际用例数（不在根 Vitest 范围）。',
    );
  }
  if (hasInspectionChainChanges) {
    note(
      '核心报检-检验-NC链路建议关注：报检关单 CAS、关联不合格项及事务副作用定向测试。',
    );
  }
  if (hasAuthChanges || hasDataScopeChanges) {
    note('涉及认证或数据权限变更，已自动推荐对应定向安全与权限测试。');
  }
  if (kinds.has('文档')) {
    note(
      '说明文档变更：核对 diff、格式与引用；只有触及事实文件或检查器时才运行 docs-drift。',
    );
  }
  if (kinds.has('共享包')) {
    note(
      '共享包变更需覆盖直接消费方（后端、Web、小程序）；小程序 typecheck 当前被项目脚本跳过，不能作为验收证据。',
    );
  }
  if (kinds.has('小程序')) {
    note(
      '小程序 typecheck 当前被项目脚本跳过，不能作为验收证据；补开发者工具实测。',
    );
  }
  if (kinds.has('工具')) {
    note(
      '工具或配置变更按可直接归属的脚本/测试验证；影响面取决于消费方，本计划不做全量回退。',
    );
  }
  if (kinds.has('后端') || kinds.has('共享包') || kinds.has('工具')) {
    note(
      '相邻测试只是定位起点；补受影响模块、跨模块契约及认证/权限/并发的定向验证。',
    );
  }
  if (kinds.has('Web 前端') || kinds.has('小程序')) {
    note(
      '在已有获授权环境补桌面/移动端或小程序运行验证；静态检查通过不等于运行验收。',
    );
  }
  const unknown = files.filter((file) => classifyFile(file) === '未知');
  if (unknown.length > 0) {
    note(
      `无法归类的路径：${unknown.slice(0, 5).join('、')}${unknown.length > 5 ? ' 等' : ''}；请人工确认影响面，本计划不做全量回退。`,
    );
  }
  if (uncertain) {
    note(
      '未能确认完整改动范围；计划只覆盖实际观察到的路径，不回退到全量 lint/类型检查，请人工复核范围。',
    );
  }
  return { kinds: [...kinds], commands, notes };
}

export function changedFiles(root, base) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  let reference = base;
  if (!reference) {
    try {
      git('rev-parse', '--verify', 'origin/main');
      reference = 'origin/main';
    } catch {
      reference = undefined;
    }
  }
  const lists = [
    git('diff', '--name-only', '--no-renames', '-z'),
    git('diff', '--cached', '--name-only', '--no-renames', '-z'),
    git('ls-files', '--others', '--exclude-standard', '-z'),
  ];
  if (reference) {
    git('merge-base', reference, 'HEAD');
    lists.push(
      git('diff', '--name-only', '--no-renames', '-z', `${reference}...HEAD`),
    );
  }
  return {
    files: [
      ...new Set(lists.flatMap((list) => list.split('\0').filter(Boolean))),
    ].sort(),
    reference,
  };
}

/**
 * Unknown or secret paths use metadata only and disable reuse. Never read their
 * contents, including via git diff. Checkout identity prevents cross-tree hits.
 */
function readSnapshot(root) {
  const checkout = realpathSync(root);
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const hash = createHash('sha256');
  hash.update(checkout).update('\0').update(git('rev-parse', 'HEAD'));
  const lists = [
    git('diff', '--name-only', '--no-renames', '-z'),
    git('diff', '--cached', '--name-only', '--no-renames', '-z'),
    git('ls-files', '--others', '--exclude-standard', '-z'),
  ];
  hash.update(git('diff', '--cached', '--raw', '--no-abbrev', '-z'));
  let reusable = true;
  for (const file of [
    ...new Set(lists.flatMap((list) => list.split('\0').filter(Boolean))),
  ].sort()) {
    hash.update(file).update('\0');
    const absolute = path.join(checkout, file);
    const safePath =
      /\.(?:[cm]?[jt]sx?|vue|css|scss|less|md)$/u.test(file) &&
      !/(?:^|[/._-])(?:env|secret|secrets|credential|credentials|private|password|key|token|id_rsa|id_dsa|id_ed25519)(?:$|[/._-])/iu.test(
        file,
      );
    if (!safePath) reusable = false;
    try {
      const stat = lstatSync(absolute);
      const safe =
        safePath && stat.isFile() && realpathSync(absolute) === absolute;
      hash.update(String(stat.mode)).update('\0');
      if (safe) hash.update(readFileSync(absolute));
      else {
        reusable = false;
        hash.update(
          JSON.stringify([stat.size, stat.mtimeMs, stat.ctimeMs, stat.mode]),
        );
      }
    } catch (error) {
      hash.update(error.code ?? 'unreadable');
      // Deleted paths are fingerprinted by name; unreadable paths are unsafe.
      if (error.code !== 'ENOENT') reusable = false;
    }
    hash.update('\0');
  }
  return { key: hash.digest('hex'), reusable };
}

export function computeGitSnapshot(root = process.cwd()) {
  const snapshot = readSnapshot(root);
  return snapshot.reusable ? snapshot.key : null;
}

// A caller-owned context is a promise that tools, dependencies and external
// inputs stay fixed. CLI invocations cannot prove this and never reuse results.
const processCaches = new WeakMap();

export function executeChecks(commands, options = {}) {
  const {
    root = process.cwd(),
    useCache = true,
    reuseContext,
    streamOutput = false,
    onStart,
    onResult,
  } = options;
  const initial = readSnapshot(root);
  const contextAllowed =
    reuseContext !== null && typeof reuseContext === 'object';
  const canReuse = useCache && contextAllowed && initial.reusable;
  if (canReuse && !processCaches.has(reuseContext))
    processCaches.set(reuseContext, new Map());
  const cache = canReuse ? processCaches.get(reuseContext) : new Map();
  const results = [];
  let allPassed = true;
  const unchanged = () => readSnapshot(root).key === initial.key;
  for (const [index, command] of commands.entries()) {
    if (!unchanged()) {
      results.push({
        command,
        status: 'FAIL',
        durationMs: 0,
        exitCode: 1,
        stderr: '工作树已变化，旧快照结果无效；请重新生成计划并执行。',
      });
      allPassed = false;
      onResult?.(results.at(-1), index);
      break;
    }
    const cacheKey = JSON.stringify([initial.key, command]);
    if (canReuse && cache.has(cacheKey)) {
      results.push({
        command,
        status: 'SKIP',
        cached: true,
        durationMs: 0,
        exitCode: 0,
      });
      onResult?.(results.at(-1), index);
      continue;
    }
    onStart?.(command, index);
    const start = Date.now();
    const res = spawnSync(command, {
      cwd: root,
      shell: true,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      // Human CLI output is inherited live; API/JSON callers retain captured logs.
      stdio: streamOutput ? ['ignore', 'inherit', 'inherit'] : 'pipe',
    });
    const durationMs = Date.now() - start;
    const stable = unchanged();
    const passed = res.status === 0 && !res.error && stable;
    results.push({
      command,
      status: passed ? 'PASS' : 'FAIL',
      cached: false,
      durationMs,
      exitCode: passed ? 0 : res.status || 1,
      stdout: res.stdout,
      stderr: stable
        ? res.stderr || res.error?.message
        : `${res.stderr ?? ''}\n工作树在执行中变化，检查结果不能作为当前快照 PASS；请重新执行。`,
    });
    onResult?.(results.at(-1), index);
    if (!passed) {
      allPassed = false;
      cache.clear();
      break;
    }
    if (canReuse) cache.set(cacheKey, true);
  }
  if (!unchanged()) {
    cache.clear();
    allPassed = false;
    for (const result of results) {
      if (result.status !== 'FAIL') {
        result.status = 'FAIL';
        result.exitCode = 1;
        result.stderr = '执行期间工作树变化，旧快照结果已失效。';
      }
    }
  }
  return {
    allPassed,
    results,
    snapshot: initial.reusable ? initial.key : null,
    cacheReason: canReuse
      ? '同进程、同稳定上下文复用'
      : '复用已禁用：未声明稳定运行上下文或存在不能安全指纹的路径',
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const json = process.argv.slice(2).includes('--json');
  try {
    const args = process.argv.slice(2).filter((arg) => arg !== '--');
    if (args.includes('--help') || args.includes('-h')) {
      const help =
        'Usage: pnpm run check:daily [--base <ref>] [--run | --exec] [--no-cache] [--json]\n' +
        '  默认只打印建议，不执行检查。范围含分支差异、暂存、未暂存和未跟踪文件。\n' +
        '  --run / --exec: 按计划顺序执行命令，CLI 不跨进程复用，依赖/工具/环境稳定性不可证明。\n' +
        '  --no-cache:     强制重新执行全部检查，不使用同快照缓存。\n' +
        '  --json:         输出单个 JSON 对象，子进程日志收集在结果内。\n';
      process.stdout.write(json ? `${JSON.stringify({ help })}\n` : help);
      process.exit(0);
    }

    let baseRef;
    let shouldRun = false;
    let noCache = false;

    for (let i = 0; i < args.length; i++) {
      switch (args[i]) {
        case '--base': {
          baseRef = args[++i];
          if (!baseRef) throw new Error('缺少 --base 对应引用');
          break;
        }
        case '--exec':
        case '--run': {
          shouldRun = true;
          break;
        }
        case '--json': {
          break;
        }
        case '--no-cache': {
          noCache = true;
          break;
        }
        default: {
          throw new Error(`未知参数: ${args[i]}`);
        }
      }
    }

    const root = process.cwd();
    const { files, reference } = changedFiles(root, baseRef);
    const plan = planChecks(files, root, { uncertain: !reference });

    if (!json)
      process.stdout.write(
        `基准：${reference ?? '未知（仅工作区可见）'}\n改动：${files.length} 个文件；类型：${plan.kinds.join('、') || '无'}\n\n`,
      );

    if (shouldRun) {
      if (!json)
        process.stdout.write(
          `开始按计划执行检查...\n\n${plan.notes.join('\n')}\n\n`,
        );
      const runResult = executeChecks(plan.commands, {
        root,
        useCache: !noCache,
        streamOutput: !json,
        onStart: json
          ? undefined
          : (command, index) =>
              process.stdout.write(
                `[${index + 1}/${plan.commands.length}] RUN | ${command}\n`,
              ),
        onResult: json
          ? undefined
          : (result, index) =>
              process.stdout.write(
                `[${index + 1}/${plan.commands.length}] ${result.status} | ${result.command} (${result.durationMs}ms)\n`,
              ),
      });
      const failedItem = runResult.results.find((r) => r.status === 'FAIL');
      process.exitCode = runResult.allPassed ? 0 : failedItem?.exitCode || 1;
      if (json) {
        process.stdout.write(
          `${JSON.stringify({
            reference,
            files,
            ...plan,
            ...runResult,
            summary: {
              PASS: runResult.results.filter((r) => r.status === 'PASS').length,
              FAIL: runResult.results.filter((r) => r.status === 'FAIL').length,
              SKIP: runResult.results.filter((r) => r.status === 'SKIP').length,
              notRun: plan.commands.length - runResult.results.length,
            },
          })}\n`,
        );
      } else {
        process.stdout.write(
          '--------------------------------------------------\n',
        );
        process.stdout.write(
          `快照: ${runResult.snapshot?.slice(0, 8) ?? '不完整（禁止复用）'}；${runResult.cacheReason}\n`,
        );
        process.stdout.write(
          '--------------------------------------------------\n',
        );

        for (const res of runResult.results) {
          let mark = '✗ FAIL';
          if (res.status === 'PASS') {
            mark = '✓ PASS';
          } else if (res.status === 'SKIP') {
            mark = '⚡ SKIP (缓存)';
          }
          const time = res.durationMs > 0 ? ` (${res.durationMs}ms)` : '';
          process.stdout.write(`${mark.padEnd(16)} | ${res.command}${time}\n`);
        }

        process.stdout.write(
          '--------------------------------------------------\n',
        );
        const counts = ['PASS', 'FAIL', 'SKIP'].map(
          (status) =>
            `${status}=${runResult.results.filter((result) => result.status === status).length}`,
        );
        process.stdout.write(
          `汇总：${counts.join(' ')} 未执行=${plan.commands.length - runResult.results.length}\n`,
        );
        if (runResult.allPassed) {
          process.stdout.write('🎉 全部检查通过 (日常辅助通过，非门禁替代)\n');
        } else {
          process.stderr.write(
            `\n❌ 门禁执行失败: ${failedItem.command} (exit: ${failedItem.exitCode})\n`,
          );
          if (failedItem.stdout) {
            process.stderr.write(`\n--- stdout ---\n${failedItem.stdout}`);
          }
          if (failedItem.stderr) {
            process.stderr.write(`\n--- stderr ---\n${failedItem.stderr}`);
          }
          process.exitCode = failedItem.exitCode || 1;
        }
      }
    } else if (json) {
      process.stdout.write(
        `${JSON.stringify({ reference, files, ...plan })}\n`,
      );
    } else {
      process.stdout.write(
        `${plan.commands.join('\n') || '没有待检查的改动。'}\n\n${plan.notes.join('\n')}\n`,
      );
      process.stdout.write(
        '\n提示：若需执行上述检查，请添加 --run (如 pnpm run check:daily -- --run)\n',
      );
    }
  } catch (error) {
    if (json)
      process.stdout.write(`${JSON.stringify({ error: error.message })}\n`);
    else process.stderr.write(`无法生成检查建议：${error.message}\n`);
    process.exitCode = 2;
  }
}
