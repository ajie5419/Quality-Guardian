import type { Prisma } from '@prisma/client';
import type { EventHandlerRequest, H3Event } from 'h3';

import { getHeader } from 'h3';
import { SystemLogService } from '~/modules/system-log/system-log.service';
import { logApiError } from '~/utils/api-logger';

type AuditAction =
  | 'CREATE'
  | 'DELETE'
  | 'EXPORT'
  | 'READ'
  | 'RESTORE'
  | 'UPDATE';

interface BusinessAuditLogParams {
  action: AuditAction;
  detailsTemplate: string;
  detailsVariables: Record<string, unknown>;
  targetId: string;
  targetType: string;
  userId?: number | string;
}

function resolveRequestIp(event: H3Event<EventHandlerRequest> | null) {
  if (!event) return 'telegram-webhook';
  const forwardedFor = getHeader(event, 'x-forwarded-for');
  const realIp = getHeader(event, 'x-real-ip');
  const socketIp = event.node.req.socket.remoteAddress;
  return String(forwardedFor || realIp || socketIp || 'Unknown')
    .split(',')[0]
    .trim();
}

export async function recordBusinessAuditLog(
  event: H3Event<EventHandlerRequest> | null,
  params: BusinessAuditLogParams,
  tx?: Prisma.TransactionClient,
) {
  if (params.userId === undefined || params.userId === null) return;

  try {
    const entry = {
      action: params.action,
      detailsTemplate: params.detailsTemplate,
      detailsVariables: params.detailsVariables,
      ipAddress: resolveRequestIp(event),
      targetId: params.targetId,
      targetType: params.targetType,
      userAgent: event
        ? getHeader(event, 'user-agent') || 'Unknown'
        : 'telegram-webhook',
      userId: String(params.userId),
    };
    await (tx
      ? SystemLogService.recordAuditLog(entry, tx)
      : SystemLogService.recordAuditLog(entry));
  } catch (error) {
    if (tx) throw error;
    logApiError('audit-log', error);
  }
}
