import { appConfig } from './config';

export interface HealthResponse {
  status: string;
  service: string;
  timestamp: string;
  checks?: {
    db?: string;
    sqlite?: { journalMode?: string };
  };
}

export async function fetchHealth(apiUrl = appConfig.apiUrl): Promise<HealthResponse> {
  const res = await fetch(`${apiUrl}/health`);
  if (!res.ok) {
    throw new Error(`Health check failed: ${res.status}`);
  }
  return (await res.json()) as HealthResponse;
}
