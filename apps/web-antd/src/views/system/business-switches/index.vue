<script setup lang="ts">
import type { WorkOrderSwitch } from '#/api/system/business-switches';

import { computed, onMounted, ref } from 'vue';

import { useAccess } from '@vben/access';
import { Page } from '@vben/common-ui';

import {
  Alert,
  Button,
  Card,
  message,
  Modal,
  Spin,
  Switch,
} from 'ant-design-vue';

import {
  changeWorkOrderSwitch,
  getWorkOrderSwitch,
} from '#/api/system/business-switches';
import { useErrorHandler } from '#/hooks/useErrorHandler';

const { hasAccessByCodes } = useAccess();
const { handleApiError } = useErrorHandler();
const canEdit = computed(() =>
  hasAccessByCodes(['System:BusinessSwitches:Edit']),
);
const current = ref<WorkOrderSwitch>();
const pending = ref<WorkOrderSwitch>();
const busy = ref(false);

async function load() {
  busy.value = true;
  try {
    current.value = await getWorkOrderSwitch();
  } catch (error) {
    current.value = undefined;
    handleApiError(error, '读取工单维护方');
  } finally {
    busy.value = false;
  }
}

function confirmChange() {
  if (!current.value || busy.value || !canEdit.value) return;
  pending.value = {
    version: current.value.version,
    isEnabled: !current.value.isEnabled,
  };
}

async function save() {
  if (!pending.value || busy.value || !canEdit.value) return;
  busy.value = true;
  try {
    current.value = await changeWorkOrderSwitch(pending.value);
    message.success('工单维护方已切换，请刷新已打开的工单页面');
  } catch (error) {
    handleApiError(error, '切换工单维护方');
    await load();
  } finally {
    pending.value = undefined;
    busy.value = false;
  }
}
onMounted(load);
</script>

<template>
  <Page title="业务功能开关">
    <Card title="工单管理">
      <template #extra
        ><Button :disabled="busy || !!pending" @click="load"
          >刷新</Button
        ></template
      >
      <Spin :spinning="busy">
        <div v-if="current" class="flex items-start justify-between gap-4">
          <div>
            <h3 class="mb-2 text-base font-medium">履约系统接管工单</h3>
            <p>
              {{
                current.isEnabled
                  ? '已开启，工单由履约系统维护，QMS 仅可查看和导出工单。'
                  : '已关闭，工单由 QMS 维护，履约系统禁止写入。'
              }}
            </p>
            <p class="mt-2 text-sm text-gray-500">
              切换对所有用户立即生效。工单要求、统计和只读同步不受影响。
            </p>
          </div>
          <Switch
            aria-label="履约系统接管工单"
            :checked="current.isEnabled"
            :disabled="busy || !canEdit || !!pending"
            @change="confirmChange"
          />
        </div>
        <Alert
          v-else-if="!busy"
          type="error"
          message="读取工单维护方失败，请刷新重试"
          show-icon
        />
      </Spin>
    </Card>
    <Modal
      :open="!!pending"
      :confirm-loading="busy"
      :closable="!busy"
      :mask-closable="false"
      :keyboard="!busy"
      :cancel-button-props="{ disabled: busy }"
      :title="
        pending?.isEnabled
          ? '确认由履约系统接管工单？'
          : '确认恢复 QMS 维护工单？'
      "
      :ok-text="pending?.isEnabled ? '确认接管' : '恢复 QMS 维护'"
      cancel-text="取消"
      @ok="save"
      @cancel="pending = undefined"
    >
      <p>
        {{
          pending?.isEnabled
            ? '请确认已备份数据库、暂停工单写入且履约系统已就绪。切换后 QMS 将停止新增、编辑、导入和删除工单。'
            : '请确认履约系统已停止写入。切换后履约系统将失去工单写入权限，QMS 恢复按原权限维护工单。'
        }}
      </p>
    </Modal>
  </Page>
</template>
