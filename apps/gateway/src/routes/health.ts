import type {FastifyInstance} from 'fastify';
import type {
  DependencyHealth,
  HealthProbe,
  HealthReport,
  LivenessReport,
  OverallHealthStatus,
} from '@fallbackx/shared';

export interface HealthRoutesOptions {
  serviceName: string;
  serviceVersion: string;
  healthcheckTimeoutMs: number;
  probes: HealthProbe[];
}

function computeOverallStatus(dependencies: Record<string, DependencyHealth>): OverallHealthStatus {
  const results = Object.values(dependencies);
  if (results.length === 0) {
    return 'ok';
  }

  const upCount = results.filter((result) => result.status === 'up').length;
  if (upCount === results.length) {
    return 'ok';
  }
  if (upCount === 0) {
    return 'unavailable';
  }
  return 'degraded';
}

async function runHealthProbes(
  probes: HealthProbe[],
  timeoutMs: number,
): Promise<{status: OverallHealthStatus; dependencies: Record<string, DependencyHealth>}> {
  const entries = await Promise.all(
    probes.map(async (probe): Promise<[string, DependencyHealth]> => {
      try {
        const result = await probe.check(timeoutMs);
        return [probe.name, result];
      } catch {
        return [
          probe.name,
          {
            status: 'down',
            latencyMs: 0,
            checkedAt: new Date().toISOString(),
            error: 'Health probe execution failed',
          },
        ];
      }
    }),
  );

  const dependencies = Object.fromEntries(entries);
  return {
    status: computeOverallStatus(dependencies),
    dependencies,
  };
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  options: HealthRoutesOptions,
): Promise<void> {
  const handleReadiness = async (requestId: string) => {
    const {status, dependencies} = await runHealthProbes(
      options.probes,
      options.healthcheckTimeoutMs,
    );

    const payload: HealthReport = {
      service: options.serviceName,
      version: options.serviceVersion,
      status,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      requestId,
      dependencies,
    };

    const httpStatus = status === 'ok' ? 200 : 503;
    return {httpStatus, payload};
  };

  app.get('/v1/health/live', async (request, reply) => {
    const payload: LivenessReport = {
      service: options.serviceName,
      version: options.serviceVersion,
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      requestId: request.id,
    };

    return reply.code(200).send(payload);
  });

  app.get('/v1/health/ready', async (request, reply) => {
    const {httpStatus, payload} = await handleReadiness(request.id);
    return reply.code(httpStatus).send(payload);
  });

  app.get('/v1/health', async (request, reply) => {
    const {httpStatus, payload} = await handleReadiness(request.id);
    return reply.code(httpStatus).send(payload);
  });
}
