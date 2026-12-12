<script setup lang="ts">
import type {
  DispatchChange,
  DispatchConfig,
  DispatchOption,
  DispatchRule,
} from '#/api/qms/auto-dispatch';

import { computed, ref } from 'vue';

import { IconifyIcon } from '@vben/icons';

import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  message,
  Modal,
  Popconfirm,
  Select,
  Spin,
  Switch,
  Tag,
} from 'ant-design-vue';

import {
  changeDispatchConfig,
  getDispatchConfig,
  previewDispatch,
} from '#/api/qms/auto-dispatch';
import { useErrorHandler } from '#/hooks/useErrorHandler';

import DispatchBacklog from './DispatchBacklog.vue';

const emit = defineEmits<{ refreshed: [] }>();
const backlog = ref(false);
const { handleApiError } = useErrorHandler();
const open = ref(false);
const busy = ref(false);
const config = ref<DispatchConfig>();
const editor = ref<'preview' | 'rule'>();
const result = ref('');
const blank = (): DispatchRule => ({
  processId: null,
  responsibilityKey: null,
  inspectorId: '',
  isAutoApprovalEnabled: false,
  remark: '',
  isEnabled: true,
});
const form = ref<DispatchRule>(blank());
const selected = computed(() =>
  Boolean(form.value.processId || form.value.responsibilityKey),
);
const ranked = computed(() => {
  const rank = (rule: DispatchRule) =>
    (rule.responsibilityKey ? 2 : 0) + (rule.processId ? 1 : 0);
  return [...(config.value?.rules ?? [])].sort((a, b) => rank(b) - rank(a));
});

function label(options: DispatchOption[], id: null | string) {
  return id
    ? options.find((o) => o.value === id)?.label || `已失效 · ${id}`
    : '全部';
}

async function load() {
  busy.value = true;
  try {
    config.value = await getDispatchConfig();
  } catch (error) {
    config.value = undefined;
    handleApiError(error, '读取自动派单配置');
  } finally {
    busy.value = false;
  }
}

function show() {
  open.value = true;
  void load();
}

function edit(rule?: DispatchRule) {
  form.value = rule ? { ...rule, remark: rule.remark || '' } : blank();
  editor.value = 'rule';
}

function testMatch() {
  form.value = blank();
  result.value = '';
  editor.value = 'preview';
}

function savedRule(rule: DispatchRule): DispatchChange {
  return {
    action: 'save',
    id: rule.id,
    isAutoApprovalEnabled: Boolean(rule.isAutoApprovalEnabled),
    inspectorId: rule.inspectorId,
    remark: rule.remark || '',
    isEnabled: rule.isEnabled,
    processId: rule.processId || null,
    responsibilityKey: rule.responsibilityKey || null,
  };
}

async function change(command: DispatchChange) {
  if (!config.value || busy.value) return;
  busy.value = true;
  try {
    await changeDispatchConfig(command, config.value.version);
    editor.value = undefined;
    message.success('自动派单配置已更新');
    await load();
    if (
      config.value?.isEnabled &&
      command.action !== 'delete' &&
      command.isEnabled
    ) {
      Modal.confirm({
        title: '是否匹配历史待派单？',
        content: '先预览匹配结果，确认后才会审批物料或派单。',
        okText: '预览历史任务',
        cancelText: '暂不处理',
        onOk: () => {
          backlog.value = true;
        },
      });
    }
  } catch (error) {
    handleApiError(error, '更新自动派单配置');
  } finally {
    busy.value = false;
  }
}

async function submit() {
  if (busy.value || !selected.value) return;
  if (editor.value === 'rule') {
    await change(savedRule(form.value));
    return;
  }
  busy.value = true;
  try {
    const response = await previewDispatch({
      processId: form.value.processId || null,
      responsibilityKey: form.value.responsibilityKey || null,
    });
    result.value = response.message;
  } catch (error) {
    handleApiError(error, '测试派单规则');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Button @click="show">
    <template #icon><IconifyIcon icon="lucide:workflow" /></template>
    自动派单设置
  </Button>
  <Drawer
    v-model:open="open"
    title="自动派单设置"
    width="min(760px, 100vw)"
    :mask-closable="!busy"
  >
    <template #extra
      ><Button :disabled="busy" @click="load">刷新</Button></template
    >
    <Spin :spinning="busy">
      <div v-if="config" class="space-y-5">
        <section
          class="flex items-center justify-between gap-4 rounded-lg border border-gray-200 p-4"
        >
          <div>
            <h3 class="mb-1 font-medium">
              自动派单
              <Tag :color="config.isEnabled ? 'green' : 'default'">{{
                config.isEnabled ? '已开启' : '已关闭'
              }}</Tag>
            </h3>
            <p class="m-0 text-xs leading-5 text-gray-500">
              新报检和物料审批通过后自动匹配。历史任务需单独预览并确认。
            </p>
          </div>
          <Switch
            aria-label="自动派单总开关"
            :checked="config.isEnabled"
            :disabled="busy"
            @change="
              (value) => change({ action: 'switch', isEnabled: Boolean(value) })
            "
          />
        </section>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="font-medium">派单规则 · {{ ranked.length }}</div>
          <div class="flex flex-wrap gap-2">
            <Button
              :disabled="!config.isEnabled || busy"
              @click="backlog = true"
              >匹配历史待派单</Button
            >
            <Button @click="testMatch">测试规则匹配</Button>
            <Button type="primary" @click="edit()">新增规则</Button>
          </div>
        </div>
        <p class="text-xs leading-5 text-gray-500">
          优先匹配工序和班组组合，其次班组，最后工序。未匹配或指定人员失效时，转人工派单。
        </p>
        <Empty
          v-if="ranked.length === 0"
          description="尚未配置规则，报检单将由人工派单"
        />
        <div
          v-else
          class="divide-y divide-gray-100 rounded-lg border border-gray-200"
        >
          <section
            v-for="rule in ranked"
            :key="rule.id"
            class="flex flex-wrap items-center justify-between gap-3 p-4"
          >
            <div class="min-w-0 flex-1 basis-72 break-words">
              <div class="mb-1 text-xs text-gray-500">
                工序 · {{ label(config.processes, rule.processId) }} · 班组 ·
                {{ label(config.teams, rule.responsibilityKey) }}
              </div>
              <strong class="font-medium">{{
                label(config.inspectors, rule.inspectorId)
              }}</strong>
              <Tag v-if="rule.isAutoApprovalEnabled" color="blue"
                >自动审批来料物料</Tag
              >
              <div v-if="rule.remark" class="mt-1 text-xs text-gray-500">
                {{ rule.remark }}
              </div>
            </div>
            <div class="flex items-center gap-3">
              <Switch
                :aria-label="`启用规则 ${rule.id}`"
                :disabled="busy"
                :checked="rule.isEnabled"
                @change="
                  (value) =>
                    change(savedRule({ ...rule, isEnabled: Boolean(value) }))
                "
              />
              <Button type="link" size="small" @click="edit(rule)">编辑</Button>
              <Popconfirm
                title="确认删除这条派单规则？"
                @confirm="change({ action: 'delete', id: rule.id! })"
              >
                <Button danger type="link" size="small">删除</Button>
              </Popconfirm>
            </div>
          </section>
        </div>
      </div>
      <Empty v-else-if="!busy" description="配置加载失败，请刷新重试" />
    </Spin>
  </Drawer>
  <DispatchBacklog
    v-if="backlog"
    @close="backlog = false"
    @refreshed="emit('refreshed')"
  />
  <Modal
    v-if="config"
    :open="!!editor"
    :title="
      editor === 'preview' ? '测试规则匹配' : form.id ? '编辑规则' : '新增规则'
    "
    :confirm-loading="busy"
    :ok-text="editor === 'preview' ? '测试匹配' : '保存'"
    :ok-button-props="{
      disabled: !selected || (editor === 'rule' && !form.inspectorId),
    }"
    @ok="submit"
    @cancel="editor = undefined"
  >
    <div class="space-y-4 py-3">
      <p class="text-sm text-gray-500">
        {{
          editor === 'preview'
            ? '仅模拟启用的规则，忽略总开关，不创建任务或发送通知。'
            : '工序与班组至少选一项，留空表示全部。'
        }}
      </p>
      <div
        v-for="field in ['processId', 'responsibilityKey'] as const"
        :key="field"
      >
        <div class="mb-1">{{ field === 'processId' ? '工序' : '班组' }}</div>
        <Select
          :value="form[field] || undefined"
          class="w-full"
          :aria-label="field === 'processId' ? '工序' : '班组'"
          allow-clear
          show-search
          option-filter-prop="label"
          :placeholder="editor === 'preview' ? '未指定' : '全部'"
          :options="field === 'processId' ? config.processes : config.teams"
          @change="
            (value) => {
              form[field] = value ? String(value) : null;
              result = '';
            }
          "
        />
      </div>
      <template v-if="editor === 'rule'">
        <div>
          <div class="mb-1">检验员 <span class="text-red-500">*</span></div>
          <Select
            class="w-full"
            aria-label="检验员"
            :value="form.inspectorId || undefined"
            show-search
            option-filter-prop="label"
            placeholder="选择在用的 QC 检验员"
            :options="config.inspectors"
            @change="(value) => (form.inspectorId = String(value))"
          />
        </div>
        <div>
          <div class="mb-1">备注</div>
          <Input.TextArea
            v-model:value="form.remark"
            :maxlength="300"
            :rows="2"
            show-count
          />
        </div>
        <div class="flex items-center gap-3">
          自动审批新物料
          <Switch
            v-model:checked="form.isAutoApprovalEnabled"
            aria-label="自动审批新物料"
          />
        </div>
        <p class="text-xs text-gray-500">
          仅限命中本规则的来料报检。开启后可自动创建物料并派单，需具备物料审批权限。重名、停用、已删除或名称异常的物料保留人工审核。
        </p>
        <div class="flex items-center gap-3">
          启用规则
          <Switch v-model:checked="form.isEnabled" aria-label="启用规则" />
        </div>
      </template>
      <Alert v-else-if="result" :message="result" show-icon type="info" />
    </div>
  </Modal>
</template>
