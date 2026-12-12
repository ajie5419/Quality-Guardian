import type { Prisma } from '@prisma/client';

import process from 'node:process';

import { BusinessError } from '~/utils/business-error';
import prisma from '~/utils/prisma';

const id = 'fulfillment';
export const WORK_ORDER_MANAGED_EXTERNALLY_MESSAGE =
  '工单由履约系统维护，请到履约系统操作';

export async function readWorkOrderOwner() {
  const table = prisma.qms_work_order_settings;
  const current = await table.findUnique({ where: { id } });
  if (current) return current;

  // Bootstrap once from the pre-upgrade switch. Concurrent instances must
  // all read the winner, never overwrite a setting saved by an administrator.
  await table.createMany({
    data: [
      {
        id,
        isEnabled:
          process.env.QMS_FULFILLMENT_WORK_ORDER_WRITE_ENABLED === 'true',
      },
    ],
    skipDuplicates: true,
  });
  return table.findUniqueOrThrow({ where: { id } });
}

/** Hold the owner stable only for the mutation, not validation or a whole import. */
export async function writeAsOwner<T>(
  owner: 'fulfillment' | 'qms',
  write: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return prisma.$transaction(async (tx) => {
    // qms-arch-allow R-SCOPE-RAW: Only locks the global owner flag. Work-order queries retain their own scope.
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM qms_work_order_settings
      WHERE id = ${id} AND isEnabled = ${owner === 'fulfillment'}
      LOCK IN SHARE MODE
    `;
    if (rows.length !== 1) {
      throw new BusinessError(
        'FORBIDDEN',
        owner === 'qms'
          ? WORK_ORDER_MANAGED_EXTERNALLY_MESSAGE
          : '履约系统工单写入未启用',
        403,
      );
    }
    return write(tx);
  });
}
