export type DependencyStatus = 'up' | 'down';

export type OverallHealthStatus = 'ok' | 'degraded' | 'unavailable';

export interface DependencyHealth {
  status: DependencyStatus;
  latencyMs: number;
  checkedAt: string;
  error?: string;
}

export interface HealthProbe {
  readonly name: string;
  check(timeoutMs: number): Promise<DependencyHealth>;
}

export interface HealthReport {
  service: string;
  version: string;
  status: OverallHealthStatus;
  uptimeSeconds: number;
  timestamp: string;
  requestId: string;
  dependencies: Record<string, DependencyHealth>;
}

export interface LivenessReport {
  service: string;
  version: string;
  status: 'ok';
  uptimeSeconds: number;
  timestamp: string;
  requestId: string;
}
