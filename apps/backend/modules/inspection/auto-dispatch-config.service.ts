import type { H3Event } from 'h3';
import type { UserSession } from '~/utils/jwt-utils';

import { isSystemAdmin } from '@qgs/shared';
import { DataScopeService } from '~/modules/data-scope';
import { DictionaryService } from '~/modules/dictionary';
import { ProcessMasterService } from '~/modules/process-master';
import { RbacService } from '~/modules/rbac';
import { recordBusinessAuditLog } from '~/modules/system-log';
import { UserService } from '~/modules/user';
import { logApiError } from '~/utils/api-logger';
import { BusinessError } from '~/utils/business-error';
import prisma from '~/utils/prisma';

import { autoDispatchCommand, matchDispatchRule } from './auto-dispatch-rules';
import { InspectionRequestDispatchService } from './inspection-request-dispatch.service';

export const SETTINGS_ID = 'inspection';

/** Global rules require a live administrator with full dispatch scope. */
export async function dispatchActor(id: string) {
  const [account, roles, scope] = await Promise.all([
    UserService.findActiveDispatchActor(id),
    RbacService.getUserRoles(id),
    DataScopeService.getScopeForModule(id, 'inspection'),
  ]);
  const names = roles
    .filter((r) => !r.isDeleted && r.status === 1)
    .map((r) => r.name);
  if (
    !account ||
    account.id !== id ||
    !isSystemAdmin({ roles: names }) ||
    scope.scopeType !== 'ALL'
  ) {
    throw new BusinessError(
      'FORBIDDEN',
      '仅有全部报检数据权限的管理员可管理自动派单',
      403,
    );
  }
  const actor: UserSession = {
    ...account,
    realName: account.realName || account.username,
    roles: names,
  };
  await InspectionRequestDispatchService.ensureDispatchPermission(actor);
  return { actor, scope: { ...scope, module: 'inspection' } };
}

export async function readAutoDispatchConfig(user: UserSession) {
  await dispatchActor(String(user.id));
  const [[settings, rules], processes, teams, inspectors] = await Promise.all([
    prisma.$transaction([
      prisma.qms_auto_dispatch_settings.findUnique({
        where: { id: SETTINGS_ID },
      }),
      prisma.qms_auto_dispatch_rules.findMany({
        orderBy: { createdAt: 'desc' },
      }),
    ]),
    ProcessMasterService.listActiveOptions(),
    DictionaryService.listActiveTeams(),
    UserService.listDispatchInspectors(),
  ]);
  return {
    isEnabled: settings?.isEnabled ?? false,
    version: settings?.version ?? 0,
    rules,
    processes: processes.map((p) => ({ value: p.id, label: p.name })),
    teams: teams.map((t) => ({ value: t.id, label: t.dictKey })),
    inspectors: inspectors.map((i) => ({
      value: i.id,
      label: i.realName ? `${i.realName} (${i.username})` : i.username,
    })),
  };
}

export async function resolveDispatchTarget(rule: {
  inspectorId: string;
  processId: null | string;
  teamId: null | string;
}) {
  const [process, teams, inspectors] = await Promise.all([
    rule.processId ? ProcessMasterService.findActiveById(rule.processId) : null,
    rule.teamId ? DictionaryService.listActiveTeams(rule.teamId) : [],
    UserService.listDispatchInspectors(rule.inspectorId),
  ]);
  const inspector = inspectors.find((i) => i.id === rule.inspectorId);
  if (
    !inspector ||
    (rule.processId && process?.id !== rule.processId) ||
    (rule.teamId && teams[0]?.id !== rule.teamId)
  ) {
    throw new BusinessError(
      'BAD_REQUEST',
      '工序、班组或检验员已失效，请重新选择',
      400,
    );
  }
  return {
    condition: [process?.name, teams[0]?.dictKey].filter(Boolean).join(' + '),
    inspector: inspector.realName || inspector.username,
  };
}

export async function changeAutoDispatch(
  event: H3Event,
  user: UserSession,
  body: unknown,
) {
  const { actor } = await dispatchActor(String(user.id));
  const parsed = autoDispatchCommand.safeParse(body);
  if (!parsed.success)
    throw new BusinessError('BAD_REQUEST', '自动派单参数无效', 400);
  const cmd = parsed.data;
  if ('processId' in cmd && !cmd.processId && !cmd.teamId)
    throw new BusinessError('BAD_REQUEST', '请至少选择工序或班组', 400);
  if (cmd.action === 'preview') {
    const rule = matchDispatchRule(
      await prisma.qms_auto_dispatch_rules.findMany({
        where: { isEnabled: true },
      }),
      cmd,
    );
    if (!rule) return { message: '未匹配，将转人工派单' };
    try {
      await dispatchActor(rule.updatedBy);
      const target = await resolveDispatchTarget(rule);
      return {
        message: `命中「${target.condition}」，将派给 ${target.inspector}`,
      };
    } catch (error) {
      logApiError('auto-dispatch-preview', error, undefined, event);
      if (error instanceof BusinessError)
        return { message: `${error.message}，将转人工派单` };
      throw error;
    }
  }
  if (cmd.action === 'save' && cmd.isEnabled)
    await resolveDispatchTarget({
      processId: cmd.processId,
      teamId: cmd.teamId,
      inspectorId: cmd.inspectorId,
    });
  const updatedBy = String(actor.id);
  const targetId = await prisma.$transaction(async (tx) => {
    // Serialize changes before checking nullable conditions (MySQL permits
    // duplicate NULLs in composite unique keys). Reject stale admin pages.
    await tx.qms_auto_dispatch_settings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, updatedBy },
      update: {},
    });
    const result = await tx.qms_auto_dispatch_settings.updateMany({
      where: { id: SETTINGS_ID, version: cmd.version },
      data: {
        version: { increment: 1 },
        updatedBy,
        ...(cmd.action === 'switch' ? { isEnabled: cmd.isEnabled } : {}),
      },
    });
    if (!result.count)
      throw new BusinessError('CONFLICT', '配置已变更，请刷新后重试', 409);
    if (cmd.action === 'switch') return SETTINGS_ID;
    const rules = tx.qms_auto_dispatch_rules;
    if (cmd.id && !(await rules.findUnique({ where: { id: cmd.id } })))
      throw new BusinessError('NOT_FOUND', '规则不存在', 404);
    if (cmd.action === 'delete') {
      await rules.delete({ where: { id: cmd.id } });
      return cmd.id;
    }
    const { processId, teamId, inspectorId, isEnabled, remark } = cmd;
    if (
      isEnabled &&
      (await rules.findFirst({
        where: {
          processId,
          teamId,
          isEnabled,
          ...(cmd.id ? { NOT: { id: cmd.id } } : {}),
        },
      }))
    ) {
      throw new BusinessError('CONFLICT', '已存在相同条件的启用规则', 409);
    }
    const data = {
      processId,
      teamId,
      inspectorId,
      isEnabled,
      remark,
      updatedBy,
    };
    const saved = cmd.id
      ? await rules.update({ where: { id: cmd.id }, data })
      : await rules.create({ data: { ...data, createdBy: updatedBy } });
    return saved.id;
  });
  const saveAction = cmd.action === 'save' && !cmd.id ? 'CREATE' : 'UPDATE';
  await recordBusinessAuditLog(event, {
    action: cmd.action === 'delete' ? 'DELETE' : saveAction,
    targetType: 'inspection_auto_dispatch',
    targetId,
    userId: actor.id,
    detailsTemplate: '自动派单设置：{{operation}}',
    detailsVariables: { operation: JSON.stringify(cmd) },
  });
  return { success: true };
}
