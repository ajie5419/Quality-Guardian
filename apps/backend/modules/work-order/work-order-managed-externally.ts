import type { EventHandler } from 'h3';

import { ErrorCode } from '@qgs/shared';
import { defineEventHandler } from 'h3';
import { BusinessError, businessErrorResponse } from '~/utils/business-error';

import {
  readWorkOrderOwner,
  WORK_ORDER_MANAGED_EXTERNALLY_MESSAGE,
} from './work-order-owner.service';

export { WORK_ORDER_MANAGED_EXTERNALLY_MESSAGE };

/** A single explicit opt-in keeps the two writers mutually exclusive. */
export async function isWorkOrderManagedExternally() {
  const { isEnabled } = await readWorkOrderOwner();
  return isEnabled;
}

/** Reject stale QMS clients before parsing their payloads. */
export function defineQmsWorkOrderWrite(handler: EventHandler) {
  return defineEventHandler(async (event) => {
    if (await isWorkOrderManagedExternally()) {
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
