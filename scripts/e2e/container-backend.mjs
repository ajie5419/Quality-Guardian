import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export const ownerLabel = 'qgs.e2e.owner';
export const containerKinds = ['apple', 'docker'];

function onPath(binary, env) {
  for (const directory of (env.PATH || '').split(delimiter)) {
    if (!directory) continue;
    try {
      accessSync(join(directory, binary), constants.X_OK);
      return true;
    } catch {
      // A later PATH entry may still provide the binary; keep scanning.
    }
  }
  return false;
}

/**
 * Apple `container` and Docker are separate CLIs with overlapping but distinct
 * dialects. Normalizing both into one surface keeps ownership checks, cleanup
 * and evidence single-sourced, so a Linux CI run and a macOS run execute the
 * same lifecycle against the same assertions rather than two drifting copies.
 *
 * Only genuinely divergent flags differ per backend; everything the safety
 * invariants depend on (name, owner label, loopback publish, memory limit)
 * is expressed identically for both engines.
 */
export const backends = {
  apple: {
    kind: 'apple',
    binary: 'container',
    startArgs: (name) => ['start', name],
    inspectArgs: (name) => ['inspect', name],
    stopArgs: (name) => ['stop', name],
    removeArgs: (name) => ['delete', name],
    listAllNamesArgs: () => ['list', '--all', '--quiet'],
    listRunningArgs: () => ['list'],
    volumeNamesArgs: () => ['volume', 'list', '--quiet'],
    versionArgs: () => ['--version'],
    /** Apple inspect already returns the `configuration` shape. */
    normalizeInspect: (row) => row,
    /**
     * macOS runs never pulled: the images are expected to be present locally and
     * a pull would silently change local evidence. `null` means "no preparation
     * step"; a create attempt on a missing image then fails loudly.
     */
    pullImage: null,
  },
  docker: {
    kind: 'docker',
    binary: 'docker',
    startArgs: (name) => ['start', name],
    inspectArgs: (name) => ['inspect', name],
    stopArgs: (name) => ['stop', name],
    removeArgs: (name) => ['rm', '--volumes', name],
    // `docker ps --quiet` prints ids; ownership checks compare names.
    listAllNamesArgs: () => ['ps', '--all', '--format', '{{.Names}}'],
    listRunningArgs: () => ['ps'],
    volumeNamesArgs: () => ['volume', 'ls', '--quiet'],
    versionArgs: () => ['version', '--format', '{{.Client.Version}}'],
    /** A hosted runner has no images preloaded, so pulling is not an optimization
     here but the only way a fresh container can be created at all. */
    pullImage: ['pull'],
    /**
     * Reshape Docker inspect output into the Apple `configuration` shape that the
     * ownership assertions already validate, so one check covers both engines.
     */
    normalizeInspect: (row) => {
      const publishedPorts = Object.entries(
        row?.NetworkSettings?.Ports || {},
      ).flatMap(([spec, bindings]) =>
        (bindings || []).map((binding) => ({
          containerPort: Number.parseInt(spec, 10),
          hostAddress: binding.HostIp,
          hostPort: Number(binding.HostPort),
        })),
      );
      return {
        configuration: {
          id: String(row?.Name || '').replace(/^\//, ''),
          labels: row?.Config?.Labels || {},
          image: { reference: row?.Config?.Image },
          publishedPorts,
        },
      };
    },
  },
};

/**
 * The backend must be explicit rather than PATH-derived: the seed process runs
 * detached from the orchestrator, so an implicit guess there could target a
 * different engine than the one that actually created the containers.
 */
export function resolveContainerBackend(env) {
  const requested = env.QGS_E2E_CONTAINER_BACKEND;
  if (!containerKinds.includes(requested)) {
    throw new Error(
      `QGS_E2E_CONTAINER_BACKEND must be one of ${containerKinds.join(', ')}`,
    );
  }
  if (!onPath(backends[requested].binary, env)) {
    throw new Error(
      `Container backend "${requested}" requires the ${backends[requested].binary} binary on PATH`,
    );
  }
  return backends[requested];
}

/**
 * Create arguments are shared because Docker accepts Apple's create flags
 * (`--name`, `--label`, `--publish`, `--memory`, `-e`, `--entrypoint`); only the
 * trailing command differs, and that difference lives in the call site.
 */
export function createArgs({
  name,
  owner,
  publish,
  memory,
  envNames,
  image,
  entrypoint,
  commandArgs,
}) {
  return [
    'create',
    '--name',
    name,
    '--label',
    `${ownerLabel}=${owner}`,
    '--publish',
    publish,
    '--memory',
    memory,
    ...envNames.flatMap((key) => ['-e', key]),
    ...(entrypoint ? ['--entrypoint', entrypoint] : []),
    image,
    ...commandArgs,
  ];
}
