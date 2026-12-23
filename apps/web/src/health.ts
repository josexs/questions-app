import { appConfig } from './config';

export interface HealthResponse {
  status: string;
  service: string;
  timestamp: string;
  checks?: {
    db?: string;
    mongo?: { version?: string };
  };
}

export async function fetchHealth(apiUrl = appConfig.apiUrl, timeoutMs = 10_000): Promise<HealthResponse> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // A cached response would neither reach Render nor wake a suspended
    // instance: this request must always hit the network.
    const res = await fetch(`${apiUrl}/health`, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Health check failed: ${res.status}`);
    }
    return (await res.json()) as HealthResponse;
  } finally {
    clearTimeout(timer);
  }
}
