import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// The root vitest config excludes the whole e2e directory because Playwright
// owns it. That exclusion also hid safety.test.mjs, so the ownership and
// port-binding invariants guarding every E2E run were asserted by nothing.
// This config runs only that file, with no dependency on the E2E lifecycle.
export default defineConfig({
  // Without an explicit root, vitest resolves include patterns against the
  // working directory, so the file under scripts/e2e would never be collected.
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    environment: 'node',
    include: ['safety.test.mjs'],
  },
});
