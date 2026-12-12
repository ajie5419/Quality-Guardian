import type { H3Event } from 'h3';
import type { UserSession } from '~/utils/jwt-utils';

import { z } from 'zod';
import { RbacService } from '~/modules/rbac';
import { recordBusinessAuditLog } from '~/modules/system-log';
import { BusinessError } from '~/utils/business-error';
import prisma from '~/utils/prisma';

import { readWorkOrderOwner } from './work-order-owner.service';

const command = z
  .object({
    confirmed: z.literal(true),
    isEnabled: z.boolean(),
    version: z.number().int().nonnegative(),
  })
  .strict();

async function checkAdmin(user: UserSession) {
  const userId = String(user.userId || user.id);
  const roles = await RbacService.getUserRoles(userId);
  if (
    !roles.some(
      (role) =>
        !role.isDeleted &&
        role.status === 1 &&
        ['admin', 'super', 'super admin'].includes(
          role.name.trim().toLowerCase(),
        ),
    )
  ) {
    throw new BusinessError('FORBIDDEN', '仅系统管理员可管理工单接管设置', 403);
  }
  return userId;
}

export async function getWorkOrderSwitch(user: UserSession) {
  await checkAdmin(user);
  const { isEnabled, version } = await readWorkOrderOwner();
  return { isEnabled, version };
}

export async function changeWorkOrderSwitch(
  event: H3Event,
  user: UserSession,
  body: unknown,
) {
  const userId = await checkAdmin(user);
  const parsed = command.safeParse(body);
  if (!parsed.success)
    throw new BusinessError('BAD_REQUEST', '请确认切换工单维护方', 400);
  const { version, isEnabled } = parsed.data;
  const { id } = await readWorkOrderOwner();
  return prisma.$transaction(async (tx) => {
    const result = await tx.qms_work_order_settings.updateMany({
      where: { id, version, isEnabled: !isEnabled },
      data: { isEnabled, version: { increment: 1 }, updatedBy: userId },
    });
    if (!result.count)
      throw new BusinessError('CONFLICT', '配置已变化，请刷新后重试', 409);
    await recordBusinessAuditLog(
      event,
      {
        userId,
        action: 'UPDATE',
        targetType: 'work_order_settings',
        targetId: id,
        detailsTemplate: '工单维护方从 {{before}} 切换为 {{after}}',
        detailsVariables: {
          before: isEnabled ? 'QMS' : '履约系统',
          after: isEnabled ? '履约系统' : 'QMS',
        },
      },
      tx,
    );
    return { isEnabled, version: version + 1 };
  });
}
