import { flushPromises, mount } from '@vue/test-utils';

import { Modal, Switch } from 'ant-design-vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import Settings from './index.vue';

const api = vi.hoisted(() => ({
  changeWorkOrderSwitch: vi.fn(),
  getWorkOrderSwitch: vi.fn(),
  canEdit: vi.fn(),
}));
vi.mock('#/api/system/business-switches', () => api);
vi.mock('@vben/access', () => ({
  useAccess: () => ({ hasAccessByCodes: api.canEdit }),
}));
vi.mock('@vben/common-ui', () => ({
  Page: { template: '<div><slot /></div>' },
}));
vi.mock('#/hooks/useErrorHandler', () => ({
  useErrorHandler: () => ({ handleApiError: vi.fn() }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  api.canEdit.mockReturnValue(true);
  api.getWorkOrderSwitch.mockResolvedValue({ isEnabled: false, version: 0 });
});
afterEach(() => {
  document.body.innerHTML = '';
});

it('only changes ownership after confirmation and supports switching back', async () => {
  const wrapper = mount(Settings);
  await flushPromises();
  const toggle = wrapper.getComponent(Switch);
  const modal = wrapper.getComponent(Modal);
  expect(toggle.props('checked')).toBe(false);
  await toggle.trigger('click');
  expect(modal.props('open')).toBe(true);
  modal.vm.$emit('cancel');
  await flushPromises();
  expect(api.changeWorkOrderSwitch).not.toHaveBeenCalled();
  for (const [version, isEnabled] of [
    [0, true],
    [1, false],
  ] as const) {
    await toggle.trigger('click');
    api.changeWorkOrderSwitch.mockResolvedValue({
      isEnabled,
      version: version + 1,
    });
    modal.vm.$emit('ok');
    await flushPromises();
    expect(api.changeWorkOrderSwitch).toHaveBeenLastCalledWith({
      isEnabled,
      version,
    });
    expect(toggle.props('checked')).toBe(isEnabled);
  }
  wrapper.unmount();
});

it('reloads the current owner on conflict', async () => {
  const wrapper = mount(Settings);
  await flushPromises();
  api.changeWorkOrderSwitch.mockRejectedValue(new Error('stale'));
  api.getWorkOrderSwitch.mockResolvedValue({ isEnabled: true, version: 1 });
  await wrapper.getComponent(Switch).trigger('click');
  wrapper.getComponent(Modal).vm.$emit('ok');
  await flushPromises();
  expect(wrapper.text()).toContain('已开启');
  expect(api.getWorkOrderSwitch).toHaveBeenCalledTimes(2);
  wrapper.unmount();
});

it('disables switching without edit permission', async () => {
  api.canEdit.mockReturnValue(false);
  const wrapper = mount(Settings);
  await flushPromises();
  expect(wrapper.getComponent(Switch).props('disabled')).toBe(true);
  wrapper.unmount();
});

it('does not display a false off state when loading fails', async () => {
  api.getWorkOrderSwitch.mockRejectedValue(new Error('network'));
  const wrapper = mount(Settings);
  await flushPromises();
  expect(wrapper.findComponent(Switch).exists()).toBe(false);
  expect(wrapper.text()).toContain('读取工单维护方失败');
  wrapper.unmount();
});
