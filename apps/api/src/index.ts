import { config } from './config.js';
import { createApp, dbOk } from './http/app.js';
import { prisma } from './db/prisma.js';
import { logger } from './lib/logger.js';
import { startWorker, stopWorker } from './ingestion/worker.js';

async function main() {
  if (!(await dbOk())) {
    logger.error('Database is not reachable. Did migrations run (npm run migrate && npm run db:setup)?');
    process.exit(1);
  }

  const app = createApp();
  // Hosts like Render/Heroku inject the port to bind on via $PORT; fall back to
  // the configured API_PORT (local/Docker).
  const port = process.env.PORT ? Number(process.env.PORT) : config.API_PORT;
  const server = app.listen(port, () => {
    logger.info({ port, provider: config.LLM_PROVIDER, env: config.NODE_ENV }, 'API listening');
  });

  // In-process ingestion worker (job queue lives in Postgres).
  startWorker();

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    stopWorker();
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
    // Force-exit if connections hang.
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ err }, 'fatal boot error');
  process.exit(1);
});
