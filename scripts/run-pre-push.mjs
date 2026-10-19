import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { executeChecks, planChecks } from './check-daily.mjs';

const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const zeroOid = /^0+$/;
const paths = (value) => value.split('\0').filter(Boolean);
const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });

function hasObject(cwd, oid) {
  try {
    git(cwd, 'cat-file', '-e', `${oid}^{commit}`);
    return true;
  } catch {
    return false;
  }
}

function mergeBase(cwd, ref, oid) {
  try {
    return git(cwd, 'merge-base', ref, oid).trim();
  } catch {
    return undefined;
  }
}

/**
 * Existing branches use their exact remote object. New branches compare with
 * an available main/default merge-base; missing history remains unproven.
 */
function resolveBase(cwd, localOid, remoteOid, notes) {
  if (zeroOid.test(remoteOid)) {
    notes.push('新分支或远端无历史；按可用的 main/default 合并基准推导范围。');
  } else if (hasObject(cwd, remoteOid)) {
    return remoteOid;
  } else {
    notes.push(`远端对象 ${remoteOid.slice(0, 8)} 本地不可用；需补齐历史。`);
    return undefined;
  }
  // origin/HEAD records the remote default; main/master are local fallbacks.
  for (const ref of [
    'origin/HEAD',
    'origin/main',
    'origin/master',
    'main',
    'master',
  ]) {
    const base = mergeBase(cwd, ref, localOid);
    if (base) return base;
  }
  return undefined;
}

/**
 * Collect every path Git reports in its pre-push updates. Updates arrive as
 * four fields (local ref, local oid, remote ref, remote oid); all of them
 * contribute, including deletions and renames (recorded as old plus new path
 * because renaming is disabled in the diff). Unsupported or unprovable input
 * is reported as an explicit limitation instead of a repository-wide fallback.
 */
export function collectPushChanges(input, cwd = process.cwd()) {
  const files = new Set();
  const notes = [];
  const note = (text) => {
    if (!notes.includes(text)) notes.push(text);
  };
  let uncertain = false;
  let head;
  try {
    head = git(cwd, 'rev-parse', 'HEAD').trim();
  } catch {
    head = undefined;
  }

  const lines = input.split('\n').filter((line) => line.trim());
  if (lines.length === 0) {
    uncertain = true;
    note('未收到 Git 推送范围；不能按工作区可见路径代替推送范围。');
  }

  for (const line of lines) {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4) {
      uncertain = true;
      notes.push(`无法解析的推送行：${line.trim().slice(0, 80)}`);
      continue;
    }
    const [localRef, localOid, remoteRef, remoteOid] = fields;
    if (
      !localRef.startsWith('refs/heads/') ||
      !remoteRef.startsWith('refs/heads/')
    ) {
      uncertain = true;
      notes.push(`非分支推送（${localRef}）不参与路径归类，请人工确认影响面。`);
      continue;
    }
    if (!oidPattern.test(localOid) || !oidPattern.test(remoteOid)) {
      uncertain = true;
      notes.push(`推送对象格式无法识别：${localRef}`);
      continue;
    }
    if (localOid !== head) {
      uncertain = true;
      notes.push(
        `推送对象 ${localOid.slice(0, 8)} 不是当前 HEAD；检出内容可能与该提交不一致。`,
      );
    }
    if (!hasObject(cwd, localOid)) {
      uncertain = true;
      notes.push(
        `本地缺少推送对象 ${localOid.slice(0, 8)}；无法计算推送范围。`,
      );
      continue;
    }
    const base = resolveBase(cwd, localOid, remoteOid, notes);
    if (!base) {
      uncertain = true;
      notes.push(`找不到 ${localOid.slice(0, 8)} 的比较基准。`);
      continue;
    }
    try {
      git(cwd, 'merge-base', '--is-ancestor', base, localOid);
    } catch {
      uncertain = true;
      notes.push(`基准 ${base.slice(0, 8)} 不是推送对象的祖先，范围不可信。`);
      continue;
    }
    for (const file of paths(
      git(
        cwd,
        'diff',
        '--name-only',
        '--no-renames',
        '-z',
        base,
        localOid,
        '--',
      ),
    )) {
      files.add(file);
    }
  }
  try {
    const worktree = [
      ...paths(
        git(cwd, 'diff', '--name-only', '--no-renames', '-z', 'HEAD', '--'),
      ),
      ...paths(git(cwd, 'ls-files', '--others', '--exclude-standard', '-z')),
    ];
    if (worktree.length > 0) {
      notes.push('工作区仍包含未提交或未跟踪改动，已一并纳入计划。');
      for (const file of worktree) files.add(file);
    }
  } catch {
    uncertain = true;
    notes.push('无法读取工作区改动；未提交范围不能证明。');
  }

  return { files: [...files].sort(), notes, uncertain };
}

/**
 * Run the shared plan for the pushed range. A push whose full range cannot be
 * established fails explicitly instead of validating only the visible paths.
 * Any failing check keeps its own exit code.
 */
export function runChecks(input, options = {}) {
  const root = options.root ?? process.cwd();
  const { files, notes, uncertain } = collectPushChanges(input, root);
  const plan = planChecks(files, root, { uncertain, notes });

  console.log(
    `[pre-push] 改动 ${files.length} 个文件；类型：${plan.kinds.join('、') || '无'}`,
  );
  for (const note of plan.notes) console.log(`[pre-push] note: ${note}`);
  if (uncertain) {
    console.error(
      '[pre-push] 无法确认本次推送的完整范围；已阻断推送。请修正推送参数或补齐本地历史后重试，不能只按可见路径放行。',
    );
    return 2;
  }
  console.log(
    `[pre-push] plan: ${plan.commands.join(' | ') || '无（没有可验证的改动）'}`,
  );
  if (plan.commands.length === 0) return 0;

  const result = executeChecks(plan.commands, { root, streamOutput: true });
  const failed = result.results.find((item) => item.status === 'FAIL');
  return result.allPassed ? 0 : failed?.exitCode || 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const input = process.stdin.isTTY ? '' : readFileSync(0, 'utf8');
  process.exitCode = runChecks(input);
}
