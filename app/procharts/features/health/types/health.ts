export type HealthStatus = 'healthy' | 'degraded' | 'unavailable' | 'unconfigured';
export type HealthLogLevel = 'debug' | 'info' | 'warn' | 'error' | 'unknown';

export interface HealthService {
  id: string;
  name: string;
  description: string;
  status: HealthStatus;
  detail: string;
  latencyMs?: number;
  uptimeSeconds?: number;
}

export interface HealthLogEntry {
  id: string;
  timestamp: string;
  service: string;
  instance?: string;
  level: HealthLogLevel;
  message: string;
  context?: Record<string, unknown>;
}

export interface HealthLogSource {
  service: string;
  status: 'available' | 'unavailable' | 'unconfigured';
  detail?: string;
}

export interface HealthSnapshot {
  checkedAt: string;
  services: HealthService[];
  logs: {
    entries: HealthLogEntry[];
    sources: HealthLogSource[];
    limit: number;
    truncated: boolean;
    retention: string;
  };
}
