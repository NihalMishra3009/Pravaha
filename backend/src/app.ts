import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { pool } from './db/pool';
import { errorHandler } from './middleware/errorHandler';
import { apiRateLimiter, authRateLimiter } from './middleware/rateLimit';
import { authRouter } from './modules/identity-access';
import {
  ensurePushNotificationsRegistered,
  notificationsRouter,
} from './modules/communication';
import { ensureJourneyLifecycleConsumersRegistered } from './modules/journey-lifecycle';
import docsRoutes from './routes/docs';
import realtimeRoutes from './realtime/realtime.routes';
import operationsRoutes from './modules/railway-operations/operations.routes';
import { simulatorRouter } from './modules/virtual-railway-engine';
import { stationsRouter, trainsRouter } from './modules/corridor-catalog';
import { bookingsRouter, ticketsRouter } from './modules/reservation-ticketing';
import {
  ensureJourneyOrchestrationConsumersRegistered,
  journeyOrchestrationRouter,
} from './modules/journey-orchestration';
import {
  ensureJourneyRecoveryConsumersRegistered,
  journeyRecoveryRouter,
} from './modules/journey-recovery';
import { journeySharingRouter } from './modules/journey-sharing';
import {
  stationNavigationOpsRouter,
  stationNavigationPublicRouter,
} from './modules/station-navigation';

export function createApp() {
  ensurePushNotificationsRegistered();
  ensureJourneyLifecycleConsumersRegistered();
  ensureJourneyOrchestrationConsumersRegistered();
  ensureJourneyRecoveryConsumersRegistered();
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(compression({ threshold: 1024 }));
  app.use(
    cors({
      origin: env.corsOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', apiRateLimiter);

  app.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({
        status: 'ok',
        service: 'mahsr-connect-backend',
        database: 'connected',
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'degraded',
        service: 'mahsr-connect-backend',
        database: 'disconnected',
      });
    }
  });

  app.use('/api/docs', docsRoutes);
  app.use('/api/auth', authRateLimiter, authRouter);
  app.use('/api/stations', stationsRouter);
  app.use('/api/stations', stationNavigationPublicRouter);
  app.use('/api/trains', trainsRouter);
  app.use('/api/bookings', bookingsRouter);
  app.use('/api', journeyOrchestrationRouter);
  app.use('/api', journeyRecoveryRouter);
  app.use('/api', journeySharingRouter);
  app.use('/api/tickets', ticketsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/realtime', realtimeRoutes);
  app.use('/api/operations', operationsRoutes);
  app.use('/api/operations', stationNavigationOpsRouter);
  app.use('/api/simulator', simulatorRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint not found' });
  });

  app.use(errorHandler);

  return app;
}
