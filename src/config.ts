export type Config = {
  env: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  cookieSecure: boolean;
  sessionIdleHours: number;
  sessionAbsoluteHours: number;
  logLevel: string;
  loginPerMinute: number;
  qrSecret: string;
  guestOrdersPerMinute: number;
  publicPerMinute: number;
  streamCheckMs: number;
  webDir: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development';
  const databaseUrl = env.DATABASE_URL ?? '';
  if (mode === 'production' && !databaseUrl) throw new Error('DATABASE_URL is required in production');
  const qrSecret = env.QR_SECRET ?? '';
  if (mode === 'production' && qrSecret.length < 32) throw new Error('QR_SECRET (at least 32 characters) is required in production');
  const num = (v: string | undefined, d: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  return {
    env: mode,
    port: num(env.PORT, 3000),
    databaseUrl: databaseUrl || 'postgres://kaadu:kaadu@localhost:5432/kaadu',
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : mode === 'production',
    sessionIdleHours: num(env.SESSION_IDLE_HOURS, 8),
    sessionAbsoluteHours: num(env.SESSION_ABSOLUTE_HOURS, 16),
    loginPerMinute: num(env.LOGIN_PER_MINUTE, mode === 'test' ? 1000 : 10),
    qrSecret: qrSecret || 'dev-only-qr-secret-do-not-use-in-production',
    guestOrdersPerMinute: num(env.GUEST_ORDERS_PER_MINUTE, mode === 'test' ? 1000 : 10),
    publicPerMinute: num(env.PUBLIC_PER_MINUTE, mode === 'test' ? 100000 : 240),
    streamCheckMs: num(env.STREAM_CHECK_MS, 20_000),
    webDir: env.WEB_DIR ?? new URL('../web', import.meta.url).pathname,
    logLevel: env.LOG_LEVEL ?? (mode === 'test' ? 'silent' : 'info'),
  };
}
