import type { H3Event } from 'h3';
import type { UserSession } from '~/utils/jwt-utils';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readWorkOrderOwner, writeAsOwner } from './work-order-owner.service';
import {
  changeWorkOrderSwitch,
  getWorkOrderSwitch,
} from './work-order-switch.service';

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  roles: vi.fn(),
  query: vi.fn(),
  table: {
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    createMany: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock('~/modules/rbac', () => ({
  RbacService: { getUserRoles: mocks.roles },
}));
vi.mock('~/modules/system-log', () => ({
  recordBusinessAuditLog: mocks.audit,
}));
vi.mock('~/utils/prisma', () => ({
  default: {
    qms_work_order_settings: mocks.table,
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        qms_work_order_settings: mocks.table,
        $queryRaw: mocks.query,
      }),
  },
}));

const user = { id: 'admin' } as UserSession;
const event = {} as H3Event;
const command = { isEnabled: true, version: 0, confirmed: true };
const current = { id: 'fulfillment', isEnabled: false, version: 0 };
describe('work order owner', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.roles.mockResolvedValue([
      { name: 'super', status: 1, isDeleted: false },
    ]);
    mocks.table.findUnique.mockResolvedValue(current);
    mocks.table.updateMany.mockResolvedValue({ count: 1 });
  });

  it('uses the persisted winner when two instances initialize concurrently', async () => {
    mocks.table.findUnique.mockResolvedValue(null);
    mocks.table.findUniqueOrThrow.mockResolvedValue({
      ...current,
      isEnabled: true,
      version: 1,
    });
    expect(await readWorkOrderOwner()).toMatchObject({
      isEnabled: true,
      version: 1,
    });
    expect(mocks.table.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
  });

  it.each([
    ['QC', 1],
    ['admin-helper', 1],
    ['super', 0],
  ])('denies unauthorized role %s with status %i', async (name, status) => {
    mocks.roles.mockResolvedValue([{ name, status, isDeleted: false }]);
    await expect(getWorkOrderSwitch(user)).rejects.toMatchObject({
      httpStatus: 403,
    });
    await expect(
      changeWorkOrderSwitch(event, user, command),
    ).rejects.toMatchObject({ httpStatus: 403 });
    expect(mocks.table.updateMany).not.toHaveBeenCalled();
  });

  it('requires confirmation and a boolean', async () => {
    for (const body of [
      { ...command, confirmed: false },
      { ...command, isEnabled: 'false' },
    ]) {
      await expect(
        changeWorkOrderSwitch(event, user, body),
      ).rejects.toMatchObject({ httpStatus: 400 });
    }
    expect(mocks.table.updateMany).not.toHaveBeenCalled();
  });

  it('rejects stale state without auditing success', async () => {
    mocks.table.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      changeWorkOrderSwitch(event, user, command),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('uses the same transaction for a confirmed change and audit', async () => {
    mocks.roles.mockResolvedValue([
      { name: 'Super Admin', status: 1, isDeleted: false },
    ]);
    expect(await changeWorkOrderSwitch(event, user, command)).toEqual({
      version: 1,
      isEnabled: true,
    });
    expect(mocks.table.updateMany).toHaveBeenCalledWith({
      where: current,
      data: { isEnabled: true, version: { increment: 1 }, updatedBy: 'admin' },
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      event,
      expect.objectContaining({ userId: 'admin' }),
      expect.objectContaining({ qms_work_order_settings: mocks.table }),
    );
  });

  it.each(['qms', 'fulfillment'] as const)(
    'blocks a stale %s mutation after switching',
    async (owner) => {
      mocks.query.mockResolvedValue([]);
      const mutate = vi.fn();
      await expect(writeAsOwner(owner, mutate)).rejects.toMatchObject({
        httpStatus: 403,
      });
      expect(mutate).not.toHaveBeenCalled();
    },
  );
});
