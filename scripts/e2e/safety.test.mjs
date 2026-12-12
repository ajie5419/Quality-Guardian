import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import {
  ownerLabel as backendOwnerLabel,
  backends,
  createArgs,
  resolveContainerBackend,
} from './container-backend.mjs';
import { assertOwnedResource, assertTarget, ownerLabel } from './safety.mjs';

function target() {
  const id = randomBytes(12).toString('hex');
  const secret = randomBytes(32).toString('hex');
  return {
    QGS_E2E_MODE: 'isolated',
    NODE_ENV: 'test',
    QGS_E2E_RUN_ID: id,
    QGS_E2E_OWNER: id,
    DATABASE_URL: `mysql://qgs_${id}:${secret}@127.0.0.1:45001/qgs_e2e_${id}`,
    REDIS_URL: `redis://default:${secret}@127.0.0.1:45002/0`,
    QGS_E2E_MYSQL_CONTAINER: `qgs-e2e-${id}-mysql`,
    QGS_E2E_MYSQL_PORT: '45001',
    QGS_E2E_REDIS_CONTAINER: `qgs-e2e-${id}-redis`,
    QGS_E2E_REDIS_PORT: '45002',
  };
}

it('accepts an explicit owned loopback target', () => {
  expect(() => assertTarget(target())).not.toThrow();
});

for (const [description, change] of [
  [
    'missing test mode',
    (env) => {
      delete env.QGS_E2E_MODE;
    },
  ],
  [
    'production mode',
    (env) => {
      env.NODE_ENV = 'production';
    },
  ],
  [
    'foreign owner',
    (env) => {
      env.QGS_E2E_OWNER = randomBytes(12).toString('hex');
    },
  ],
  [
    'shared database despite a test suffix',
    (env) => {
      env.DATABASE_URL = env.DATABASE_URL.replace(
        /qgs_e2e_[a-f\d]+$/,
        'shared_test',
      );
    },
  ],
  [
    'remote MySQL host',
    (env) => {
      env.DATABASE_URL = env.DATABASE_URL.replace(
        '127.0.0.1',
        'db.example.com',
      );
    },
  ],
  [
    'remote Redis host',
    (env) => {
      env.REDIS_URL = env.REDIS_URL.replace('127.0.0.1', 'redis.example.com');
    },
  ],
  [
    'shared port',
    (env) => {
      env.DATABASE_URL = env.DATABASE_URL.replace('45001', '3306');
    },
  ],
  [
    'shared account',
    (env) => {
      env.DATABASE_URL = env.DATABASE_URL.replace(/qgs_[a-f\d]+:/, 'root:');
    },
  ],
  [
    'unowned published port',
    (env) => {
      env.QGS_E2E_MYSQL_PORT = '45003';
    },
  ],
  [
    'foreign container',
    (env) => {
      env.QGS_E2E_MYSQL_CONTAINER = 'shared-mysql';
    },
  ],
]) {
  it(`rejects ${description}`, () => {
    const env = target();
    change(env);
    expect(() => assertTarget(env)).toThrow();
  });
}

function resource(env) {
  return {
    configuration: {
      id: env.QGS_E2E_MYSQL_CONTAINER,
      labels: { [ownerLabel]: env.QGS_E2E_OWNER },
      image: { reference: 'docker.io/library/mysql:8.0' },
      publishedPorts: [
        { hostAddress: '127.0.0.1', hostPort: 45_001, containerPort: 3306 },
      ],
    },
  };
}

it('accepts a live owned MySQL resource with a matching dedicated port', () => {
  const env = target();
  expect(() => assertOwnedResource(env, 'mysql', resource(env))).not.toThrow();
});

for (const [description, change] of [
  [
    'label mismatch',
    (row) => {
      row.configuration.labels[ownerLabel] = 'foreign';
    },
  ],
  [
    'image mismatch',
    (row) => {
      row.configuration.image.reference = 'foreign-mysql:8.0';
    },
  ],
  [
    'public bind',
    (row) => {
      row.configuration.publishedPorts[0].hostAddress = '0.0.0.0';
    },
  ],
  [
    'missing port',
    (row) => {
      row.configuration.publishedPorts = [];
    },
  ],
]) {
  it(`rejects a live resource with ${description}`, () => {
    const env = target();
    const row = resource(env);
    change(row);
    expect(() => assertOwnedResource(env, 'mysql', row)).toThrow();
  });
}

it('keeps a single owner label shared by both engines', () => {
  expect(backendOwnerLabel).toBe(ownerLabel);
});

it('pins the loopback publish, owner label and memory limit for both engines', () => {
  const config = {
    name: 'qgs-e2e-owner-mysql',
    owner: 'owner',
    publish: '127.0.0.1:45001:3306',
    memory: '1G',
    envNames: ['MYSQL_DATABASE'],
    image: 'mysql:8.0',
    commandArgs: [],
  };
  const args = createArgs(config);
  expect(args).toEqual([
    'create',
    '--name',
    config.name,
    '--label',
    `${ownerLabel}=owner`,
    '--publish',
    config.publish,
    '--memory',
    '1G',
    '-e',
    'MYSQL_DATABASE',
    'mysql:8.0',
  ]);
  // A public bind would break the loopback-only isolation invariant.
  expect(args.join(' ')).not.toContain('0.0.0.0');
});

it('adds an explicit entrypoint only when one is requested', () => {
  expect(
    createArgs({
      name: 'n',
      owner: 'o',
      publish: '127.0.0.1:45002:6379',
      memory: '256M',
      envNames: ['REDIS_PASSWORD'],
      image: 'redis:alpine',
      entrypoint: '/bin/sh',
      commandArgs: ['-c', 'exec redis-server'],
    }),
  ).toEqual([
    'create',
    '--name',
    'n',
    '--label',
    `${ownerLabel}=o`,
    '--publish',
    '127.0.0.1:45002:6379',
    '--memory',
    '256M',
    '-e',
    'REDIS_PASSWORD',
    '--entrypoint',
    '/bin/sh',
    'redis:alpine',
    '-c',
    'exec redis-server',
  ]);
});

it('shapes Docker inspect output like Apple configuration output', () => {
  const env = target();
  const normalized = backends.docker.normalizeInspect({
    Name: `/${env.QGS_E2E_MYSQL_CONTAINER}`,
    Config: {
      Labels: { [ownerLabel]: env.QGS_E2E_OWNER },
      Image: 'mysql:8.0',
    },
    NetworkSettings: {
      Ports: {
        '3306/tcp': [{ HostIp: '127.0.0.1', HostPort: '45001' }],
      },
    },
  });
  expect(() => assertOwnedResource(env, 'mysql', normalized)).not.toThrow();
});

it('rejects a Docker container published on a public interface', () => {
  const env = target();
  const normalized = backends.docker.normalizeInspect({
    Name: `/${env.QGS_E2E_MYSQL_CONTAINER}`,
    Config: {
      Labels: { [ownerLabel]: env.QGS_E2E_OWNER },
      Image: 'mysql:8.0',
    },
    NetworkSettings: {
      Ports: {
        '3306/tcp': [{ HostIp: '0.0.0.0', HostPort: '45001' }],
      },
    },
  });
  expect(() => assertOwnedResource(env, 'mysql', normalized)).toThrow(
    /ownership check failed/,
  );
});

it('requires an explicit container backend', () => {
  expect(() => resolveContainerBackend({ PATH: '/usr/bin' })).toThrow(
    /QGS_E2E_CONTAINER_BACKEND/,
  );
  expect(() =>
    resolveContainerBackend({
      PATH: '/usr/bin',
      QGS_E2E_CONTAINER_BACKEND: 'podman',
    }),
  ).toThrow(/QGS_E2E_CONTAINER_BACKEND/);
});

it('resolves only a backend whose binary is on PATH', () => {
  // Use a stub instead of the real binary: this assertion is about resolution
  // rules, and must behave the same on a macOS box without Docker installed.
  const stubDirectory = mkdtempSync(join(tmpdir(), 'qgs-e2e-stub-'));
  try {
    writeFileSync(join(stubDirectory, 'docker'), '', { mode: 0o755 });
    expect(
      resolveContainerBackend({
        PATH: stubDirectory,
        QGS_E2E_CONTAINER_BACKEND: 'docker',
      }).kind,
    ).toBe('docker');
    expect(() =>
      resolveContainerBackend({
        PATH: stubDirectory,
        QGS_E2E_CONTAINER_BACKEND: 'apple',
      }),
    ).toThrow(/container binary on PATH/);
  } finally {
    rmSync(stubDirectory, { force: true, recursive: true });
  }
  expect(() =>
    resolveContainerBackend({
      PATH: '/nonexistent',
      QGS_E2E_CONTAINER_BACKEND: 'docker',
    }),
  ).toThrow(/docker binary on PATH/);
});
