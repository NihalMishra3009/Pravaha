import { NotificationPriority, SmartNotificationDto } from '@pravaha/contracts';
import {
  getFirebaseAdminRuntime,
  getFirebaseMessagingDiagnostics,
} from '../../config/firebaseAdmin';
import { query } from '../../db/pool';

export type AndroidNotificationChannelId =
  | 'booking_updates'
  | 'journey_alerts'
  | 'boarding_reminders'
  | 'service_disruptions';

export interface PushSendPayload {
  token: string;
  title: string;
  body: string;
  channelId: AndroidNotificationChannelId;
  priority: 'high' | 'normal';
  tag: string;
  data: Record<string, string>;
}

export interface FcmSenderAdapter {
  isConfigured: () => boolean;
  send: (payload: PushSendPayload) => Promise<{ messageId: string }>;
}

const INVALID_FCM_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/mismatched-credential',
]);

const defaultFcmAdapter: FcmSenderAdapter = {
  isConfigured: () => getFirebaseMessagingDiagnostics().fcmConfigured,
  send: async (payload: PushSendPayload) => {
    const runtime = getFirebaseAdminRuntime();
    if (!runtime.messaging) {
      throw new Error('Firebase Admin service account credentials are not configured for FCM.');
    }
    const messageId = await runtime.messaging.send({
      token: payload.token,
      notification: {
        title: payload.title,
        body: payload.body,
      },
      data: payload.data,
      android: {
        priority: payload.priority,
        ttl: 3600 * 1000,
        notification: {
          channelId: payload.channelId,
          tag: payload.tag,
          icon: 'ic_stat_pravaha',
          sound: 'default',
          defaultVibrateTimings: true,
        },
      },
    });
    return { messageId };
  },
};

let activeFcmAdapter: FcmSenderAdapter = defaultFcmAdapter;

/** Test-only override hook for deterministic unit & integration verification. */
export function setFcmAdapterForTests(adapter: FcmSenderAdapter | null): void {
  activeFcmAdapter = adapter ?? defaultFcmAdapter;
}

export function resolveAndroidChannelForEvent(
  eventType: string,
  priority: NotificationPriority = 'NORMAL'
): AndroidNotificationChannelId {
  if (
    priority === 'CRITICAL' ||
    eventType === 'TRAIN_CANCELLED' ||
    eventType === 'JOURNEY_DISRUPTION' ||
    eventType === 'RECOVERY_OFFERED' ||
    eventType === 'PAYMENT_FAILED'
  ) {
    return 'service_disruptions';
  }
  if (
    eventType === 'BOOKING_CONFIRMED' ||
    eventType === 'BOOKING_CANCELLED' ||
    eventType === 'PAYMENT_CONFIRMED' ||
    eventType === 'COACH_UPDATED'
  ) {
    return 'booking_updates';
  }
  if (
    eventType === 'DEPARTURE_REMINDER' ||
    eventType === 'BOARDING_STARTED' ||
    eventType === 'BOARDING_CLOSING_SOON' ||
    eventType === 'PASSENGER_BOARDED'
  ) {
    return 'boarding_reminders';
  }
  return 'journey_alerts';
}

function maskTokenSuffix(token: string): string {
  const cleaned = token.trim();
  return cleaned.length <= 8 ? cleaned : `...${cleaned.slice(-8)}`;
}

/**
 * Builds strict string-only, sanitized FCM data payload. Never exposes sensitive
 * passenger ID numbers, payment instruments, tokens, or unrelated user fields.
 */
export function buildSanitizedPushData(
  notification: SmartNotificationDto
): Record<string, string> {
  const meta = (notification.metadata || {}) as Record<string, unknown>;
  const data: Record<string, string> = {
    notificationId: String(notification.id),
    eventType: String(notification.eventType),
    priority: String(notification.priority || 'NORMAL'),
    channelId: resolveAndroidChannelForEvent(notification.eventType, notification.priority),
    title: String(notification.title),
    body: String(notification.body),
  };

  if (notification.bookingId) {
    data.bookingId = String(notification.bookingId);
    data.deepLink = `pravaha://booking/${notification.bookingId}`;
  } else {
    data.deepLink = 'pravaha://notifications';
  }

  if (notification.action?.type) {
    data.actionType = String(notification.action.type);
  }
  const stationCode = notification.action?.params?.stationCode ?? meta.stationCode;
  if (typeof stationCode === 'string' && stationCode.trim()) {
    data.stationCode = stationCode.trim().toUpperCase();
  }
  if (meta.trainNumber !== undefined && meta.trainNumber !== null) {
    data.trainNumber = String(meta.trainNumber);
  }
  if (typeof meta.bookingRef === 'string' && meta.bookingRef.trim()) {
    data.bookingRef = meta.bookingRef.trim();
  }
  return data;
}

interface ActiveTokenRow {
  id: string;
  token: string;
  platform: string;
}

export class FcmPushService {
  async registerDeviceToken(
    userId: string,
    payload: {
      fcmToken: string;
      platform?: 'android' | 'ios' | 'web';
      appVersion?: string;
      deviceModel?: string;
      osVersion?: string;
      notificationsPermissionGranted?: boolean;
    }
  ) {
    const token = payload.fcmToken.trim();
    const res = await query<{ id: string; is_active: boolean; last_registered_at: string }>(
      `INSERT INTO device_push_tokens (
         user_id, token, platform, device_model, os_version, app_version,
         notifications_permission_granted, is_active, invalidated_at, invalidation_reason, last_registered_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NULL, NULL, NOW(), NOW())
       ON CONFLICT (token) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           platform = EXCLUDED.platform,
           device_model = COALESCE(EXCLUDED.device_model, device_push_tokens.device_model),
           os_version = COALESCE(EXCLUDED.os_version, device_push_tokens.os_version),
           app_version = COALESCE(EXCLUDED.app_version, device_push_tokens.app_version),
           notifications_permission_granted = EXCLUDED.notifications_permission_granted,
           is_active = TRUE,
           invalidated_at = NULL,
           invalidation_reason = NULL,
           last_registered_at = NOW(),
           updated_at = NOW()
       RETURNING id, is_active, last_registered_at`,
      [
        userId,
        token,
        payload.platform ?? 'android',
        payload.deviceModel ?? null,
        payload.osVersion ?? null,
        payload.appVersion ?? null,
        payload.notificationsPermissionGranted ?? true,
      ]
    );
    console.info(
      '[PushFCM]',
      JSON.stringify({
        action: 'device_token_registered',
        tokenSuffix: maskTokenSuffix(token),
        permissionGranted: payload.notificationsPermissionGranted ?? true,
      })
    );
    return {
      registered: true,
      deviceId: res.rows[0].id,
      tokenSuffix: maskTokenSuffix(token),
      pushStatus: await this.getUserPushStatus(userId),
    };
  }

  async unregisterDeviceToken(userId: string, fcmToken?: string): Promise<{ deactivatedCount: number }> {
    const cleaned = fcmToken?.trim();
    const res = cleaned
      ? await query(
          `UPDATE device_push_tokens
           SET is_active = FALSE,
               invalidated_at = NOW(),
               invalidation_reason = 'USER_LOGOUT',
               updated_at = NOW()
           WHERE user_id = $1 AND token = $2 AND is_active = TRUE
           RETURNING id`,
          [userId, cleaned]
        )
      : await query(
          `UPDATE device_push_tokens
           SET is_active = FALSE,
               invalidated_at = NOW(),
               invalidation_reason = 'USER_LOGOUT',
               updated_at = NOW()
           WHERE user_id = $1 AND is_active = TRUE
           RETURNING id`,
          [userId]
        );

    console.info(
      '[PushFCM]',
      JSON.stringify({
        action: 'device_token_unregistered',
        deactivatedCount: res.rowCount ?? 0,
      })
    );
    return { deactivatedCount: res.rowCount ?? 0 };
  }

  async getUserPushStatus(userId: string) {
    const diag = getFirebaseMessagingDiagnostics();
    const effectiveConfigured =
      activeFcmAdapter === defaultFcmAdapter ? diag.fcmConfigured : activeFcmAdapter.isConfigured();

    const [tokensRes, schedRes, logsRes] = await Promise.all([
      query<{ active_count: string; denied_count: string }>(
        `SELECT
           COUNT(*) FILTER (WHERE is_active = TRUE AND notifications_permission_granted = TRUE) AS active_count,
           COUNT(*) FILTER (WHERE is_active = TRUE AND notifications_permission_granted = FALSE) AS denied_count
         FROM device_push_tokens
         WHERE user_id = $1`,
        [userId]
      ),
      query<{ pending_count: string }>(
        `SELECT COUNT(*) AS pending_count
         FROM scheduled_notifications
         WHERE user_id = $1 AND status = 'PENDING'`,
        [userId]
      ),
      query<{ status: string; channel_id: string; error_code: string | null; created_at: string }>(
        `SELECT status, channel_id, error_code, created_at
         FROM push_delivery_logs
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 5`,
        [userId]
      ),
    ]);

    return {
      fcmConfigured: effectiveConfigured,
      projectId: diag.projectId,
      reason: effectiveConfigured ? null : diag.reason,
      activeDeviceCount: parseInt(tokensRes.rows[0]?.active_count ?? '0', 10),
      permissionDeniedDeviceCount: parseInt(tokensRes.rows[0]?.denied_count ?? '0', 10),
      scheduledPendingCount: parseInt(schedRes.rows[0]?.pending_count ?? '0', 10),
      recentDeliveries: logsRes.rows.map((r) => ({
        status: r.status,
        channelId: r.channel_id,
        errorCode: r.error_code,
        createdAt: r.created_at,
      })),
    };
  }

  /**
   * Sends idempotent FCM notifications to the authenticated recipient's active devices only.
   * Never throws unhandled errors into caller transactions/outbox loops.
   */
  async dispatchPushForNotification(
    notification: SmartNotificationDto,
    userId: string
  ): Promise<{
    attempted: number;
    sent: number;
    status: string;
    reason?: string;
  }> {
    const channelId = resolveAndroidChannelForEvent(notification.eventType, notification.priority);

    const tokenRes = await query<ActiveTokenRow>(
      `SELECT id, token, platform
       FROM device_push_tokens
       WHERE user_id = $1
         AND is_active = TRUE
         AND notifications_permission_granted = TRUE`,
      [userId]
    );

    if (tokenRes.rows.length === 0) {
      await query(
        `INSERT INTO push_delivery_logs (
           notification_id, user_id, provider, channel_id, status, error_message
         ) VALUES ($1, $2, 'FCM', $3, 'SKIPPED_NO_TOKENS', 'No active FCM-registered devices with notification permission granted')
         ON CONFLICT (notification_id, status) WHERE device_token_id IS NULL DO NOTHING`,
        [notification.id, userId, channelId]
      ).catch(() => {});
      return {
        attempted: 0,
        sent: 0,
        status: 'SKIPPED_NO_TOKENS',
        reason: 'No active FCM-registered device tokens for passenger.',
      };
    }

    if (!activeFcmAdapter.isConfigured()) {
      const reason = getFirebaseMessagingDiagnostics().reason || 'FCM server credentials missing';
      await query(
        `INSERT INTO push_delivery_logs (
           notification_id, user_id, provider, channel_id, status, error_code, error_message
         ) VALUES ($1, $2, 'FCM', $3, 'SKIPPED_NOT_CONFIGURED', 'MISSING_SERVICE_ACCOUNT', $4)
         ON CONFLICT (notification_id, status) WHERE device_token_id IS NULL DO NOTHING`,
        [notification.id, userId, channelId, reason.slice(0, 300)]
      ).catch(() => {});
      console.warn(
        '[PushFCM]',
        JSON.stringify({
          action: 'push_skipped_unconfigured',
          notificationId: notification.id,
          eventType: notification.eventType,
        })
      );
      return { attempted: tokenRes.rows.length, sent: 0, status: 'SKIPPED_NOT_CONFIGURED', reason };
    }

    const data = buildSanitizedPushData(notification);
    const highPriority =
      notification.priority === 'HIGH' ||
      notification.priority === 'CRITICAL' ||
      notification.eventType === 'BOOKING_CONFIRMED' ||
      notification.eventType === 'PLATFORM_CHANGED' ||
      notification.eventType === 'BOARDING_STARTED';

    let sent = 0;
    let lastStatus = 'SENT';

    for (const device of tokenRes.rows) {
      const suffix = maskTokenSuffix(device.token);
      // Idempotency claim: prevents duplicate push delivery for same (notification_id, device_token_id)
      const claim = await query<{ id: string }>(
        `INSERT INTO push_delivery_logs (
           notification_id, user_id, device_token_id, provider, token_suffix, channel_id, status
         ) VALUES ($1, $2, $3, 'FCM', $4, $5, 'FAILED')
         ON CONFLICT (notification_id, device_token_id)
         WHERE notification_id IS NOT NULL AND device_token_id IS NOT NULL
         DO NOTHING
         RETURNING id`,
        [notification.id, userId, device.id, suffix, channelId]
      );

      if (!claim.rowCount || claim.rowCount === 0) {
        continue;
      }
      const logId = claim.rows[0].id;

      try {
        const res = await activeFcmAdapter.send({
          token: device.token,
          title: notification.title,
          body: notification.body,
          channelId,
          priority: highPriority ? 'high' : 'normal',
          tag: notification.id,
          data,
        });

        await query(
          `UPDATE push_delivery_logs
           SET status = 'SENT',
               provider_message_id = $2
           WHERE id = $1`,
          [logId, res.messageId]
        );
        await query(
          `UPDATE device_push_tokens
           SET last_delivered_at = NOW(), last_error = NULL, updated_at = NOW()
           WHERE id = $1`,
          [device.id]
        ).catch(() => {});
        sent += 1;
        console.info(
          '[PushFCM]',
          JSON.stringify({
            action: 'push_sent',
            notificationId: notification.id,
            eventType: notification.eventType,
            channelId,
            tokenSuffix: suffix,
          })
        );
      } catch (err) {
        const errorCode =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : 'FCM_SEND_ERROR';
        const errorMessage = err instanceof Error ? err.message.slice(0, 300) : 'FCM send failure';
        const isInvalidToken = INVALID_FCM_TOKEN_CODES.has(errorCode);
        lastStatus = isInvalidToken ? 'INVALID_TOKEN' : 'FAILED';

        await query(
          `UPDATE push_delivery_logs
           SET status = $2,
               error_code = $3,
               error_message = $4
           WHERE id = $1`,
          [logId, lastStatus, errorCode.slice(0, 80), errorMessage]
        );

        if (isInvalidToken) {
          await query(
            `UPDATE device_push_tokens
             SET is_active = FALSE,
                 invalidated_at = NOW(),
                 invalidation_reason = $2,
                 updated_at = NOW()
             WHERE id = $1`,
            [device.id, errorCode.slice(0, 120)]
          );
        }

        console.warn(
          '[PushFCM]',
          JSON.stringify({
            action: 'push_failed',
            notificationId: notification.id,
            channelId,
            tokenSuffix: suffix,
            errorCode,
          })
        );
      }
    }

    return {
      attempted: tokenRes.rows.length,
      sent,
      status: sent > 0 ? 'SENT' : lastStatus,
    };
  }
}

export const fcmPushService = new FcmPushService();
