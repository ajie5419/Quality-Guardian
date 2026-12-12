import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

import { Button, Modal, Select, Switch } from 'ant-design-vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import AutoDispatchSettings from './AutoDispatchSettings.vue';

const api = vi.hoisted(() => ({
  getDispatchConfig: vi.fn(),
  changeDispatchConfig: vi.fn(),
  previewDispatch: vi.fn(),
}));
vi.mock('#/api/qms/auto-dispatch', () => api);
vi.mock('#/hooks/useErrorHandler', () => ({
  useErrorHandler: () => ({ handleApiError: vi.fn() }),
}));
vi.mock('@vben/icons', () => ({ IconifyIcon: { template: '<span/>' } }));
const config = {
  isEnabled: false,
  version: 3,
  processes: [{ value: 'p', label: '焊接' }],
  teams: [{ value: 'INTERNAL_DEPARTMENT:t', label: '一班' }],
  inspectors: [{ value: 'qc', label: '陈七' }],
  rules: [],
};
beforeEach(() => {
  vi.clearAllMocks();
  api.getDispatchConfig.mockResolvedValue(config);
  api.previewDispatch.mockResolvedValue({ message: '命中焊接' });
});
afterEach(() => {
  document.body.innerHTML = '';
});

async function setup() {
  const wrapper = mount(AutoDispatchSettings, { attachTo: document.body });
  async function click(text: string) {
    const button = wrapper
      .findAllComponents(Button)
      .find((item) => item.text().includes(text));
    if (!button) throw new Error(`Missing button: ${text}`);
    await button.trigger('click');
    await flushPromises();
  }
  await click('自动派单设置');
  return { wrapper, click };
}

it('previews without persisting a rule while the master switch is off', async () => {
  const { wrapper, click } = await setup();
  expect(wrapper.findComponent(Switch).props('checked')).toBe(false);
  await click('测试规则匹配');
  const modal = wrapper.getComponent(Modal);
  expect(modal.props('okButtonProps')?.disabled).toBe(true);
  const fields = wrapper.findAllComponents(Select);
  fields[0]!.vm.$emit('change', 'p');
  await nextTick();
  modal.vm.$emit('ok');
  await flushPromises();
  expect(api.previewDispatch).toHaveBeenCalledWith({
    processId: 'p',
    responsibilityKey: null,
  });
  expect(api.changeDispatchConfig).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('命中焊接');
  wrapper.unmount();
});

it('requires a condition and an inspector and saves canonical identifiers', async () => {
  const { wrapper, click } = await setup();
  await click('新增规则');
  const modal = wrapper.getComponent(Modal);
  const fields = wrapper.findAllComponents(Select);
  fields[1]!.vm.$emit('change', 'INTERNAL_DEPARTMENT:t');
  await nextTick();
  expect(modal.props('okButtonProps')?.disabled).toBe(true);
  fields[2]!.vm.$emit('change', 'qc');
  await nextTick();
  expect(modal.props('okButtonProps')?.disabled).toBe(false);
  modal.vm.$emit('ok');
  await flushPromises();
  expect(api.changeDispatchConfig).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'save',
      responsibilityKey: 'INTERNAL_DEPARTMENT:t',
      processId: null,
      inspectorId: 'qc',
      isEnabled: true,
    }),
    3,
  );
  wrapper.unmount();
});
