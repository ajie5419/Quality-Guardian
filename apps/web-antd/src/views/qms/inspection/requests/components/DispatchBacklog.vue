<script setup lang="ts">
import type { BacklogPage, BacklogResult } from '#/api/qms/auto-dispatch';

import { computed, onMounted, ref } from 'vue';

import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Modal,
  Spin,
  Tag,
} from 'ant-design-vue';

import { executeBacklog, previewBacklog } from '#/api/qms/auto-dispatch';
import { useErrorHandler } from '#/hooks/useErrorHandler';

const emit = defineEmits<{ close: []; refreshed: [] }>();
const { handleApiError } = useErrorHandler();
const busy = ref(false);
const notify = ref(false);
const page = ref<BacklogPage>();
const result = ref<BacklogResult>();
const eligible = computed(
  () => page.value?.items.filter((i) => i.ruleId && !i.reason) ?? [],
);
const approvalCount = computed(
  () => eligible.value.filter((i) => i.approve).length,
);

async function load(after?: string) {
  if (busy.value) return;
  busy.value = true;
  result.value = undefined;
  notify.value = false;
  try {
    page.value = await previewBacklog(after);
  } catch (error) {
    page.value = undefined;
    handleApiError(error, '预览历史待派单');
  } finally {
    busy.value = false;
  }
}

async function execute() {
  if (busy.value || result.value || !page.value || eligible.value.length === 0)
    return;
  busy.value = true;
  try {
    result.value = await executeBacklog(
      page.value.version,
      eligible.value,
      notify.value,
    );
    emit('refreshed');
  } catch (error) {
    page.value = undefined;
    handleApiError(error, '执行历史派单，请重新预览');
    emit('refreshed');
  } finally {
    busy.value = false;
  }
}
onMounted(() => load());
</script>
<template>
  <Modal
    open
    title="匹配历史待派单"
    width="min(720px, 96vw)"
    :closable="!busy"
    :mask-closable="false"
    :keyboard="!busy"
    @cancel="emit('close')"
  >
    <Spin :spinning="busy">
      <div v-if="page" class="space-y-3 py-3">
        <Alert
          v-if="result"
          :type="result.skipped ? 'warning' : 'success'"
          show-icon
          :message="`已派单 ${result.completed.length} 条，其中自动审批 ${result.approved} 条，跳过 ${result.skipped} 条`"
          description="未成功的任务可重新预览。已派单的任务不会再次分配。"
        />
        <template v-else>
          <p>
            当前待处理 {{ page.total }} 条 · 本批 {{ page.items.length }} 条 ·
            可派单 {{ eligible.length }} 条 · 需人工处理
            {{ page.items.length - eligible.length }} 条
          </p>
          <Alert
            v-if="approvalCount"
            type="warning"
            show-icon
            :message="`确认后将同时审批 ${approvalCount} 条来料申请，自动关联已有物料或创建新物料。`"
          />
        </template>
        <div class="max-h-[45vh] divide-y overflow-y-auto">
          <div
            v-for="item in page.items"
            :key="item.id"
            class="flex flex-wrap items-center justify-between gap-2 py-3"
          >
            <div class="min-w-0 break-words">
              <strong>{{ item.requestNo }}</strong> · {{ item.partName }}
              <div class="text-xs text-gray-500">{{ item.condition }}</div>
            </div>
            <span v-if="item.reason" class="text-gray-500">{{
              item.reason
            }}</span>
            <Tag
              v-else-if="result"
              :color="result.completed.includes(item.id) ? 'green' : 'orange'"
              >{{
                result.completed.includes(item.id) ? '已派单' : '已跳过'
              }}</Tag
            >
            <span v-else
              ><Tag v-if="item.approve" color="blue">自动审批</Tag>派给
              {{ item.inspector }}</span
            >
          </div>
        </div>
        <Empty v-if="page.items.length === 0" description="没有更多待派单" />
        <Checkbox
          v-if="!result && eligible.length > 0"
          v-model:checked="notify"
          :disabled="busy"
          >向本批检验员发送微信派单通知</Checkbox
        >
      </div>
      <Alert
        v-else-if="!busy"
        type="warning"
        message="请重新预览最新任务和规则"
      />
    </Spin>
    <template #footer>
      <div class="flex flex-wrap justify-end gap-2">
        <Button :disabled="busy" @click="emit('close')">关闭</Button>
        <Button :disabled="busy" @click="load()">重新预览</Button>
        <Button v-if="page?.next" :disabled="busy" @click="load(page.next)"
          >预览下一批</Button
        >
        <Button
          v-if="!result"
          type="primary"
          :disabled="busy || eligible.length === 0"
          @click="execute"
          >确认派单（{{ eligible.length }}）</Button
        >
      </div>
    </template>
  </Modal>
</template>
