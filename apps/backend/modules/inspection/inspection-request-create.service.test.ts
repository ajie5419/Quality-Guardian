import { OUTSOURCING_INSPECTION_RESPONSIBLE_DEPARTMENT } from '@qgs/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isIncomingInspectionRequestProcess,
  normalizeInspectionStationSelection,
  serializeInspectionStationSelection,
} from '~/modules/inspection/inspection-request';
import { InspectionRequestCreateService } from '~/modules/inspection/inspection-request-create.service';
import { assertWorkOrdersExist } from '~/modules/inspection/inspection-request-work-orders';
import { PartMasterService } from '~/modules/part-master';
import { ProcessMasterService } from '~/modules/process-master';
import { SupplierIdentityService } from '~/modules/supplier-identity';
import { SystemService } from '~/modules/system';
import prisma from '~/utils/prisma';

import { tryAutoDispatch } from './auto-dispatch.service';

const { resolveIssueResponsibilities } = vi.hoisted(() => ({
  resolveIssueResponsibilities: vi.fn(),
}));
const { resolveV2Responsibility } = vi.hoisted(() => ({
  resolveV2Responsibility: vi.fn(),
}));

vi.mock('./auto-dispatch.service', () => ({
  tryAutoDispatch: vi.fn().mockResolvedValue(null),
}));

vi.mock('~/utils/prisma', () => ({
  default: {
    $transaction: vi.fn(),
  },
}));

vi.mock('~/modules/process-master', () => ({
  ProcessMasterService: {
    assertInspectionRequestOption: vi.fn(),
  },
}));

vi.mock('~/modules/part-master', () => ({
  PartMasterService: {
    assertActive: vi.fn(),
    findActiveByExactName: vi.fn(),
  },
}));

vi.mock('~/modules/system', () => ({
  SystemService: {
    isIncomingMaterialFreeInputEnabled: vi.fn().mockResolvedValue(false),
  },
}));

vi.mock('~/modules/file-storage/file-storage.service', () => ({
  FileStorageService: {
    registerReferencesFromAttachments: vi.fn(),
  },
}));

vi.mock('~/modules/supplier-identity', () => ({
  SupplierIdentityService: {
    resolveSupplierById: vi.fn().mockResolvedValue({
      id: 'supplier-1',
      name: 'Supplier A',
    }),
    resolveTeamById: vi.fn().mockResolvedValue({
      id: 'team-1',
      name: 'Team A',
    }),
  },
}));

vi.mock('./inspection-request-responsibility.service', () => ({
  resolveInspectionRequestIssueResponsibilities: resolveIssueResponsibilities,
}));

vi.mock('./inspection-request-create-responsibility.service', () => ({
  resolveV2RequestResponsibility: resolveV2Responsibility,
}));

vi.mock('~/modules/system-log/audit-log', () => ({
  recordBusinessAuditLog: vi.fn(),
}));

vi.mock('~/modules/user', () => ({
  WxSubscribeMessageService: {
    sendPendingDispatchCreated: vi.fn(),
  },
}));

vi.mock('~/utils/governed-write', () => ({
  buildGovernedCanonicalWritePairForTable: vi.fn().mockResolvedValue({
    partId: 'part-1',
    partName: 'Canonical Part',
    processId: 'process-1',
    processName: 'Canonical Process',
  }),
  buildGovernedWriteFieldsForTable: vi.fn().mockReturnValue({}),
}));

vi.mock('~/utils/canonical-master-data', () => ({
  MasterDataGovernanceKernel: {
    resolveCanonicalNameById: vi.fn(({ configKey }: { configKey: string }) =>
      Promise.resolve(
        configKey === 'partName' ? 'Canonical Part' : 'Canonical Process',
      ),
    ),
  },
}));

vi.mock('~/utils/process-resolver', () => ({
  resolveCanonicalProcessName: vi.fn().mockReturnValue(''),
  resolveProcessIdForWrite: vi.fn().mockResolvedValue('process-1'),
}));

vi.mock('~/utils/team-resolver', () => ({
  resolveTeamIdForWrite: vi.fn().mockResolvedValue('team-1'),
}));

vi.mock('~/utils/telegram-bot', () => ({
  notifyTelegramNewRequest: vi.fn(),
}));

vi.mock('~/modules/inspection/inspection-request', () => ({
  generateInspectionRequestNo: vi.fn().mockResolvedValue('REQ-20260611-001'),
  isIncomingInspectionRequestProcess: vi.fn().mockReturnValue(false),
  isInspectionRequestAssemblyProcess: vi.fn().mockReturnValue(false),
  mapInspectionRequest: vi.fn().mockImplementation((r) => r),
  normalizeInspectionRequestAttachments: vi.fn().mockReturnValue([]),
  normalizeInspectionRequestCheckResult: vi.fn().mockReturnValue('PASS'),
  normalizeInspectionRequestText: vi.fn().mockImplementation((v) => v || ''),
  normalizeInspectionStationSelection: vi.fn().mockReturnValue(null),
  parseInspectionRequestQuantity: vi.fn().mockReturnValue(1),
  serializeInspectionStationSelection: vi.fn().mockReturnValue(''),
}));

vi.mock('~/modules/inspection/inspection-request-events', () => ({
  publishInspectionRequestCreated: vi.fn(),
}));

vi.mock('~/modules/inspection/inspection-request-work-orders', () => ({
  assertWorkOrdersExist: vi.fn(),
  inspectionRequestWorkOrdersInclude: {},
  normalizeInspectionRequestWorkOrderNumbers: vi.fn().mockReturnValue([]),
}));

const mockRequest = {
  id: 'req-1',
  partName: 'Bearing',
  processName: 'Welding',
  reporter: 'Workshop',
  requestNo: 'REQ-20260611-001',
  workOrderNumber: 'WO-001',
};

describe('inspectionRequestCreateService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertWorkOrdersExist).mockResolvedValue([]);
    vi.mocked(normalizeInspectionStationSelection).mockReturnValue(null);
    vi.mocked(isIncomingInspectionRequestProcess).mockReturnValue(false);
    vi.mocked(
      ProcessMasterService.assertInspectionRequestOption,
    ).mockResolvedValue({
      id: 'process-1',
      name: 'Canonical Process',
    });
    vi.mocked(PartMasterService.assertActive).mockResolvedValue({
      id: 'part-1',
      name: 'Canonical Part',
    });
    vi.mocked(PartMasterService.findActiveByExactName).mockResolvedValue(null);
    resolveIssueResponsibilities.mockImplementation(
      async ([request]: Array<{ category?: string }>) => [
        request?.category === 'INCOMING'
          ? {
              responsibilityType: 'SUPPLIER',
              responsibleDepartmentId: 'dept-purchasing',
              supplierId: 'supplier-1',
            }
          : {
              responsibilityType: 'INTERNAL_DEPARTMENT',
              responsibleDepartmentId: 'dept-assembly',
              supplierId: null,
            },
      ],
    );
    resolveV2Responsibility.mockImplementation(async (input) => ({
      responsibility: {
        responsibleDepartment: 'Assembly',
        responsibleDepartmentId: input.v2Responsibility.responsibleDepartmentId,
        responsibilityType: input.v2Responsibility.responsibilityType,
        supplierId: input.v2Responsibility.supplierId || null,
        supplierName: input.v2Responsibility.supplierId ? 'Supplier A' : null,
      },
      supplierId: input.v2Responsibility.supplierId || null,
      team: '',
      teamId: null,
    }));
  });

  it('validates V2 responsibility inside the create transaction', async () => {
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create: vi.fn() } }),
    );
    resolveV2Responsibility.mockRejectedValueOnce(
      Object.assign(new Error('invalid responsibility'), {
        code: 'VALIDATION',
      }),
    );

    await expect(
      InspectionRequestCreateService.createRequest(
        {} as any,
        { id: 'user-1', username: 'admin' } as any,
        {
          category: 'PROCESS',
          componentName: 'Component A',
          partId: 'part-1',
          processId: 'process-1',
          responsibilityType: 'INTERNAL_DEPARTMENT',
          responsibleDepartmentId: 'dept-assembly',
          workOrderNumber: 'WO-001',
        },
        false,
        'V2',
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('persists a V2 incoming request with the server-resolved supplier responsibility', async () => {
    const create = vi.fn().mockResolvedValue(mockRequest);
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create } }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        category: 'INCOMING',
        partId: 'part-1',
        processId: 'process-1',
        responsibilityType: 'SUPPLIER',
        supplierId: 'supplier-1',
        workOrderNumber: 'WO-001',
      },
      false,
      'V2',
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          category: 'INCOMING',
          responsibilityType: 'SUPPLIER',
          supplierId: 'supplier-1',
          teamId: null,
        }),
      }),
    );
  });

  it('persists the server-resolved PROCESS outsourcing R without a TEAM', async () => {
    const create = vi.fn().mockResolvedValue(mockRequest);
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create } }),
    );
    resolveV2Responsibility.mockResolvedValueOnce({
      responsibility: {
        responsibilityType: 'OUTSOURCING_UNIT',
        responsibleDepartment: OUTSOURCING_INSPECTION_RESPONSIBLE_DEPARTMENT,
        responsibleDepartmentId: 'dept-production',
        supplierId: 'supplier-outsourcing',
        supplierName: 'Outsourcing Unit A',
      },
      supplierId: 'supplier-outsourcing',
      team: '',
      teamId: null,
    });

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        category: 'PROCESS',
        componentName: 'Component A',
        partId: 'part-1',
        processId: 'process-1',
        responsibilityType: 'OUTSOURCING_UNIT',
        supplierId: 'supplier-outsourcing',
        workOrderNumber: 'WO-001',
      },
      false,
      'V2',
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          responsibilityType: 'OUTSOURCING_UNIT',
          responsibleDepartment: OUTSOURCING_INSPECTION_RESPONSIBLE_DEPARTMENT,
          responsibleDepartmentId: 'dept-production',
          supplierId: 'supplier-outsourcing',
          supplierName: 'Outsourcing Unit A',
          teamId: null,
        }),
      }),
    );
  });

  it('rejects a V2 process that is hidden for the requested category', async () => {
    vi.mocked(
      ProcessMasterService.assertInspectionRequestOption,
    ).mockRejectedValue(
      new Error('The selected process is not enabled for this category'),
    );

    await expect(
      InspectionRequestCreateService.createRequest(
        {} as any,
        { id: 'user-1', username: 'admin' } as any,
        {
          category: 'PROCESS',
          componentName: 'Component A',
          partId: 'part-1',
          processId: 'process-1',
          responsibilityType: 'INTERNAL_DEPARTMENT',
          responsibleDepartmentId: 'dept-assembly',
          teamId: 'team-1',
          workOrderNumber: 'WO-001',
        },
        false,
        'V2',
      ),
    ).rejects.toThrow('not enabled');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('bounds station selection by work order machine count, not form quantity', async () => {
    vi.mocked(assertWorkOrdersExist).mockResolvedValue([
      {
        multiStationEnabled: true,
        projectName: 'Project A',
        quantity: 4,
        workOrderNumber: 'WO-001',
      },
    ]);
    vi.mocked(normalizeInspectionStationSelection).mockReturnValue({
      indexes: [3],
      mode: 'PARTIAL',
    });
    (prisma.$transaction as any).mockImplementation(async (cb: any) =>
      cb({
        qms_inspection_requests: {
          create: vi.fn().mockResolvedValue(mockRequest),
        },
      }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        componentName: 'Component A',
        partName: 'Bearing',
        processName: 'Welding',
        quantity: 1,
        stationSelection: { indexes: [3], mode: 'PARTIAL' },
        workOrderNumber: 'WO-001',
      },
    );

    expect(serializeInspectionStationSelection).toHaveBeenCalledWith(
      { indexes: [3], mode: 'PARTIAL' },
      4,
    );
  });

  it('bounds station selection by the selected work order machine count', async () => {
    vi.mocked(assertWorkOrdersExist).mockResolvedValue([
      {
        multiStationEnabled: true,
        projectName: 'Project A',
        quantity: 2,
        workOrderNumber: 'WO-001',
      },
      {
        multiStationEnabled: true,
        projectName: 'Project B',
        quantity: 8,
        workOrderNumber: 'WO-002',
      },
    ]);
    vi.mocked(normalizeInspectionStationSelection).mockReturnValue({
      indexes: [2],
      mode: 'PARTIAL',
    });
    (prisma.$transaction as any).mockImplementation(async (cb: any) =>
      cb({
        qms_inspection_requests: {
          create: vi.fn().mockResolvedValue(mockRequest),
        },
      }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        componentName: 'Component A',
        partName: 'Bearing',
        processName: 'Welding',
        quantity: 1,
        stationSelection: { indexes: [2], mode: 'PARTIAL' },
        workOrderNumber: 'WO-001',
      },
    );

    expect(serializeInspectionStationSelection).toHaveBeenCalledWith(
      { indexes: [2], mode: 'PARTIAL' },
      2,
    );
  });

  it('rejects station selection when the work order has no machines', async () => {
    vi.mocked(assertWorkOrdersExist).mockResolvedValue([
      {
        multiStationEnabled: false,
        projectName: 'Project A',
        quantity: 0,
        workOrderNumber: 'WO-001',
      },
    ]);
    vi.mocked(normalizeInspectionStationSelection).mockReturnValue({
      indexes: [1],
      mode: 'PARTIAL',
    });
    (prisma.$transaction as any).mockImplementation(async (cb: any) =>
      cb({
        qms_inspection_requests: {
          create: vi.fn().mockResolvedValue(mockRequest),
        },
      }),
    );

    await expect(
      InspectionRequestCreateService.createRequest(
        {} as any,
        { id: 'user-1', username: 'admin' } as any,
        {
          componentName: 'Component A',
          partName: 'Bearing',
          processName: 'Welding',
          quantity: 1,
          stationSelection: { indexes: [1], mode: 'PARTIAL' },
          workOrderNumber: 'WO-001',
        },
      ),
    ).rejects.toThrow(
      'station selection requires a work order with at least one machine',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'requires station selection before writes in public=%s',
    async (isPublic) => {
      vi.mocked(assertWorkOrdersExist).mockResolvedValue([
        {
          multiStationEnabled: true,
          projectName: 'Project A',
          quantity: 3,
          workOrderNumber: 'WO-001',
        },
      ]);
      await expect(
        InspectionRequestCreateService.createRequest(
          {} as any,
          null,
          {
            category: 'PROCESS',
            componentName: 'Component A',
            partId: 'part-1',
            processId: 'process-1',
            workOrderNumber: 'WO-001',
          },
          isPublic,
          'V2',
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION', httpStatus: 400 });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('should create a request and return mapped result', async () => {
    (prisma.$transaction as any).mockImplementation(async (cb: any) =>
      cb({
        qms_inspection_requests: {
          create: vi.fn().mockResolvedValue(mockRequest),
        },
      }),
    );

    const result = await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        componentName: 'Component A',
        partName: 'Bearing',
        processName: 'Welding',
        workOrderNumber: 'WO-001',
      },
    );

    expect(result).toBeDefined();
    expect(result.id).toBe('req-1');
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('uses V2 IDs to rebuild canonical names', async () => {
    const { buildGovernedCanonicalWritePairForTable } = await import(
      '~/utils/governed-write'
    );
    vi.mocked(buildGovernedCanonicalWritePairForTable).mockResolvedValueOnce({
      partId: 'part-1',
      partName: 'Canonical Part',
      processId: 'process-1',
      processName: 'Canonical Process',
    });
    const create = vi.fn().mockResolvedValue(mockRequest);
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create } }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        category: 'PROCESS',
        componentName: 'Component A',
        partId: 'part-1',
        processId: 'process-1',
        responsibilityType: 'INTERNAL_DEPARTMENT',
        responsibleDepartmentId: 'dept-assembly',
        teamId: 'team-1',
        workOrderNumber: 'WO-001',
      },
      false,
      'V2',
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          category: 'PROCESS',
          partId: 'part-1',
          partName: 'Canonical Part',
          processId: 'process-1',
          processName: 'Canonical Process',
        }),
      }),
    );
  });

  it('persists PROCESS external responsibility without a TEAM mapping', async () => {
    const create = vi.fn().mockResolvedValue(mockRequest);
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create } }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        category: 'PROCESS',
        componentName: 'Component A',
        partId: 'part-1',
        processId: 'process-1',
        responsibilityType: 'OUTSOURCING_UNIT',
        responsibleDepartmentId: 'dept-production',
        supplierId: 'supplier-1',
        workOrderNumber: 'WO-001',
      },
      false,
      'V2',
    );

    expect(SupplierIdentityService.resolveTeamById).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          responsibilityType: 'OUTSOURCING_UNIT',
          responsibleDepartmentId: 'dept-production',
          supplierId: 'supplier-1',
          supplierName: 'Supplier A',
          teamId: null,
        }),
      }),
    );
  });

  it('persists PROCESS internal responsibility without an execution TEAM', async () => {
    const create = vi.fn().mockResolvedValue(mockRequest);
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create } }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        category: 'PROCESS',
        componentName: 'Component A',
        partId: 'part-1',
        processId: 'process-1',
        responsibilityType: 'INTERNAL_DEPARTMENT',
        responsibleDepartmentId: 'dept-assembly',
        workOrderNumber: 'WO-001',
      },
      false,
      'V2',
    );

    expect(SupplierIdentityService.resolveTeamById).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          responsibilityType: 'INTERNAL_DEPARTMENT',
          responsibleDepartmentId: 'dept-assembly',
          supplierId: null,
          teamId: null,
        }),
      }),
    );
  });

  it('creates a pending material application in the request transaction', async () => {
    vi.mocked(
      SystemService.isIncomingMaterialFreeInputEnabled,
    ).mockResolvedValueOnce(true);
    const { WxSubscribeMessageService } = await import('~/modules/user');
    const { buildGovernedCanonicalWritePairForTable } = await import(
      '~/utils/governed-write'
    );
    vi.mocked(buildGovernedCanonicalWritePairForTable).mockResolvedValueOnce({
      processId: 'process-1',
      processName: 'Incoming inspection',
    });
    const create = vi.fn().mockResolvedValue({
      ...mockRequest,
      materialRequest: {
        requestedName: 'Unregistered bearing',
        status: 'PENDING',
      },
      partName: 'Unregistered bearing',
    });
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create } }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      null,
      {
        category: 'INCOMING',
        processId: 'process-1',
        reporter: 'Workshop',
        requestedPartName: 'Unregistered bearing',
        responsibilityType: 'SUPPLIER',
        responsibleDepartmentId: 'dept-purchasing',
        supplierId: 'supplier-1',
        workOrderNumber: 'WO-001',
      },
      true,
      'V2',
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          materialRequest: {
            create: { requestedName: 'Unregistered bearing' },
          },
          partId: null,
          partName: 'Unregistered bearing',
        }),
      }),
    );
    expect(tryAutoDispatch).not.toHaveBeenCalled();
    expect(
      WxSubscribeMessageService.sendPendingDispatchCreated,
    ).not.toHaveBeenCalled();
  });

  it('auto-links an active material for an exact free-input name', async () => {
    vi.mocked(
      SystemService.isIncomingMaterialFreeInputEnabled,
    ).mockResolvedValueOnce(true);
    vi.mocked(PartMasterService.findActiveByExactName).mockResolvedValueOnce({
      id: 'part-1',
      name: 'Bearing',
    });
    vi.mocked(
      ProcessMasterService.assertInspectionRequestOption,
    ).mockResolvedValueOnce({
      id: 'process-1',
      name: 'Incoming inspection',
    });
    const { buildGovernedCanonicalWritePairForTable } = await import(
      '~/utils/governed-write'
    );
    vi.mocked(buildGovernedCanonicalWritePairForTable).mockResolvedValueOnce({
      processId: 'process-1',
      processName: 'Incoming inspection',
    });
    const create = vi.fn().mockResolvedValue({
      ...mockRequest,
      partId: 'part-1',
      partName: 'Bearing',
      materialRequest: null,
    });
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create } }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      null,
      {
        category: 'INCOMING',
        processId: 'process-1',
        requestedPartName: ' Bearing ',
        responsibilityType: 'SUPPLIER',
        responsibleDepartmentId: 'dept-purchasing',
        supplierId: 'supplier-1',
        workOrderNumber: 'WO-001',
      },
      false,
      'V2',
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          partId: 'part-1',
          partName: 'Bearing',
        }),
      }),
    );
    expect(create.mock.calls[0]?.[0].data).not.toHaveProperty(
      'materialRequest',
    );
  });

  it.each([
    {
      body: {
        componentName: 'Component A',
        partName: 'Bearing',
        processName: 'Welding',
        teamId: 'team-1',
        workOrderNumber: 'WO-001',
      },
      category: 'PROCESS',
      incoming: false,
    },
    {
      body: {
        partName: 'Bearing',
        processName: 'Incoming inspection',
        supplierId: 'supplier-1',
        workOrderNumber: 'WO-001',
      },
      category: 'INCOMING',
      incoming: true,
    },
  ])('persists $category category on creation', async (scenario) => {
    vi.mocked(isIncomingInspectionRequestProcess).mockReturnValue(
      scenario.incoming,
    );
    const create = vi.fn().mockResolvedValue(mockRequest);
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({ qms_inspection_requests: { create } }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      scenario.body,
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ category: scenario.category }),
      }),
    );
  });

  it('rejects V2 non-assembly process requests without a component', async () => {
    await expect(
      InspectionRequestCreateService.createRequest(
        {} as any,
        { id: 'user-1', username: 'admin' } as any,
        {
          category: 'PROCESS',
          partId: 'part-1',
          processId: 'process-1',
          responsibilityType: 'INTERNAL_DEPARTMENT',
          responsibleDepartmentId: 'dept-assembly',
          teamId: 'team-1',
          workOrderNumber: 'WO-001',
        },
        false,
        'V2',
      ),
    ).rejects.toMatchObject({ code: 'COMPONENT_NAME_REQUIRED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('should not audit log when isPublic is true', async () => {
    const { recordBusinessAuditLog } = await import(
      '~/modules/system-log/audit-log'
    );
    (prisma.$transaction as any).mockImplementation(async (cb: any) =>
      cb({
        qms_inspection_requests: {
          create: vi.fn().mockResolvedValue(mockRequest),
        },
      }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        componentName: 'Component A',
        partName: 'Bearing',
        processName: 'Welding',
      },
      true,
    );

    expect(recordBusinessAuditLog).not.toHaveBeenCalled();
  });

  it('should call publishInspectionRequestCreated after creation', async () => {
    const { publishInspectionRequestCreated } = await import(
      '~/modules/inspection/inspection-request-events'
    );
    (prisma.$transaction as any).mockImplementation(async (cb: any) =>
      cb({
        qms_inspection_requests: {
          create: vi.fn().mockResolvedValue(mockRequest),
        },
      }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        componentName: 'Component A',
        partName: 'Bearing',
        processName: 'Welding',
      },
    );

    expect(publishInspectionRequestCreated).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'req-1' }),
    );
  });

  it('suppresses pending alerts and keeps internal dispatch data off the public receipt', async () => {
    const { WxSubscribeMessageService } = await import('~/modules/user');
    const { notifyTelegramNewRequest } = await import('~/utils/telegram-bot');
    const { publishInspectionRequestCreated } = await import(
      './inspection-request-events'
    );
    vi.mocked(tryAutoDispatch).mockResolvedValueOnce({
      status: 'DISPATCHED',
      inspectorId: 'qc',
      dispatchHistory: [{ ruleId: 'internal' }],
    } as never);
    const receipt =
      await InspectionRequestCreateService.applyCreateRequestPostCommitEffects({
        body: {},
        created: mockRequest as never,
        event: {} as never,
        isPublic: true,
        payload: {} as never,
        userinfo: null,
      });
    expect(receipt).not.toHaveProperty('dispatchHistory');
    expect(publishInspectionRequestCreated).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'DISPATCHED' }),
    );
    expect(
      WxSubscribeMessageService.sendPendingDispatchCreated,
    ).not.toHaveBeenCalled();
    expect(notifyTelegramNewRequest).not.toHaveBeenCalled();
  });

  it('should send pending dispatch notification after creation', async () => {
    const { WxSubscribeMessageService } = await import('~/modules/user');
    (prisma.$transaction as any).mockImplementation(async (cb: any) =>
      cb({
        qms_inspection_requests: {
          create: vi.fn().mockResolvedValue(mockRequest),
        },
      }),
    );

    await InspectionRequestCreateService.createRequest(
      {} as any,
      { id: 'user-1', username: 'admin' } as any,
      {
        componentName: 'Component A',
        partName: 'Bearing',
        processName: 'Welding',
      },
    );

    expect(
      WxSubscribeMessageService.sendPendingDispatchCreated,
    ).toHaveBeenCalledWith({
      partName: 'Bearing',
      reporter: 'Workshop',
      requestNo: 'REQ-20260611-001',
      workOrderNumber: 'WO-001',
    });
  });
});
