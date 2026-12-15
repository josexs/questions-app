export const appConfig = {
  apiUrl: (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3002',
  wsUrl: (import.meta.env.VITE_WS_URL as string | undefined) ?? 'ws://localhost:3002/ws',
};
