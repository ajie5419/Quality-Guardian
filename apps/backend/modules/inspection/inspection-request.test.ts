import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InspectionRecordCreateService } from '~/modules/inspection/inspection-record-create.service';

import {
  buildInspectionRecordFromRequest,
  buildInspectionRequestNo,
  INCOMING_INSPECTION_PROCESS_NAME,
} from './inspection-request';

vi.mock('~/modules/inspection/inspection-record-create.service', () => ({
  InspectionRecordCreateService: {
    create: vi.fn(),
  },
}));

describe('inspection request helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(InspectionRecordCreateService.create).mockResolvedValue({
      id: 'inspection-1',
    } as never);
  });

  it('uses the Shanghai business date at the New Year boundary', () => {
    expect(
      buildInspectionRequestNo({
        count: 0,
        now: new Date('2026-12-31T16:00:00.000Z'),
      }),
    ).toBe('IR-20270101-0001');
  });

  it('keeps the same business date before the New Year boundary', () => {
    expect(
      buildInspectionRequestNo({
        count: 3,
        now: new Date('2026-12-31T15:59:59.999Z'),
      }),
    ).toBe('IR-20261231-0004');
  });

  it('keeps incoming requests as incoming records when process relation is missing', async () => {
    await buildInspectionRecordFromRequest(
      {
        componentName: '',
        mutualCheckResult: 'PASS',
        partName: 'Bearing',
        process: { name: '' },
        processName: INCOMING_INSPECTION_PROCESS_NAME,
        quantity: 10,
        reporter: 'Reporter A',
        requestInfo: JSON.stringify({
          incomingType: '外购件',
          notes: 'Incoming batch',
        }),
        selfCheckResult: 'PASS',
        team: 'Supplier A',
        work_order: { projectName: 'Project A' },
        workOrderNumber: 'WO-001',
      },
      {
        inspector: 'Inspector A',
        result: 'PASS',
      },
    );

    expect(InspectionRecordCreateService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'INCOMING',
        incomingType: '外购件',
        materialName: 'Bearing',
        supplierName: 'Supplier A',
      }),
      undefined,
    );
  });

  it('keeps the persisted incoming category after the process is renamed', async () => {
    await buildInspectionRecordFromRequest(
      {
        category: 'INCOMING',
        componentName: '',
        mutualCheckResult: 'PASS',
        partName: 'Bearing',
        process: { name: 'Renamed receipt verification' },
        processName: INCOMING_INSPECTION_PROCESS_NAME,
        reporter: 'Reporter A',
        selfCheckResult: 'PASS',
        supplierId: 'supplier-1',
        team: 'Supplier A',
        work_order: { projectName: 'Project A' },
        workOrderNumber: 'WO-001',
      },
      { result: 'PASS' },
    );

    expect(InspectionRecordCreateService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'INCOMING',
        supplierId: 'supplier-1',
      }),
      undefined,
    );
  });

  it('honors an explicit hasDocuments choice over attachment count', async () => {
    await buildInspectionRecordFromRequest(
      {
        attachments: [
          { name: 'self-check.pdf', url: 'https://example.com/self.pdf' },
        ],
        componentName: '',
        mutualCheckResult: 'PASS',
        partName: 'Bearing',
        process: { name: '' },
        processName: INCOMING_INSPECTION_PROCESS_NAME,
        quantity: 10,
        reporter: 'Reporter A',
        requestInfo: JSON.stringify({
          incomingType: '外购件',
          notes: 'Incoming batch',
        }),
        selfCheckResult: 'PASS',
        team: 'Supplier A',
        work_order: { projectName: 'Project A' },
        workOrderNumber: 'WO-001',
      },
      {
        attachments: [{ name: 'record.pdf', url: 'https://example.com/r.pdf' }],
        hasDocuments: false,
        inspector: 'Inspector A',
        result: 'PASS',
      },
    );

    expect(InspectionRecordCreateService.create).toHaveBeenCalledWith(
      expect.objectContaining({ hasDocuments: false }),
      undefined,
    );
  });

  it('falls back to attachment count when hasDocuments is not provided', async () => {
    await buildInspectionRecordFromRequest(
      {
        attachments: [
          { name: 'self-check.pdf', url: 'https://example.com/self.pdf' },
        ],
        componentName: '',
        mutualCheckResult: 'PASS',
        partName: 'Bearing',
        process: { name: '' },
        processName: INCOMING_INSPECTION_PROCESS_NAME,
        quantity: 10,
        reporter: 'Reporter A',
        requestInfo: JSON.stringify({
          incomingType: '外购件',
          notes: 'Incoming batch',
        }),
        selfCheckResult: 'PASS',
        team: 'Supplier A',
        work_order: { projectName: 'Project A' },
        workOrderNumber: 'WO-001',
      },
      {
        attachments: [{ name: 'record.pdf', url: 'https://example.com/r.pdf' }],
        inspector: 'Inspector A',
        result: 'PASS',
      },
    );

    expect(InspectionRecordCreateService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        hasDocuments: true,
        hasSelfCheckDocuments: true,
      }),
      undefined,
    );
    const payload = vi.mocked(InspectionRecordCreateService.create).mock
      .calls[0][0];
    expect(JSON.parse(String(payload.selfCheckDocuments))).toEqual([
      expect.objectContaining({
        name: 'self-check.pdf',
        url: 'https://example.com/self.pdf',
      }),
    ]);
  });
});
