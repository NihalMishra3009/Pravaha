import http from 'http';
import { createApp } from './app';
import { assertSecureProductionConfig, env } from './config/env';
import { pool, verifyDatabaseConnection } from './db/pool';
import { runMigrations } from './db/migrate';
import { seedDatabase } from './db/seed';
import { initSocketServer } from './realtime/socketServer';
import { outboxDispatcher } from './realtime/outbox';
import { scheduledNotificationsService } from './modules/communication';
import { getRailwayDataProvider } from './providers/railway';

async function bootstrap() {
  assertSecureProductionConfig();
  await verifyDatabaseConnection();
  await runMigrations();
  await seedDatabase();

  const app = createApp();
  const server = http.createServer(app);
  server.requestTimeout = 30000;
  server.headersTimeout = 35000;
  server.keepAliveTimeout = 65000;
  const railwayProvider = getRailwayDataProvider();
  initSocketServer(server);
  await outboxDispatcher.start();
  scheduledNotificationsService.start();
  await railwayProvider.startIngestion();

  server.listen(env.port, '0.0.0.0', () => {
    console.log(`[MAHSR Backend] Listening on http://0.0.0.0:${env.port}`);
    console.log(`[MAHSR Backend] API docs available at http://localhost:${env.port}/api/docs`);
  });

  const shutdown = async () => {
    console.log('[MAHSR Backend] Shutting down gracefully...');
    scheduledNotificationsService.stop();
    await railwayProvider.stopIngestion();
    await outboxDispatcher.stop();
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error('[MAHSR Backend] Fatal startup error:', err);
  process.exit(1);
});
