import type { EventHandlerRequest, H3Event } from 'h3';

import { FILE_CENTER_PERMISSION_CODES } from '@qgs/shared';
import { authorizeWrite } from '~/modules/rbac';

/**
 * File-center reads expose cross-module asset metadata and bytes, so route
 * authentication alone is insufficient. Reuse the centralized RBAC evaluator
 * to keep super-role handling and permission lookup consistent with writes.
 */
export function authorizeFileCenterRead(event: H3Event<EventHandlerRequest>) {
  return authorizeWrite(event, FILE_CENTER_PERMISSION_CODES.LIST);
}
