import { normalizeRoutePath, sanitizeLogString } from "./logger.ts";

export type DependencyName =
  | "database"
  | "auth_database"
  | "redis"
  | "email_provider";

export interface AlertEvent {
  readonly timestampUtc: string;
  readonly severity: "warn" | "critical";
  readonly category:
    | "dependency_failure"
    | "high_error_rate"
    | "rate_limit_spike"
    | "financial_gateway_error";
  readonly dependency?: DependencyName;
  readonly message: string;
}

export type AlertHandler = (event: AlertEvent) => void;

interface RouteLatencyBucket {
  count: number;
  error4xx: number;
  error5xx: number;
  samplesMs: number[];
}

const MAX_TRACKED_ROUTES = 64;
const MAX_SAMPLES_PER_ROUTE = 200;

interface MetricsState {
  startedAtMs: number;
  http429Count: number;
  http503Count: number;
  dependencyFailures: Record<DependencyName, number>;
  financialGatewayErrors: Record<string, number>;
  routes: Map<string, RouteLatencyBucket>;
  alertHandlers: Set<AlertHandler>;
}

const globalForMetrics = globalThis as unknown as {
  __clearcodMetricsState?: MetricsState;
};

function getState(): MetricsState {
  if (!globalForMetrics.__clearcodMetricsState) {
    globalForMetrics.__clearcodMetricsState = {
      startedAtMs: Date.now(),
      http429Count: 0,
      http503Count: 0,
      dependencyFailures: {
        database: 0,
        auth_database: 0,
        redis: 0,
        email_provider: 0,
      },
      financialGatewayErrors: {},
      routes: new Map(),
      alertHandlers: new Set(),
    };
  }
  return globalForMetrics.__clearcodMetricsState;
}

export function registerAlertHandler(handler: AlertHandler): () => void {
  const state = getState();
  state.alertHandlers.add(handler);
  return () => {
    state.alertHandlers.delete(handler);
  };
}

function emitAlert(event: AlertEvent): void {
  const state = getState();
  for (const handler of state.alertHandlers) {
    try {
      handler(event);
    } catch {
      // Alert handler failures must never disrupt request processing
    }
  }
}

export function recordApiResponseMetric(params: {
  readonly route: string;
  readonly status: number;
  readonly durationMs?: number;
}): void {
  const state = getState();
  const normalized = normalizeRoutePath(params.route);

  if (params.status === 429) state.http429Count++;
  if (params.status === 503) state.http503Count++;

  let bucket = state.routes.get(normalized);
  if (!bucket) {
    if (state.routes.size >= MAX_TRACKED_ROUTES) {
      bucket = state.routes.get("/other");
      if (!bucket) {
        bucket = { count: 0, error4xx: 0, error5xx: 0, samplesMs: [] };
        state.routes.set("/other", bucket);
      }
    } else {
      bucket = { count: 0, error4xx: 0, error5xx: 0, samplesMs: [] };
      state.routes.set(normalized, bucket);
    }
  }

  bucket.count++;
  if (params.status >= 400 && params.status < 500) bucket.error4xx++;
  if (params.status >= 500) bucket.error5xx++;

  if (typeof params.durationMs === "number" && Number.isFinite(params.durationMs)) {
    bucket.samplesMs.push(Math.max(0, params.durationMs));
    if (bucket.samplesMs.length > MAX_SAMPLES_PER_ROUTE) {
      bucket.samplesMs.shift();
    }
  }
}

export function recordDependencyFailure(
  dependency: DependencyName,
  errorCategory: string,
): void {
  const state = getState();
  state.dependencyFailures[dependency] =
    (state.dependencyFailures[dependency] ?? 0) + 1;

  emitAlert({
    timestampUtc: new Date().toISOString(),
    severity: dependency === "database" || dependency === "redis" ? "critical" : "warn",
    category: "dependency_failure",
    dependency,
    message: `Dependency failure recorded for ${dependency} (${sanitizeLogString(errorCategory).slice(0, 48)}).`,
  });
}

export function recordFinancialGatewayError(errorCode: string): void {
  const state = getState();
  const safeCode = sanitizeLogString(errorCode).slice(0, 48) || "UNKNOWN";
  const keys = Object.keys(state.financialGatewayErrors);
  const bucketKey =
    safeCode in state.financialGatewayErrors || keys.length < 32
      ? safeCode
      : "OTHER";
  state.financialGatewayErrors[bucketKey] =
    (state.financialGatewayErrors[bucketKey] ?? 0) + 1;

  emitAlert({
    timestampUtc: new Date().toISOString(),
    severity: "warn",
    category: "financial_gateway_error",
    message: `Financial gateway error recorded (${bucketKey}).`,
  });
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

export function getMonitoringSnapshot(): {
  readonly uptimeSeconds: number;
  readonly http429Count: number;
  readonly http503Count: number;
  readonly dependencyFailures: Readonly<Record<DependencyName, number>>;
  readonly financialGatewayErrors: Readonly<Record<string, number>>;
  readonly routes: Readonly<
    Record<
      string,
      {
        readonly count: number;
        readonly error4xx: number;
        readonly error5xx: number;
        readonly p50Ms: number;
        readonly p95Ms: number;
      }
    >
  >;
} {
  const state = getState();
  const routesOut: Record<
    string,
    {
      readonly count: number;
      readonly error4xx: number;
      readonly error5xx: number;
      readonly p50Ms: number;
      readonly p95Ms: number;
    }
  > = {};

  for (const [route, bucket] of state.routes.entries()) {
    const sorted = [...bucket.samplesMs].sort((a, b) => a - b);
    routesOut[route] = {
      count: bucket.count,
      error4xx: bucket.error4xx,
      error5xx: bucket.error5xx,
      p50Ms: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
    };
  }

  return {
    uptimeSeconds: Math.floor((Date.now() - state.startedAtMs) / 1000),
    http429Count: state.http429Count,
    http503Count: state.http503Count,
    dependencyFailures: { ...state.dependencyFailures },
    financialGatewayErrors: { ...state.financialGatewayErrors },
    routes: routesOut,
  };
}

export function resetMonitoringMetrics(): void {
  const state = getState();
  state.startedAtMs = Date.now();
  state.http429Count = 0;
  state.http503Count = 0;
  state.dependencyFailures = {
    database: 0,
    auth_database: 0,
    redis: 0,
    email_provider: 0,
  };
  state.financialGatewayErrors = {};
  state.routes.clear();
}
