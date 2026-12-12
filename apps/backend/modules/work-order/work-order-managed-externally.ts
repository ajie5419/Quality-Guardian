import type { EventHandler } from 'h3';

import process from 'node:process';

import { ErrorCode } from '@qgs/shared';
import { defineEventHandler } from 'h3';
import { BusinessError, businessErrorResponse } from '~/utils/business-error';

export const WORK_ORDER_MANAGED_EXTERNALLY_MESSAGE =
  '工单由履约系统维护，请到履约系统操作';

/** A single explicit opt-in keeps the two writers mutually exclusive. */
export function isWorkOrderManagedExternally() {
  return process.env.QMS_FULFILLMENT_WORK_ORDER_WRITE_ENABLED === 'true';
}

/** Reject stale QMS clients before parsing their payloads. */
export function defineQmsWorkOrderWrite(handler: EventHandler) {
  return defineEventHandler((event) => {
    if (isWorkOrderManagedExternally()) {
      return businessErrorResponse(
        event,
        new BusinessError(
          ErrorCode.FORBIDDEN,
          WORK_ORDER_MANAGED_EXTERNALLY_MESSAGE,
          403,
        ),
      );
    }
    return handler(event);
  });
}
