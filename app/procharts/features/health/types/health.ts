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
  status: 'available' | 'partial' | 'stale' | 'unavailable' | 'unconfigured';
  detail?: string;
  failures?: string[];
}

export interface HealthCheck {
  id: string;
  name: string;
  service: string;
  status: HealthStatus;
  detail: string;
  checkedAt: string;
  latencyMs?: number;
}

export interface HealthArchive {
  enabled: boolean;
  entryCount: number;
  byteLimit: number;
  entryLimit: number;
  limitsPerService?: boolean;
  retentionHours: number;
  oldestAt?: string | null;
  newestAt?: string | null;
  trimmed: boolean;
  lastCollectedAt?: string | null;
}

export interface HealthIncident {
  id: string;
  checkId: string;
  service: string;
  name: string;
  status: 'pending' | 'open' | 'resolved';
  detail: string;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  firstFailedAt: string;
  openedAt: string | null;
  resolvedAt: string | null;
  updatedAt: string;
}

export interface HealthSnapshot {
  checkedAt: string;
  services: HealthService[];
  checks?: HealthCheck[];
  incidents?: HealthIncident[];
  alerts?: { status: 'healthy' | 'degraded' | 'unconfigured'; detail: string };
  collection?: {
    status: 'fresh' | 'stale';
    lastSuccessAt?: string;
    detail?: string;
  };
  logs: {
    entries: HealthLogEntry[];
    sources: HealthLogSource[];
    limit: number;
    truncated: boolean;
    retention: string;
    archive?: HealthArchive;
  };
}
