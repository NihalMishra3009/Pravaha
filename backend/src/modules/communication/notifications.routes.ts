import {
  pushDeviceRegisterSchema,
  pushDeviceUnregisterSchema,
} from '@pravaha/contracts/schemas';
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth';
import { requireUuidParam } from '../../middleware/validateParams';
import { outboxDispatcher } from '../../realtime/outbox';
import { fcmPushService } from './fcmPush.service';
import { createNotification, notificationService } from './notification.service';

const router = Router();

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const result = await notificationService.listUserNotifications(req.user!.userId);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/push-status', requireAuth, async (req, res, next) => {
  try {
    const status = await fcmPushService.getUserPushStatus(req.user!.userId);
    res.json(status);
  } catch (err) {
    next(err);
  }
});

router.post('/devices/register', requireAuth, async (req, res, next) => {
  try {
    const body = pushDeviceRegisterSchema.parse(req.body);
    const result = await fcmPushService.registerDeviceToken(req.user!.userId, body);
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/devices/unregister', requireAuth, async (req, res, next) => {
  try {
    const body = pushDeviceUnregisterSchema.parse(req.body ?? {});
    const result = await fcmPushService.unregisterDeviceToken(req.user!.userId, body.fcmToken);
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

router.delete('/devices', requireAuth, async (req, res, next) => {
  try {
    const body = pushDeviceUnregisterSchema.parse(req.body ?? {});
    const result = await fcmPushService.unregisterDeviceToken(req.user!.userId, body.fcmToken);
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/test-push', requireAuth, async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const dedupeKey = `SELF_TEST_PUSH:${userId}:${Date.now()}`;
    const created = await createNotification({
      userId,
      eventType: 'BOOKING_CONFIRMED',
      priority: 'HIGH',
      title: 'PRAVAHA — Test Notification',
      body: 'Native Android notification delivery check for your PRAVAHA account.',
      metadata: {
        testNotification: true,
      },
      dedupeKey,
    });
    await outboxDispatcher.drainPending();
    const status = await fcmPushService.getUserPushStatus(userId);
    res.status(200).json({
      notificationId: created.notification?.id ?? null,
      pushStatus: status,
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/read', requireAuth, requireUuidParam('id'), async (req, res, next) => {
  try {
    const found = await notificationService.markRead(String(req.params.id), req.user!.userId);
    if (!found) {
      res.status(404).json({ error: 'Notification not found' });
      return;
    }
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post('/read-all', requireAuth, async (req, res, next) => {
  try {
    await notificationService.markAllRead(req.user!.userId);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

export default router;
