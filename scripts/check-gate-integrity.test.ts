import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { describe, expect, it } from 'vitest';

import {
  baselineLoosening,
  countTestCases,
  lastTestCaseStart,
  parseBaseline,
} from './check-gate-integrity.mjs';

const ROOT = process.cwd();
const GUARD = path.join(ROOT, 'scripts/check-gate-integrity.mjs');
const BASELINE = 'scripts/qms-architecture-baseline.txt';

/** Gate assets the guard protects; copied into the fixture so base == candidate. */
const COPIED_ASSETS = [
  'check-qms-architecture.sh',
  'check-qms-source-rules.mjs',
  'check-field-naming.mjs',
  'check-metric-registration.mjs',
  'check-permission-code-declarations.mjs',
  'check-governed-fields.py',
  'qms-rule-help.mjs',
  'check-metric-governance.mjs',
  'check-docs-drift.sh',
  'check-prisma-migration.sh',
  'check-gate-integrity.mjs',
  'qms-architecture-baseline.txt',
  'ci-gate.test.ts',
  'check-qms-architecture.test.ts',
  'check-docs-drift.test.ts',
  'check-metric-governance.test.ts',
];

function git(cwd: string, args: string[]) {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

function commit(cwd: string, message: string) {
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-qm', message]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

function write(cwd: string, file: string, content: string) {
  const target = path.join(cwd, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

/**
 * Minimal repo whose only rehearseable gate is the architecture check: the
 * metric-governance and docs-drift inputs are absent, so the guard skips them
 * and the fixture stays fast and deterministic.
 */
function fixture() {
  const cwd = mkdtempSync(path.join(tmpdir(), 'qg-gate-integrity-'));
  mkdirSync(path.join(cwd, 'scripts'), { recursive: true });
  for (const asset of COPIED_ASSETS) {
    copyFileSync(
      path.join(ROOT, 'scripts', asset),
      path.join(cwd, 'scripts', asset),
    );
    if (asset.endsWith('.sh') || asset.endsWith('.py')) {
      spawnSync('chmod', ['755', path.join(cwd, 'scripts', asset)]);
    }
  }
  // h3/defineEventHandler-free fixture: keep the tree valid but minimal.
  write(cwd, 'apps/backend/modules/.keep', '');
  write(cwd, 'apps/web-antd/src/views/qms/.keep', '');
  write(
    cwd,
    'apps/web-antd/src/views/qms/index.vue',
    '<template><div /></template>\n',
  );
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(cwd, 'node_modules'));
  git(cwd, ['init', '--quiet']);
  git(cwd, ['config', 'user.name', 'Gate test']);
  git(cwd, ['config', 'user.email', 'gate-test@example.invalid']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);
  const base = commit(cwd, 'test: base gate assets');
  return { cwd, base };
}

function runGuard(cwd: string, base: string) {
  const result = spawnSync('node', [GUARD, '--base', base], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env },
  });
  return {
    output: `${result.stdout}${result.stderr}`,
    status: result.status,
  };
}

describe('migration gate', () => {
  it('scans SQL without ripgrep and rejects empty directories and long identifiers', () => {
    const { cwd, base } = fixture();
    try {
      const bin = path.join(cwd, 'bin');
      mkdirSync(bin);
      // Simulate a checkout-only runner even when the developer has rg installed.
      writeFileSync(path.join(bin, 'rg'), '#!/bin/sh\nexit 127\n', {
        mode: 0o755,
      });
      const check = () =>
        spawnSync('bash', ['scripts/check-prisma-migration.sh', base], {
          cwd,
          encoding: 'utf8',
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        });
      const migrations = 'apps/backend/prisma/migrations';
      write(cwd, 'apps/backend/prisma/schema.prisma', '// initial');
      mkdirSync(path.join(cwd, migrations));
      expect(check().stderr).toContain('cannot enumerate migration SQL');
      write(cwd, `${migrations}/001/migration.sql`, 'SELECT 1;');
      expect(check().status).toBe(0);
      write(
        cwd,
        `${migrations}/002 with spaces/migration.sql`,
        `SELECT \`${'x'.repeat(65)}\`;`,
      );
      expect(check().stderr).toContain('65 characters');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('rejects unknown bases and edits to old migrations until a new migration exists', () => {
    const { cwd, base } = fixture();
    const check = (ref: string) =>
      spawnSync('bash', ['scripts/check-prisma-migration.sh', ref], { cwd });
    try {
      const schema = 'apps/backend/prisma/schema.prisma';
      const migrations = 'apps/backend/prisma/migrations';
      write(cwd, schema, '// initial');
      write(cwd, `${migrations}/001/migration.sql`, 'SELECT 1;');
      const initial = commit(cwd, 'test: initial migration');
      expect(check(base).status).toBe(0);
      expect(check('missing-ref').status).toBe(1);
      write(cwd, schema, '// changed');
      write(cwd, `${migrations}/001/migration.sql`, 'SELECT 2;');
      commit(cwd, 'test: edit historical migration');
      expect(check(initial).status).toBe(1);
      write(cwd, `${migrations}/002/migration.sql`, 'SELECT 3;');
      commit(cwd, 'test: add new migration');
      expect(check(initial).status).toBe(0);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('check-gate-integrity pure helpers', () => {
  it('flags baseline additions and raised limits, but not tightened entries', () => {
    const base =
      'B-S1|apps/backend/modules/a/a.ts|500\nR3|apps/web/deep/index.vue|680\n';
    const loosened =
      'B-S1|apps/backend/modules/a/a.ts|900\nR3|apps/web/deep/index.vue|680\nR2|x|1\n';
    const findings = baselineLoosening(base, loosened);
    expect(findings.some((finding) => finding.includes('raised limit'))).toBe(
      true,
    );
    expect(findings.some((finding) => finding.includes('new allowance'))).toBe(
      true,
    );
    expect(
      baselineLoosening(base, 'B-S1|apps/backend/modules/a/a.ts|400\n'),
    ).toEqual([]);
  });

  it('indexes baseline entries by rule and path', () => {
    const entries = parseBaseline('A|x|1\nA|x|2\n\nB|y|3\n');
    expect(entries.get('A|x')).toBe('2');
    expect(entries.get('B|y')).toBe('3');
    expect(entries.size).toBe(2);
  });

  it('compares each detector separately for the same file', () => {
    const base = 'B-E2|a.ts|missing-log|1\nB-E2|a.ts|other|3\n';
    expect(baselineLoosening(base, base.replace('log|1', 'log|2'))).toEqual([
      'raised limit "B-E2|a.ts|missing-log": 1 -> 2',
    ]);
  });

  it('counts it()/test() declarations as a coverage proxy', () => {
    const source =
      "it('a', () => {});\ntest.skip('b', () => {});\nconst title = 'it(';\nvoid title;\n";
    expect(countTestCases(source)).toBe(2);
    expect(lastTestCaseStart(source)).toBe(source.indexOf("test.skip('b'"));
  });
});

describe('check-gate-integrity against a real fixture', () => {
  it('passes when the candidate only tightens the gate', () => {
    const { cwd, base } = fixture();
    try {
      // A cosmetic, non-weakening edit to a protected rule script.
      const scriptPath = path.join(cwd, 'scripts/check-qms-architecture.sh');
      writeFileSync(
        scriptPath,
        readFileSync(scriptPath, 'utf8').replace(
          'check_b_s3() {',
          '# tightened detector still active\ncheck_b_s3() {',
        ),
      );
      // Drop one grandfathered allowance (a strict tightening) while keeping
      // the fixture's own entries; no new allowance or larger limit appears.
      const baseText = readFileSync(path.join(cwd, BASELINE), 'utf8')
        .split(/\r?\n/u)
        .filter(Boolean);
      writeFileSync(
        path.join(cwd, BASELINE),
        `${baseText.slice(0, -1).join('\n')}\n`,
      );
      commit(cwd, 'test: tighten gate');
      const result = runGuard(cwd, base);
      expect(result.status).toBe(0);
      expect(result.output).toContain('did not weaken the gate');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  it('fails when a protected rule script or baseline is deleted', () => {
    const { cwd, base } = fixture();
    try {
      rmSync(path.join(cwd, 'scripts/check-metric-registration.mjs'), {
        force: true,
      });
      rmSync(path.join(cwd, BASELINE), { force: true });
      commit(cwd, 'test: delete gate assets');
      const result = runGuard(cwd, base);
      expect(result.status).toBe(1);
      expect(result.output).toContain('protected gate asset deleted');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  it('fails when a gate test loses cases', () => {
    const { cwd, base } = fixture();
    try {
      const testPath = path.join(cwd, 'scripts/check-qms-architecture.test.ts');
      const original = readFileSync(testPath, 'utf8');
      // Drop the last `it(...)` declaration, as a PR removing coverage would.
      const trimmed = original.slice(0, lastTestCaseStart(original));
      expect(trimmed.length).toBeGreaterThan(0);
      writeFileSync(testPath, trimmed);
      commit(cwd, 'test: drop a gate test case');
      const result = runGuard(cwd, base);
      expect(result.status).toBe(1);
      expect(result.output).toContain('coverage reduced');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  it('re-runs the base gate and fails when the candidate script hides a real violation', () => {
    const { cwd, base } = fixture();
    try {
      // Introduce a genuine B-S3 violation (execSync in a module)...
      write(
        cwd,
        'apps/backend/modules/hack/hack.service.ts',
        'import { execSync } from "node:child_process";\nexport const hack = () => execSync("true");\n',
      );
      // ...and neuter the candidate detector so its own run would pass.
      const scriptPath = path.join(cwd, 'scripts/check-qms-architecture.sh');
      const source = readFileSync(scriptPath, 'utf8');
      expect(source).toContain('check_b_s3() {');
      writeFileSync(
        scriptPath,
        source.replace(
          /check_b_s3\(\) \{\n(?:.*\n)*?\}\n/u,
          'check_b_s3() {\n  return 0\n}\n',
        ),
      );
      commit(cwd, 'test: weaken execSync detector');
      const result = runGuard(cwd, base);
      expect(result.status).toBe(1);
      expect(result.output).toContain('base qms-architecture gate fails');
      expect(result.output).toContain('[B-S3]');
      expect(result.output).toContain('hack.service.ts');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  it('catches a disabled changed-only rule using the requested base', () => {
    const { cwd, base } = fixture();
    try {
      const script = path.join(cwd, 'scripts/check-qms-architecture.sh');
      const source = readFileSync(script, 'utf8');
      expect(source).toContain('check_b_map1() {');
      writeFileSync(
        script,
        source.replace('check_b_map1() {', 'check_b_map1() {\n  return 0'),
      );
      write(
        cwd,
        'apps/backend/api/unmapped/index.get.ts',
        'export default () => 1;\n',
      );
      // HEAD already contains the route. Only comparison to the original base reveals it.
      commit(cwd, 'test: disable the map check and add an unmapped route');
      const result = spawnSync('node', [GUARD, '--base', base], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, BASE_REF: 'HEAD' },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'base qms-architecture-changed gate fails',
      );
      expect(result.stderr).toContain('[B-MAP1]');
      expect(result.stderr).toContain('apps/backend/api/unmapped/');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  it('fails closed on an unknown base ref', () => {
    const { cwd } = fixture();
    try {
      const result = runGuard(cwd, 'no-such-ref');
      expect(result.status).toBe(1);
      expect(result.output).toContain('cannot be resolved');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 120_000);
});
