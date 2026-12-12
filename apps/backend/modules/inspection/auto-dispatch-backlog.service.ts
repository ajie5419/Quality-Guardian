import type { qms_auto_dispatch_rules as Rule } from '@prisma/client';
import type { H3Event } from 'h3';
import type { UserSession } from '~/utils/jwt-utils';

import { z } from 'zod';
import { PartMasterService } from '~/modules/part-master';
import { recordBusinessAuditLog } from '~/modules/system-log';
import { logApiError } from '~/utils/api-logger';
import { BusinessError } from '~/utils/business-error';
import prisma from '~/utils/prisma';

import {
  dispatchActor,
  resolveDispatchTarget,
  SETTINGS_ID,
} from './auto-dispatch-config.service';
import {
  dispatchResponsibilityKey,
  matchDispatchRule,
} from './auto-dispatch-rules';
import { tryAutoDispatch } from './auto-dispatch.service';
import { requireMaterialApproval } from './auto-material.service';
import { buildScopedInspectionRequestWhere } from './inspection-request-scope';

const limit = 20;
const id = z.string().min(1).max(191);
const snapshot = z
  .object({
    id,
    updatedAt: z.string().datetime(),
    ruleId: id,
    approve: z.boolean(),
  })
  .strict();
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview'), after: id.optional() }).strict(),
  z
    .object({
      action: z.literal('execute'),
      confirmed: z.literal(true),
      version: z.number().int().nonnegative(),
      notify: z.boolean(),
      items: z.array(snapshot).min(1).max(limit),
    })
    .strict(),
]);
type Command = z.infer<typeof schema>;
type Access = Awaited<ReturnType<typeof dispatchActor>>;

async function loadRows(access: Access, cmd: Command) {
  const where = await buildScopedInspectionRequestWhere(
    {
      isDeleted: false,
      status: 'SUBMITTED',
      inspectorId: null,
      dispatchTaskId: null,
    },
    {
      user: {
        userId: String(access.actor.id),
        username: access.actor.username,
      },
      dataScope: access.scope,
    },
  );
  // Keyset pagination remains stable after the current batch leaves the queue.
  const cursor =
    cmd.action === 'preview' && cmd.after ? { id: { gt: cmd.after } } : {};
  const filter =
    cmd.action === 'execute'
      ? { id: { in: cmd.items.map((item) => item.id) } }
      : cursor;
  const rows = await prisma.qms_inspection_requests.findMany({
    where: { AND: [where, filter] },
    orderBy: { id: 'asc' },
    take: limit + 1,
    include: {
      materialRequest: { select: { requestedName: true, status: true } },
    },
  });
  const total =
    cmd.action === 'preview'
      ? await prisma.qms_inspection_requests.count({ where })
      : rows.length;
  return {
    rows: rows.slice(0, limit),
    total,
    next: rows.length > limit ? rows[limit - 1]?.id : null,
  };
}
type Row = Awaited<ReturnType<typeof loadRows>>['rows'][number];

async function previewRow(row: Row, rules: Rule[], operator: string) {
  const rule = matchDispatchRule(rules, {
    processId: row.processId,
    responsibilityKey: dispatchResponsibilityKey(row),
  });
  const base = {
    id: row.id,
    requestNo: row.requestNo,
    partName: row.partName,
    updatedAt: row.updatedAt.toISOString(),
  };
  if (!rule) return { ...base, reason: '未匹配规则' };
  try {
    await dispatchActor(rule.updatedBy);
    const target = await resolveDispatchTarget(rule);
    const application = row.materialRequest;
    const approve = application?.status === 'PENDING';
    if (approve) {
      if (
        !rule.isAutoApprovalEnabled ||
        row.category !== 'INCOMING' ||
        row.partId
      )
        return { ...base, reason: '需人工审核物料' };
      await requireMaterialApproval(operator);
      await requireMaterialApproval(rule.updatedBy);
      await PartMasterService.inspectAutomaticName(application.requestedName);
    } else {
      if (!row.partId || application?.status === 'REJECTED')
        return { ...base, reason: '物料不可用' };
      await PartMasterService.assertActive(row.partId);
    }
    return {
      ...base,
      ruleId: rule.id,
      approve,
      inspector: target.inspector,
      condition: target.condition,
      reason: '',
    };
  } catch (error) {
    logApiError('backlog-preview', error, { id: row.id });
    if (error instanceof BusinessError)
      return { ...base, reason: error.message };
    throw error;
  }
}

async function execute(
  event: H3Event,
  operator: string,
  rows: Row[],
  cmd: Extract<Command, { action?: 'execute' }>,
) {
  if (cmd.items.some((item) => item.approve))
    await requireMaterialApproval(operator);
  const completed: string[] = [];
  const approved: string[] = [];
  for (const row of rows) {
    const item = cmd.items.find((candidate) => candidate.id === row.id);
    if (
      !item ||
      item.updatedAt !== row.updatedAt.toISOString() ||
      item.approve !== (row.materialRequest?.status === 'PENDING')
    )
      continue;
    const result = await tryAutoDispatch(row, {
      version: cmd.version,
      notify: cmd.notify,
      ruleId: item.ruleId,
    });
    if (result && !('skipped' in result)) {
      completed.push(row.id);
      if (item.approve) approved.push(row.id);
    }
  }
  await recordBusinessAuditLog(event, {
    action: 'UPDATE',
    userId: operator,
    targetType: 'inspection_auto_dispatch',
    targetId: 'backlog',
    detailsTemplate:
      '历史派单，规则版本 {{version}}，确认 {{total}}，已派 {{count}}，审批 {{approved}}，微信通知 {{notify}}，任务 {{ids}}',
    detailsVariables: {
      version: cmd.version,
      total: cmd.items.length,
      count: completed.length,
      approved: approved.length,
      notify: cmd.notify ? '开启' : '关闭',
      ids: completed.join(','),
    },
  });
  return {
    completed,
    approved: approved.length,
    skipped: cmd.items.length - completed.length,
  };
}

export async function dispatchBacklog(
  event: H3Event,
  user: UserSession,
  body: unknown,
) {
  const access = await dispatchActor(String(user.id));
  const operator = String(access.actor.id);
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new BusinessError('BAD_REQUEST', '请预览并确认本批待派单', 400);
  const cmd = parsed.data;
  const settings = await prisma.qms_auto_dispatch_settings.findUnique({
    where: { id: SETTINGS_ID },
  });
  if (!settings?.isEnabled)
    throw new BusinessError('CONFLICT', '请先开启自动派单', 409);
  if (cmd.action === 'execute' && settings.version !== cmd.version)
    throw new BusinessError('CONFLICT', '规则已变化，请重新预览', 409);
  const { rows, total, next } = await loadRows(access, cmd);
  if (cmd.action === 'execute') return execute(event, operator, rows, cmd);
  const rules = await prisma.qms_auto_dispatch_rules.findMany({
    where: { isEnabled: true, teamId: null },
  });
  const items = [];
  for (const row of rows) items.push(await previewRow(row, rules, operator));
  return { version: settings.version, total, next, items };
}
