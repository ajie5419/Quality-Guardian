import { beforeEach, describe, expect, it, vi } from 'vitest';

import { dispatchBacklog } from './auto-dispatch-backlog.service';
import {
  changeAutoDispatch,
  readAutoDispatchConfig,
} from './auto-dispatch-config.service';
import { matchDispatchRule } from './auto-dispatch-rules';
import { tryAutoDispatch } from './auto-dispatch.service';

const mocks = vi.hoisted(() => {
  const db = {
    qms_auto_dispatch_settings: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    qms_auto_dispatch_rules: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    qms_inspection_material_requests: { updateMany: vi.fn() },
    qms_inspection_requests: {
      count: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    qms_task_dispatches: { create: vi.fn(), updateMany: vi.fn() },
    users: { findFirst: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  };
  return {
    db,
    resolvePart: vi.fn(),
    roles: vi.fn(),
    permissions: vi.fn(),
    scope: vi.fn(),
    actor: vi.fn(),
    inspectors: vi.fn(),
    eligible: vi.fn(),
    notify: vi.fn(),
    audit: vi.fn(),
  };
});
vi.mock('~/utils/prisma', () => ({ default: mocks.db }));
vi.mock('~/utils/api-logger', () => ({ logApiError: vi.fn() }));
vi.mock('~/utils/governed-write', () => ({
  buildGovernedWriteFieldsForTable: () => ({}),
}));
vi.mock('~/modules/data-scope', () => ({
  DataScopeService: { getScopeForModule: mocks.scope },
  requireAnalyticsUser: (input: any) => input.user,
}));
vi.mock('~/modules/rbac', () => ({
  RbacService: {
    getUserRoles: mocks.roles,
    getUserPermissionCodes: mocks.permissions,
  },
}));
vi.mock('~/modules/rbac/rbac.service', () => ({
  RbacService: { getUserPermissionCodes: mocks.permissions },
}));
vi.mock('~/modules/system-log', () => ({
  recordBusinessAuditLog: mocks.audit,
}));
vi.mock('~/modules/system-log/audit-log', () => ({
  recordBusinessAuditLog: mocks.audit,
}));
vi.mock('~/modules/part-master', () => ({
  PartMasterService: {
    assertActive: vi.fn(),
    inspectAutomaticName: vi.fn(),
    resolveAutomaticName: mocks.resolvePart,
  },
}));
vi.mock('~/modules/dept', () => ({
  DeptService: {
    listActiveOptions: async () => [{ value: 't', label: 'Team A' }],
    findActiveById: async () => ({ id: 't', name: 'Team A' }),
  },
}));
vi.mock('~/modules/supplier', () => ({
  SupplierService: {
    listActiveOptions: async () => [{ value: 's', label: 'Supplier A' }],
  },
}));
vi.mock('~/modules/supplier-identity', () => ({
  SupplierIdentityService: {
    resolveSupplierById: async (id: string) => ({
      id,
      category: id === 's' ? 'Supplier' : 'Outsourcing',
      name: 'Supplier A',
    }),
  },
}));
vi.mock('~/modules/process-master', () => ({
  ProcessMasterService: {
    listActiveOptions: async () => [],
    findActiveById: async () => ({ id: 'p', name: 'Weld' }),
  },
}));
vi.mock('~/modules/user', () => ({
  UserService: {
    findActiveDispatchActor: mocks.actor,
    listDispatchInspectors: mocks.inspectors,
    findEligibleInspector: mocks.eligible,
  },
  WxSubscribeMessageService: { sendDispatchAssigned: mocks.notify },
}));

const admin = {
  id: 'admin',
  username: 'alice',
  realName: 'Alice',
  roles: ['admin'],
};
const request = {
  id: 'req',
  requestNo: 'IR1',
  status: 'SUBMITTED',
  priority: 2,
  processId: 'p',
  teamId: null,
  responsibilityType: 'INTERNAL_DEPARTMENT',
  responsibleDepartmentId: 't',
  responsibleDepartment: 'Team A',
  supplierId: null,
  processName: 'Weld',
  team: '',
  partId: 'part',
  updatedAt: new Date(),
  workOrderNumber: 'WO1',
} as any;
const rule = {
  id: 'r',
  processId: 'p',
  responsibilityKey: 'INTERNAL_DEPARTMENT:t',
  inspectorId: 'qc',
  updatedBy: 'admin',
  isEnabled: true,
};
const { db } = mocks;
const rules = db.qms_auto_dispatch_rules;
const settings = db.qms_auto_dispatch_settings;
const requests = db.qms_inspection_requests;
const command = (body: unknown) => changeAutoDispatch({} as any, admin, body);

beforeEach(() => {
  vi.resetAllMocks();
  db.$queryRaw.mockResolvedValue([{ id: 'inspection' }]);
  db.$transaction.mockImplementation((arg) =>
    typeof arg === 'function' ? arg(db) : Promise.all(arg),
  );
  mocks.roles.mockResolvedValue([{ name: 'admin', status: 1 }]);
  mocks.permissions.mockResolvedValue(['QMS:Inspection:Requests:Dispatch']);
  mocks.scope.mockResolvedValue({ scopeType: 'ALL', deptIds: [] });
  mocks.actor.mockResolvedValue(admin);
  db.users.findFirst.mockResolvedValue(admin);
  mocks.inspectors.mockResolvedValue([{ id: 'qc', realName: 'Chen' }]);
  mocks.eligible.mockResolvedValue({
    id: 'qc',
    realName: 'Chen',
    wxOpenId: 'openid',
  });
  settings.findUnique.mockResolvedValue({ isEnabled: true, version: 1 });
  settings.updateMany.mockResolvedValue({ count: 1 });
  rules.findMany.mockResolvedValue([rule]);
  rules.findUnique.mockResolvedValue(rule);
  rules.create.mockResolvedValue(rule);
  rules.update.mockResolvedValue(rule);
  requests.findFirst.mockResolvedValue(request);
  requests.updateMany.mockResolvedValue({ count: 1 });
  requests.update.mockResolvedValue({
    ...request,
    status: 'DISPATCHED',
    inspectorId: 'qc',
  });
  db.qms_task_dispatches.create.mockResolvedValue({ id: 'task' });
});

describe('automatic inspection assignment', () => {
  it('matches canonical IDs in combination, team, process order regardless of rule order', () => {
    const input = {
      processId: 'p',
      responsibilityKey: 'INTERNAL_DEPARTMENT:t',
    };
    const team = { ...rule, processId: null };
    const process = { ...rule, responsibilityKey: null };
    expect(matchDispatchRule([process, rule, team], input)).toBe(rule);
    expect(
      matchDispatchRule([process, team, { ...rule, isEnabled: false }], input),
    ).toBe(team);
    expect(
      matchDispatchRule([process, team], {
        processId: 'p',
        responsibilityKey: null,
      }),
    ).toBe(process);
    expect(
      matchDispatchRule([rule, team, process], {
        processId: null,
        responsibilityKey: null,
      }),
    ).toBeUndefined();
  });
  it('defaults to off without a settings row', async () => {
    settings.findUnique.mockResolvedValue(null);
    expect(await readAutoDispatchConfig(admin)).toMatchObject({
      isEnabled: false,
      version: 0,
    });
    rules.findMany.mockClear();
    expect(await tryAutoDispatch(request)).toBeNull();
    expect(rules.findMany).not.toHaveBeenCalled();
  });
  it.each([
    { status: 'DISPATCHED' },
    { status: 'CLOSED' },
    { partId: null },
    { dispatchTaskId: 'task' },
    { inspectorId: 'qc' },
  ])('skips non-dispatchable requests %j', async (fields) => {
    await tryAutoDispatch({ ...request, ...fields });
    expect(settings.findUnique).not.toHaveBeenCalled();
  });
  it('uses the real transaction and notifies only the selected inspector', async () => {
    expect(await tryAutoDispatch(request)).toMatchObject({
      status: 'DISPATCHED',
    });
    expect(db.$queryRaw.mock.calls[0]?.[0].sql).toContain('FOR UPDATE');
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      requests.updateMany.mock.invocationCallOrder[0]!,
    );
    expect(requests.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'req',
        status: 'SUBMITTED',
        inspectorId: null,
        dispatchTaskId: null,
        updatedAt: request.updatedAt,
      }),
      data: expect.objectContaining({
        priority: 2,
        inspectorId: 'qc',
        dispatcherId: 'admin',
        dispatchHistory: [
          expect.objectContaining({
            source: 'AUTO',
            ruleId: 'r',
            condition: 'Weld + 内部 · Team A',
          }),
        ],
      }),
    });
    expect(db.qms_task_dispatches.create).toHaveBeenCalledOnce();
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ openid: 'openid', dispatcher: '系统自动派单' }),
    );
  });
  it.each([
    ['INTERNAL_DEPARTMENT', null, 't'],
    ['OUTSOURCING_UNIT', 'o', 'o'],
    ['SUPPLIER', 's', 's'],
  ])(
    'matches V2 %s with no legacy TEAM and no process filter',
    async (responsibilityType, supplierId, id) => {
      const row = { ...request, responsibilityType, supplierId, teamId: null };
      requests.findFirst.mockResolvedValue(row);
      const responsibilityKey = `${responsibilityType}:${id}`;
      rules.findMany.mockResolvedValue([
        { ...rule, processId: null, responsibilityKey },
      ]);
      expect(await tryAutoDispatch(row)).toMatchObject({
        status: 'DISPATCHED',
      });
      expect(rules.findMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          OR: expect.arrayContaining([{ processId: null, responsibilityKey }]),
        }),
      });
    },
  );
  it('does not use a default department or TEAM for external responsibility', async () => {
    const row = {
      ...request,
      teamId: 't',
      responsibilityType: 'SUPPLIER',
      supplierId: 't',
    };
    expect(await tryAutoDispatch(row)).toBeNull();
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it('records a miss for manual handling', async () => {
    rules.findMany.mockResolvedValue([]);
    expect(await tryAutoDispatch(request)).toBeNull();
    expect(requests.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          dispatchHistory: [expect.objectContaining({ source: 'UNMATCHED' })],
        },
      }),
    );
  });
  it.each([
    'inactive',
    'scope',
    'role',
    'permission',
    'changed',
    'material',
    'failure',
  ])('falls back without assigning on %s', async (mode) => {
    if (mode === 'inactive') mocks.inspectors.mockResolvedValue([]);
    if (mode === 'scope') mocks.scope.mockResolvedValue({ scopeType: 'DEPT' });
    if (mode === 'role') mocks.roles.mockResolvedValue([]);
    if (mode === 'permission') mocks.permissions.mockResolvedValue([]);
    if (mode === 'changed') db.$queryRaw.mockResolvedValueOnce([]);
    if (mode === 'material')
      requests.findFirst.mockResolvedValue({
        ...request,
        materialRequest: { status: 'PENDING' },
      });
    if (mode === 'failure')
      settings.findUnique.mockRejectedValue(new Error('offline'));
    expect(await tryAutoDispatch(request)).toBeNull();
    expect(requests.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          dispatchHistory: [expect.objectContaining({ source: 'FALLBACK' })],
        },
      }),
    );
    expect(db.qms_task_dispatches.create).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it('does not overwrite a simultaneous manual dispatch', async () => {
    requests.updateMany.mockResolvedValue({ count: 0 });
    expect(await tryAutoDispatch(request)).toEqual({ skipped: true });
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(db.qms_task_dispatches.create).not.toHaveBeenCalled();
  });
});

describe('dispatch settings', () => {
  const save = { ...rule, action: 'save', version: 1 };
  it('previews with the switch off and performs no writes', async () => {
    settings.findUnique.mockResolvedValue({ isEnabled: false });
    expect(
      await command({
        action: 'preview',
        processId: 'p',
        responsibilityKey: 'INTERNAL_DEPARTMENT:t',
      }),
    ).toEqual({ message: '命中「Weld + 内部 · Team A」，将派给 Chen' });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it('rejects stale changes, duplicate conditions and empty conditions', async () => {
    settings.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(command(save)).rejects.toThrow('配置已变更');
    rules.findFirst.mockResolvedValueOnce(rule);
    await expect(command(save)).rejects.toThrow('相同条件');
    await expect(
      command({ ...save, responsibilityKey: null, processId: null }),
    ).rejects.toThrow('至少选择');
    expect(rules.update).not.toHaveBeenCalled();
  });
  it('supports creation, updates, disabling invalid rules, deletion and switching', async () => {
    await command({ ...save, id: undefined });
    expect(rules.create).toHaveBeenCalledOnce();
    await command(save);
    mocks.inspectors.mockResolvedValue([]);
    await command({ ...save, isEnabled: false });
    expect(rules.update).toHaveBeenCalledTimes(2);
    await command({ action: 'delete', id: 'r', version: 1 });
    expect(rules.delete).toHaveBeenCalledOnce();
    await command({ action: 'switch', isEnabled: true, version: 1 });
    expect(settings.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isEnabled: true }),
      }),
    );
    expect(mocks.audit).toHaveBeenCalledTimes(5);
  });
  it('denies non-admins even with dispatch permission', async () => {
    mocks.roles.mockResolvedValue([{ name: 'QC', status: 1 }]);
    await expect(command(save)).rejects.toThrow('管理员');
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe('automatic material approval and backlog', () => {
  const pending = {
    ...request,
    category: 'INCOMING',
    partId: null,
    materialRequest: { status: 'PENDING', requestedName: 'Bearing' },
  };
  const approvedRule = { ...rule, isAutoApprovalEnabled: true };
  const preview = { action: 'preview' };
  const item = {
    id: request.id,
    updatedAt: request.updatedAt.toISOString(),
    ruleId: rule.id,
    approve: true,
  };
  const batch = {
    action: 'execute',
    confirmed: true,
    items: [item],
    version: 1,
    notify: false,
  };
  const run = (body: unknown) => dispatchBacklog({} as any, admin, body);
  beforeEach(() => {
    mocks.permissions.mockResolvedValue([
      'QMS:Inspection:Requests:Dispatch',
      'QMS:Inspection:MaterialRequests:Approve',
    ]);
    rules.findMany.mockResolvedValue([approvedRule]);
    requests.findMany.mockResolvedValue([pending]);
    requests.count.mockResolvedValue(1);
    requests.findFirst.mockResolvedValue(pending);
    mocks.resolvePart.mockResolvedValue({
      part: { id: 'part', name: 'Bearing' },
      mode: 'CREATE',
    });
    db.qms_inspection_material_requests.updateMany.mockResolvedValue({
      count: 1,
    });
  });
  it('leaves unapproved rules and non-incoming applications for manual review', async () => {
    await tryAutoDispatch({ ...pending, category: 'PROCESS' });
    rules.findMany.mockResolvedValue([rule]);
    await tryAutoDispatch(pending);
    expect(mocks.resolvePart).not.toHaveBeenCalled();
    expect(requests.updateMany).not.toHaveBeenCalled();
  });
  it('requires material approval permission to opt in and to execute', async () => {
    mocks.permissions.mockResolvedValue(['QMS:Inspection:Requests:Dispatch']);
    await expect(
      command({ ...approvedRule, action: 'save', version: 1 }),
    ).rejects.toThrow('物料审核');
    await expect(run(batch)).rejects.toThrow('物料审核');
    await tryAutoDispatch(pending);
    expect(mocks.resolvePart).not.toHaveBeenCalled();
  });
  it('approves an incoming request in the dispatch transaction', async () => {
    await tryAutoDispatch(pending);
    expect(mocks.resolvePart).toHaveBeenCalledWith('Bearing', 'r', db);
    expect(db.qms_inspection_material_requests.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          inspectionRequestId: 'req',
          requestedName: 'Bearing',
          status: 'PENDING',
        },
        data: expect.objectContaining({
          reviewedById: 'admin',
          status: 'APPROVED',
          resolvedPartId: 'part',
        }),
      }),
    );
    expect(mocks.notify).toHaveBeenCalledOnce();
  });
  it('previews without side effects and dispatches only after confirmation', async () => {
    expect(await run(preview)).toMatchObject({
      total: 1,
      items: [{ approve: true, inspector: 'Chen' }],
    });
    expect(mocks.resolvePart).not.toHaveBeenCalled();
    await expect(run({ ...batch, confirmed: false })).rejects.toThrow('确认');
    expect(await run(batch)).toMatchObject({
      completed: ['req'],
      approved: 1,
      skipped: 0,
    });
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it('blocks changed rules and skips changed requests without rewriting history', async () => {
    await expect(run({ ...batch, version: 0 })).rejects.toThrow('重新预览');
    for (const patch of [
      { ruleId: 'old' },
      { approve: false },
      { updatedAt: new Date(0).toISOString() },
    ]) {
      expect(
        await run({ ...batch, items: [{ ...item, ...patch }] }),
      ).toMatchObject({ skipped: 1 });
    }
    expect(requests.updateMany).not.toHaveBeenCalled();
    expect(mocks.resolvePart).not.toHaveBeenCalled();
  });
  it('handles historical requests with a known material and optional notification', async () => {
    requests.findMany.mockResolvedValue([request]);
    requests.findFirst.mockResolvedValue(request);
    expect(
      await run({
        ...batch,
        notify: true,
        items: [{ ...item, approve: false }],
      }),
    ).toMatchObject({ completed: ['req'], approved: 0 });
    expect(mocks.notify).toHaveBeenCalledOnce();
    expect(mocks.resolvePart).not.toHaveBeenCalled();
  });
  it('does not dispatch if approval was already completed elsewhere', async () => {
    db.qms_inspection_material_requests.updateMany.mockResolvedValue({
      count: 0,
    });
    expect(await run(batch)).toMatchObject({ skipped: 1 });
    expect(db.qms_task_dispatches.create).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});
