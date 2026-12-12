#!/usr/bin/env node

/**
 * Gate-integrity guard.
 *
 * A required check must not measure itself with a ruler the PR is allowed to
 * edit. CI checks out the candidate code and runs the candidate's own gate
 * scripts, baselines and tests, so a PR can weaken a rule, raise a baseline or
 * delete a test and still pass. This guard protects the gate itself:
 *
 *   1. Protected assets (rule scripts, the architecture baseline, gate tests)
 *      that a PR deletes are a failure.
 *   2. The architecture baseline may not be loosened: a new allowance or a
 *      larger limit fails.
 *   3. Gate test files may not lose test cases.
 *   4. When a protected rule script or the baseline changes, the canonical
 *      gate scripts are re-run from the BASE ref against the candidate tree.
 *      If the base ruler now reports a violation the candidate gate hides, the
 *      candidate weakened the gate and the check fails.
 *
 * Everything is fail-closed: an unknown base ref, a missing tool, or an
 * inability to re-run the gates is a failure, never a silent pass.
 *
 * Usage: node scripts/check-gate-integrity.mjs [--base <ref>]
 *   --base defaults to origin/main, else main.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const BASELINE = 'scripts/qms-architecture-baseline.txt';

/** Rule scripts, helpers and the baseline that define the architecture gate. */
const GATE_SCRIPTS = [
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
];

/** Gate tests whose cases lock the checks in place. */
const GATE_TESTS = [
  'scripts/ci-gate.test.ts',
  'scripts/check-qms-architecture.test.ts',
  'scripts/check-docs-drift.test.ts',
  'scripts/check-metric-governance.test.ts',
  'scripts/check-gate-integrity.test.ts',
];

/**
 * Canonical gates that can be re-run from the base ref against the candidate
 * tree. Each entry names the inputs it needs in the candidate checkout; a gate
 * runs only when its inputs exist, and at least one gate must run.
 */
const REHEARSABLE_GATES = [
  {
    label: 'prisma-migration',
    inputs: [
      'apps/backend/prisma/schema.prisma',
      'apps/backend/prisma/migrations',
    ],
    command: (candidateRoot, baseAssetDir, baseRef) => ({
      argv: [
        'bash',
        path.join(baseAssetDir, 'check-prisma-migration.sh'),
        baseRef,
      ],
      env: {},
      cwd: candidateRoot,
    }),
  },
  // B-MAP1 and B-GF only run in changed mode. Pin their diff to --base
  // even when the caller has an unrelated BASE_REF in the environment.
  ...['--all', '--changed'].map((scope) => ({
    label: scope === '--all' ? 'qms-architecture' : 'qms-architecture-changed',
    inputs: ['apps/backend/modules', 'apps/web-antd/src/views/qms'],
    command: (candidateRoot, baseAssetDir, baseRef) => ({
      argv: [
        'bash',
        path.join(baseAssetDir, 'check-qms-architecture.sh'),
        scope,
      ],
      env: {
        BASE_REF: baseRef,
        QMS_ARCH_ROOT_DIR: candidateRoot,
        QMS_ARCH_BASELINE: path.join(baseAssetDir, path.basename(BASELINE)),
      },
      cwd: candidateRoot,
    }),
  })),
  {
    label: 'metric-governance',
    inputs: ['apps/backend/prisma/schema.prisma'],
    command: (candidateRoot, baseAssetDir) => ({
      argv: [
        process.execPath,
        path.join(baseAssetDir, 'check-metric-governance.mjs'),
        '--root',
        candidateRoot,
      ],
      env: {},
      cwd: candidateRoot,
    }),
  },
  {
    label: 'docs-drift',
    inputs: ['PROJECT_STATE.md', 'code_map.md'],
    command: (candidateRoot, baseAssetDir) => ({
      argv: ['bash', path.join(baseAssetDir, 'check-docs-drift.sh')],
      env: {},
      // docs-drift derives its root from its own path, so the overlay's
      // symlinked PROJECT_STATE.md / code_map.md / apps resolve to the candidate.
      cwd: baseAssetDir,
    }),
  },
];

const HELP = `Usage: node scripts/check-gate-integrity.mjs [--base <ref>]

Re-runs the canonical gate scripts from <ref> against this working tree and
fails when the gate itself was weakened (rule script edited, baseline raised,
gate test deleted). Unknown bases and missing tools fail closed.`;

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function git(root, args) {
  const result = run('git', ['-C', root, ...args]);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

/** Working-tree content of a path, or null when the file does not exist. */
function readWorktree(root, file) {
  const absolute = path.join(root, file);
  return existsSync(absolute) ? readFileSync(absolute, 'utf8') : null;
}

/** Content of a path at a ref, or null when it does not exist there. */
function readRef(root, ref, file) {
  const result = run('git', ['-C', root, 'show', `${ref}:${file}`]);
  return result.status === 0 ? result.stdout : null;
}

function parseArgs(argv) {
  let base = '';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${HELP}\n`);
      process.exit(0);
    } else if (arg === '--base') {
      base = argv[index + 1] ?? '';
      index += 1;
    } else if (arg.startsWith('--base=')) {
      base = arg.slice('--base='.length);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { base };
}

function resolveBaseRef(root, requested) {
  if (requested) return requested;
  for (const candidate of ['origin/main', 'main']) {
    if (
      run('git', ['-C', root, 'rev-parse', '--verify', `${candidate}^{commit}`])
        .status === 0
    ) {
      return candidate;
    }
  }
  return 'origin/main';
}

/** Parse `rule|path|value` baseline lines into a keyed map. */
export function parseBaseline(text) {
  const entries = new Map();
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const [rule, file, ...rest] = line.split('|');
    if (!rule || !file) continue;
    // Four-column rows distinguish several violations in the same file.
    const limit = rest.pop() ?? '';
    entries.set([rule, file, ...rest].join('|'), limit);
  }
  return entries;
}

/** Report allowances the candidate added or limits it raised (i.e. loosened). */
export function baselineLoosening(baseText, candidateText) {
  const base = parseBaseline(baseText);
  const candidate = parseBaseline(candidateText);
  const findings = [];
  for (const [key, value] of candidate) {
    if (!base.has(key)) {
      findings.push(`new allowance "${key}|${value}"`);
      continue;
    }
    const before = Number.parseInt(base.get(key), 10);
    const after = Number.parseInt(value, 10);
    if (Number.isFinite(before) && Number.isFinite(after) && after > before) {
      findings.push(`raised limit "${key}": ${before} -> ${after}`);
    }
  }
  return findings;
}

/**
 * Count line-leading `it(`/`test(` declarations as a coverage proxy. Anchoring
 * to the start of a line avoids matching the word "it(" inside strings or
 * comments, which would otherwise inflate the count.
 */
export function countTestCases(text) {
  return [...text.matchAll(/^[ \t]*(?:it|test)(?:\.\w+)*\s*\(/gmu)].length;
}

/** Byte offset where the last line-leading `it(`/`test(` declaration begins. */
export function lastTestCaseStart(text) {
  const matches = [...text.matchAll(/^[ \t]*(?:it|test)(?:\.\w+)*\s*\(/gmu)];
  return matches.length > 0 ? matches.at(-1).index : -1;
}

/**
 * Overlay the candidate tree with the base-ref protected assets: symlink every
 * top-level entry, then lay down the base version of scripts/ gate assets.
 * Assets are enumerated from the BASE ref, so ruler files the candidate deleted
 * are still present when the base gate runs. Running the base gates from here
 * measures the candidate source with the base ruler.
 */
function buildOverlay(root, baseRef) {
  const overlay = mkdtempSync(path.join(tmpdir(), 'qg-gate-integrity-'));
  const assetDir = path.join(overlay, 'scripts');
  mkdirSync(assetDir, { recursive: true });
  for (const entry of readdirSync(root)) {
    if (entry === 'scripts') continue;
    symlinkSync(path.join(root, entry), path.join(overlay, entry));
  }

  const baseScripts = git(root, [
    'ls-tree',
    '--name-only',
    `${baseRef}:scripts`,
  ])
    .split('\n')
    .filter(Boolean);
  const candidateScripts = new Set(readdirSync(path.join(root, 'scripts')));
  const protectedSet = new Set([
    ...GATE_SCRIPTS,
    ...GATE_TESTS.map((test) => path.basename(test)),
  ]);
  let baseAssets = 0;
  for (const entry of baseScripts) {
    const relative = `scripts/${entry}`;
    if (GATE_SCRIPTS.includes(entry) || relative === BASELINE) {
      const content = readRef(root, baseRef, relative);
      if (content === null) {
        rmSync(overlay, { recursive: true, force: true });
        throw new Error(
          `protected asset ${relative} is missing at base ref ${baseRef}`,
        );
      }
      writeFileSync(path.join(assetDir, entry), content);
      baseAssets += 1;
    } else if (candidateScripts.has(entry) && !protectedSet.has(entry)) {
      symlinkSync(
        path.join(root, 'scripts', entry),
        path.join(assetDir, entry),
      );
    }
  }
  // Gate tests are placed from the base ref too, so a weakened test cannot pass
  // silently while the guard is running.
  for (const test of GATE_TESTS) {
    const content = readRef(root, baseRef, test);
    if (content === null) continue;
    const target = path.join(overlay, test);
    mkdirSync(path.dirname(target), { recursive: true });
    if (existsSync(target)) rmSync(target, { force: true });
    writeFileSync(target, content);
  }
  if (baseAssets === 0) {
    rmSync(overlay, { recursive: true, force: true });
    throw new Error(`no protected gate assets found at base ref ${baseRef}`);
  }
  return { overlay, assetDir };
}

function main() {
  const root = process.cwd();
  const { base } = parseArgs(process.argv.slice(2));
  const baseRef = resolveBaseRef(root, base);

  const failures = [];
  const notes = [];

  if (
    run('git', ['-C', root, 'rev-parse', '--verify', `${baseRef}^{commit}`])
      .status !== 0
  ) {
    process.stderr.write(
      `[gate-integrity] FAILED: base ref "${baseRef}" cannot be resolved; refusing to skip.\n`,
    );
    process.exitCode = 1;
    return;
  }
  if (run('git', ['-C', root, 'merge-base', baseRef, 'HEAD']).status !== 0) {
    process.stderr.write(
      `[gate-integrity] FAILED: cannot resolve merge-base with "${baseRef}"; refusing to skip.\n`,
    );
    process.exitCode = 1;
    return;
  }

  const protectedFiles = [
    ...GATE_SCRIPTS.map((name) => `scripts/${name}`),
    BASELINE,
  ];

  // 1. Protected assets must not be deleted.
  for (const file of protectedFiles) {
    if (readWorktree(root, file) === null) {
      failures.push(`protected gate asset deleted: ${file}`);
    }
  }

  // 2. The architecture baseline must not be loosened.
  const baseBaseline = readRef(root, baseRef, BASELINE);
  const candidateBaseline = readWorktree(root, BASELINE);
  if (baseBaseline !== null && candidateBaseline !== null) {
    for (const finding of baselineLoosening(baseBaseline, candidateBaseline)) {
      failures.push(`architecture baseline loosened: ${finding}`);
    }
  }

  // 3. Gate tests must not lose cases.
  for (const test of GATE_TESTS) {
    const before = readRef(root, baseRef, test);
    const after = readWorktree(root, test);
    if (before === null) continue;
    if (after === null) {
      failures.push(`gate test deleted: ${test}`);
      continue;
    }
    const beforeCount = countTestCases(before);
    const afterCount = countTestCases(after);
    if (afterCount < beforeCount) {
      failures.push(
        `gate test coverage reduced: ${test} (${beforeCount} -> ${afterCount} cases)`,
      );
    }
  }

  // 4. Re-run the canonical gates from the base ref against this tree when a
  //    protected rule script or the baseline changed.
  const changedGateInputs = [...protectedFiles].filter((file) => {
    const before = readRef(root, baseRef, file);
    const after = readWorktree(root, file);
    return before !== after && before !== null;
  });

  if (changedGateInputs.length > 0) {
    let overlay;
    try {
      ({ overlay } = buildOverlay(root, baseRef));
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
      overlay = null;
    }
    if (overlay) {
      try {
        let ranGates = 0;
        for (const gate of REHEARSABLE_GATES) {
          if (!gate.inputs.every((input) => existsSync(path.join(root, input))))
            continue;
          const { argv, env, cwd } = gate.command(
            root,
            path.join(overlay, 'scripts'),
            baseRef,
          );
          const result = run(argv[0], argv.slice(1), {
            cwd,
            env: { ...process.env, ...env },
          });
          ranGates += 1;
          if (result.status !== 0) {
            const output = `${result.stdout}${result.stderr}`.trim();
            failures.push(
              `base ${gate.label} gate fails on this tree: ${output.split('\n').slice(-20).join('\n')}`,
            );
          }
        }
        if (ranGates === 0) {
          failures.push(
            'no canonical gate could be re-run against this tree; cannot verify gate integrity.',
          );
        } else {
          notes.push(
            `re-ran ${ranGates} base gate(s): ${changedGateInputs.join(', ')}`,
          );
        }
      } finally {
        rmSync(overlay, { recursive: true, force: true });
      }
    }
  } else {
    notes.push('no protected gate asset changed; skipped base-gate re-run');
  }

  if (failures.length > 0) {
    process.stderr.write('[gate-integrity] FAILED:\n');
    for (const failure of failures) process.stderr.write(`  - ${failure}\n`);
    process.exitCode = 1;
    return;
  }
  for (const note of notes) process.stdout.write(`[gate-integrity] ${note}\n`);
  process.stdout.write(
    '[gate-integrity] gate assets intact; candidate did not weaken the gate.\n',
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `[gate-integrity] FAILED: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}
