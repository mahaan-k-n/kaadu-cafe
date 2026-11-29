import { loadConfig } from './config.ts';
import { createPool } from './db.ts';
import { migrate } from './migrate.ts';
import { buildApp } from './app.ts';

const config = loadConfig();
const db = createPool(config.databaseUrl);
const { applied, current } = await migrate(db);   // schema is brought up to date before any request is served
const app = await buildApp(db, config);
app.log.info({ applied, current }, 'database ready');

const stop = async (sig: string) => {
  app.log.info({ sig }, 'shutting down');
  await app.close();          // finish in-flight requests
  await db.end();
  process.exit(0);
};
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));

await app.listen({ port: config.port, host: '0.0.0.0' });
