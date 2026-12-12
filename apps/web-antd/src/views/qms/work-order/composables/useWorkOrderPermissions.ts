import type { ComputedRef } from 'vue';

import { computed, ref } from 'vue';

import { useQmsPermissions } from '#/hooks/useQmsPermissions';

export function useWorkOrderPermissions() {
  const permissions = useQmsPermissions('QMS:WorkOrder');
  const managedByFulfillment = ref<boolean>();
  // Wait for the server mode before offering writes, even to administrators.
  const qmsWrite = (permission: ComputedRef<boolean>) =>
    computed(() => managedByFulfillment.value === false && permission.value);

  return {
    canCreate: qmsWrite(permissions.canCreate),
    canDelete: qmsWrite(permissions.canDelete),
    canEdit: qmsWrite(permissions.canEdit),
    canExport: permissions.canExport,
    canImport: qmsWrite(permissions.canImport),
    managedByFulfillment,
  };
}
