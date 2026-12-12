import type { qms_inspection_requests as RequestRow } from '@prisma/client';

import { logApiError } from '~/utils/api-logger';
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
import { InspectionRequestDispatchService } from './inspection-request-dispatch.service';

/** Only called for freshly committed submissions or approvals, never from a client command. */
export async function tryAutoDispatch(request: RequestRow) {
  if (
    request.status !== 'SUBMITTED' ||
    request.inspectorId ||
    request.dispatchTaskId ||
    !request.partId
  )
    return null;
  const { processId, id } = request;
  const responsibilityKey = dispatchResponsibilityKey(request);
  let source = 'UNMATCHED';
  let ruleId = '';
  let reason = '未匹配启用的规则';
  try {
    const settings = await prisma.qms_auto_dispatch_settings.findUnique({
      where: { id: SETTINGS_ID },
    });
    if (!settings?.isEnabled) return null;
    const candidates = await prisma.qms_auto_dispatch_rules.findMany({
      where: {
        isEnabled: true,
        teamId: null,
        OR: [
          ...(responsibilityKey
            ? [{ responsibilityKey, processId: null }]
            : []),
          ...(processId ? [{ processId, responsibilityKey: null }] : []),
          ...(responsibilityKey && processId
            ? [{ responsibilityKey, processId }]
            : []),
        ],
      },
    });
    const rule = matchDispatchRule(candidates, {
      processId,
      responsibilityKey,
    });
    if (rule) {
      ruleId = rule.id;
      reason = '规则管理员已停用或权限不足';
      const { actor, scope } = await dispatchActor(rule.updatedBy);
      reason = '工序、班组或检验员已失效';
      const target = await resolveDispatchTarget(rule);
      reason = '任务或配置已变更，或派单执行失败';
      return await InspectionRequestDispatchService.dispatchRequest(
        null,
        id,
        { inspectorId: rule.inspectorId, priority: request.priority },
        actor,
        scope,
        {
          ruleId,
          condition: target.condition,
          version: settings.version,
          processId,
          responsibilityKey,
        },
      );
    }
  } catch (error) {
    source = 'FALLBACK';
    logApiError('inspection-auto-dispatch', error, { id });
    if (!ruleId) reason = '自动派单暂不可用';
  }

  // A concurrent human dispatch wins. Never overwrite its history or send a pending alert.
  try {
    const entry = {
      at: new Date().toISOString(),
      source,
      ruleId,
      reason,
    };
    const where = {
      id,
      isDeleted: false,
      inspectorId: null,
      dispatchTaskId: null,
      status: 'SUBMITTED' as const,
      updatedAt: request.updatedAt,
    };
    const result = await prisma.qms_inspection_requests.updateMany({
      where,
      data: { dispatchHistory: [entry] },
    });
    if (!result.count) return { skipped: true as const };
  } catch (error) {
    logApiError('inspection-auto-dispatch-fallback', error, { id });
  }
  return null;
}
