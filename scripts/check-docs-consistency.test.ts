import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

it('documents the scopes accepted by the Web E2E runner without duplicating case counts', () => {
  const runner = readFileSync('scripts/e2e/run.mjs', 'utf8');
  const guide = readFileSync('docs/testing.md', 'utf8');
  const manifest = runner
    .split('const expectedTests = {')[1]
    ?.split('}[scope]')[0];
  expect(manifest).toBeTruthy();
  const scopes = Array.from(
    (manifest ?? '').matchAll(/^\s*'?([\w-]+)'?:\s*\d+,/gm),
    (match) => match[1],
  ).filter((scope) => scope !== 'all');
  const examples = Array.from(
    guide.matchAll(/^QGS_E2E_SCOPE=([\w-]+)\s+pnpm test:e2e/gm),
    (match) => match[1],
  );
  expect(scopes.length).toBeGreaterThan(0);
  expect(examples.sort()).toEqual(scopes.sort());
});

it('keeps the data contract linked to the implemented shared error dictionary', () => {
  const source = 'packages/qgs-shared/src/enums/error-code.ts';
  const contract = readFileSync('docs/data-contract.md', 'utf8');
  expect(readFileSync(source, 'utf8')).toContain('export const ErrorCode =');
  expect(contract).toContain(`(../${source})`);
  expect(contract).not.toMatch(/错误码字典（待建）|ErrorCode.*待建/);
});
