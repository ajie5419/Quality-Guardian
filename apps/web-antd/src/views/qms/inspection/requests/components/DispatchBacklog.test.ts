import { flushPromises, mount } from '@vue/test-utils';

import { Button, Checkbox } from 'ant-design-vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import DispatchBacklog from './DispatchBacklog.vue';

const api = vi.hoisted(() => ({
  previewBacklog: vi.fn(),
  executeBacklog: vi.fn(),
}));
vi.mock('#/api/qms/auto-dispatch', () => api);
vi.mock('#/hooks/useErrorHandler', () => ({
  useErrorHandler: () => ({ handleApiError: vi.fn() }),
}));
const item = {
  id: 'r',
  ruleId: 'rule',
  requestNo: 'IR1',
  approve: true,
  partName: '轴承',
  inspector: '陈七',
  reason: '',
};
const manual = { id: 'm', requestNo: 'IR2', reason: '未匹配规则' };
beforeEach(() => {
  vi.resetAllMocks();
  api.previewBacklog.mockResolvedValue({
    items: [item, manual],
    version: 4,
    total: 25,
    next: 'after',
  });
  api.executeBacklog.mockResolvedValue({
    completed: ['r'],
    approved: 1,
    skipped: 0,
  });
});
afterEach(() => {
  document.body.innerHTML = '';
});
async function setup() {
  const wrapper = mount(DispatchBacklog, { attachTo: document.body });
  await flushPromises();
  const click = async (text: string) => {
    const btn = wrapper
      .findAllComponents(Button)
      .find((b) => b.text().replaceAll(/\s/gu, '').includes(text));
    if (!btn) throw new Error(text);
    await btn.trigger('click');
    await flushPromises();
  };
  return { wrapper, click };
}
it('previews only and closes without writes', async () => {
  const { wrapper, click } = await setup();
  expect(document.body.textContent).toContain('未匹配规则');
  expect(document.body.textContent).toContain('陈七');
  expect(document.body.textContent).toContain('审批 1 条');
  await click('关闭');
  expect(wrapper.emitted('close')).toHaveLength(1);
  expect(api.executeBacklog).not.toHaveBeenCalled();
  wrapper.unmount();
});
it.each([false, true])(
  'submits only eligible snapshots with notify=%s',
  async (notify) => {
    const { wrapper, click } = await setup();
    if (notify)
      await wrapper.getComponent(Checkbox).get('input').setValue(true);
    await click('确认派单');
    expect(api.executeBacklog).toHaveBeenCalledWith(4, [item], notify);
    expect(wrapper.emitted('refreshed')).toHaveLength(1);
    expect(document.body.textContent).toContain('已派单 1 条');
    await click('预览下一批');
    expect(api.previewBacklog).toHaveBeenLastCalledWith('after');
    expect(wrapper.getComponent(Checkbox).props('checked')).toBe(false);
    wrapper.unmount();
  },
);
