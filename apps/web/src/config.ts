const env = ((import.meta as unknown as { env?: Record<string, unknown> }).env) ?? {};

export const appConfig = {
  apiUrl: (env.VITE_API_URL as string | undefined) ?? 'http://localhost:3002',
  wsUrl: (env.VITE_WS_URL as string | undefined) ?? 'ws://localhost:3002/ws',
};
