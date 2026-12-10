import { SmartNotificationDto } from '@pravaha/contracts';
import { registerPostCommitBroadcastObserver } from '../../realtime/outbox';
import { fcmPushService } from './fcmPush.service';

let pushObserverRegistered = false;

/** Registers post-commit FCM push dispatch on committed `NOTIFICATION_CREATED` outbox events. */
export function ensurePushNotificationsRegistered(): void {
  if (pushObserverRegistered) return;
  pushObserverRegistered = true;

  registerPostCommitBroadcastObserver(async (item) => {
    if (
      item.envelope.eventType === 'NOTIFICATION_CREATED' &&
      item.envelope.payload &&
      typeof item.envelope.payload === 'object'
    ) {
      const payload = item.envelope.payload as {
        userId?: string;
        notification?: SmartNotificationDto;
      };
      if (payload.userId && payload.notification) {
        await fcmPushService.dispatchPushForNotification(payload.notification, payload.userId);
      }
    }
  });
}

export { default as notificationsRouter } from './notifications.routes';
export {
  createNotification,
  NotificationService,
  notificationService,
  type CreateNotificationInput,
  type NotificationEventType,
} from './notification.service';
export {
  buildSanitizedPushData,
  FcmPushService,
  fcmPushService,
  resolveAndroidChannelForEvent,
  setFcmAdapterForTests,
  type AndroidNotificationChannelId,
  type FcmSenderAdapter,
  type PushSendPayload,
} from './fcmPush.service';
export {
  cancelBookingRemindersInTx,
  parseIstDepartureDate,
  scheduleBookingRemindersInTx,
  ScheduledNotificationsService,
  scheduledNotificationsService,
} from './scheduledNotifications.service';
