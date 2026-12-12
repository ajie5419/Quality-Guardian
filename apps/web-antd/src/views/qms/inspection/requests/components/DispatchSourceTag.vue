<script setup lang="ts">
import type { InspectionRequest } from '@qgs/shared';

import { computed } from 'vue';

import { Tag } from 'ant-design-vue';

import { dispatchSourceLabels } from '../dispatch-source';

const props = defineProps<{ record: InspectionRequest }>();
defineEmits<{ detail: [] }>();
const latest = computed(() => props.record.dispatchHistory?.at(-1));
const colors = {
  AUTO: 'green',
  MANUAL: 'blue',
  REASSIGN: 'orange',
  UNMATCHED: 'default',
  FALLBACK: 'gold',
};
</script>
<template>
  <button
    v-if="latest || record.dispatchedAt"
    type="button"
    aria-label="查看派单记录"
    class="cursor-pointer"
    @click="$emit('detail')"
  >
    <Tag
      v-if="latest"
      :color="colors[latest.source]"
      :title="latest.reason || latest.condition"
      >{{ dispatchSourceLabels[latest.source] }}</Tag
    >
    <Tag v-else color="blue">人工派单</Tag>
  </button>
</template>
