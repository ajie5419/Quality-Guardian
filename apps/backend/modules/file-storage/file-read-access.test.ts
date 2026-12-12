import type { H3Event } from 'h3';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeWrite } from '~/modules/rbac';

import { authorizeFileCenterRead } from './file-read-access';

vi.mock('~/modules/rbac', () => ({ authorizeWrite: vi.fn() }));

describe('authorizeFileCenterRead', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('requires the declared file-center list permission', async () => {
    const event = {} as H3Event;
    const user = { id: 'user-1' };
    vi.mocked(authorizeWrite).mockResolvedValue(user as never);

    await expect(authorizeFileCenterRead(event)).resolves.toBe(user);
    expect(authorizeWrite).toHaveBeenCalledWith(event, 'QMS:FileCenter:List');
  });

  it('propagates authorization failures', async () => {
    const event = {} as H3Event;
    const error = new Error('FORBIDDEN');
    vi.mocked(authorizeWrite).mockRejectedValue(error);

    await expect(authorizeFileCenterRead(event)).rejects.toBe(error);
  });
});
