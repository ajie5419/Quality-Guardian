import { PERMISSION_CODES } from '@qgs/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import batchDeleteRoute from '~/api/qms/work-order/batch-delete.post';
import importRoute from '~/api/qms/work-order/import.post';
import deleteRoute from '~/api/qms/work-order/index.delete';
import createRoute from '~/api/qms/work-order/index.post';
import updateRoute from '~/api/qms/work-order/index.put';
import { authorizeWrite } from '~/modules/rbac';
import prisma from '~/utils/prisma';

import { WORK_ORDER_MANAGED_EXTERNALLY_MESSAGE } from './work-order-managed-externally';

const writes = vi.hoisted(() => ({
  batchDelete: vi.fn(),
  create: vi.fn(),
  delete: vi.fn(),
  importRows: vi.fn(),
  update: vi.fn(),
}));
vi.mock('~/modules/rbac', () => ({ authorizeWrite: vi.fn() }));
vi.mock('~/utils/current-user', () => ({
  getCurrentUser: () => ({ id: 'user-1' }),
}));
vi.mock('./work-order-route.service', () => ({
  WorkOrderRouteService: writes,
}));
vi.mock('./work-order-index.put.service', () => ({ default: writes.update }));
vi.mock('./work-order-index.delete.service', () => ({
  default: writes.delete,
}));
const bootstrap = vi.hoisted(() => vi.fn());
vi.mock('~/utils/prisma', () => {
  const table = () => ({
    create: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
  });
  const client = {
    qms_work_order_settings: {
      findUnique: async () => null,
      createMany: bootstrap,
      findUniqueOrThrow: async () => bootstrap.mock.lastCall?.[0].data[0],
    },
    work_orders: table(),
  };
  return { default: client, prisma: client };
});
vi.mock('h3', async (original) => ({
  ...(await original<typeof import('h3')>()),
  defineEventHandler: (handler: unknown) => handler,
  getMethod: () => 'POST',
  readBody: async (event: any) => event.body,
  setResponseStatus: (event: any, status: number) => {
    event.status = status;
  },
}));

describe('qms work-order write endpoints maintained by fulfillment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('QMS_FULFILLMENT_WORK_ORDER_WRITE_ENABLED', 'true');
  });
  afterEach(() => vi.unstubAllEnvs());

  const permissions = PERMISSION_CODES.QMS.WORK_ORDER;
  it.each([
    [createRoute, permissions.CREATE, writes.create],
    [updateRoute, permissions.EDIT, writes.update],
    [deleteRoute, permissions.DELETE, writes.delete],
    [importRoute, permissions.IMPORT, writes.importRows],
    [batchDeleteRoute, permissions.DELETE, writes.batchDelete],
  ] as const)(
    'uses QMS permissions by default for %s',
    async (route, permission, write) => {
      vi.stubEnv('QMS_FULFILLMENT_WORK_ORDER_WRITE_ENABLED', undefined);
      const event = {
        context: {},
        body: { ids: ['WO-1'], items: [{}] },
      } as any;
      await route(event);
      expect(authorizeWrite).toHaveBeenCalledWith(event, permission);
      expect(write).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['POST /api/qms/work-order', createRoute],
    ['PUT /api/qms/work-order', updateRoute],
    ['POST /api/qms/work-order/import', importRoute],
    ['DELETE /api/qms/work-order', deleteRoute],
    ['POST /api/qms/work-order/batch-delete', batchDeleteRoute],
  ])('%s answers 403 without touching work orders', async (_name, route) => {
    const event = { context: {}, status: 200 } as any;
    const body = await (route as (event: unknown) => unknown)(event);
    expect(event.status).toBe(403);
    expect(body).toEqual({
      code: -1,
      data: null,
      error: { code: 'FORBIDDEN' },
      message: WORK_ORDER_MANAGED_EXTERNALLY_MESSAGE,
    });
    expect(authorizeWrite).not.toHaveBeenCalled();
    for (const write of Object.values(writes))
      expect(write).not.toHaveBeenCalled();
    const workOrders = vi.mocked(prisma.work_orders);
    for (const method of Object.values(workOrders)) {
      expect(method).not.toHaveBeenCalled();
    }
  });
});
