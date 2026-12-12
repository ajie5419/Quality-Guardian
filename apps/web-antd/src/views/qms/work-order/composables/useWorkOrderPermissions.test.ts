import { ref } from 'vue';

import { expect, it, vi } from 'vitest';

import { useWorkOrderPermissions } from './useWorkOrderPermissions';

vi.mock('#/hooks/useQmsPermissions', () => ({
  useQmsPermissions: () => ({
    canCreate: ref(true),
    canDelete: ref(false),
    canEdit: ref(true),
    canExport: ref(true),
    canImport: ref(true),
  }),
}));

it('keeps export and gates each QMS write by the server mode and user permissions', () => {
  const access = useWorkOrderPermissions();
  const writes = () => [
    access.canCreate.value,
    access.canEdit.value,
    access.canImport.value,
    access.canDelete.value,
  ];
  expect(writes()).toEqual([false, false, false, false]);
  access.managedByFulfillment.value = false;
  expect(writes()).toEqual([true, true, true, false]);
  expect(access.canExport.value).toBe(true);
  access.managedByFulfillment.value = true;
  expect(writes()).toEqual([false, false, false, false]);
  expect(access.canExport.value).toBe(true);
});
