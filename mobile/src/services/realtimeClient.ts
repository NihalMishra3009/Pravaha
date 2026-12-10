import { WS_BASE_URL } from '../config/api';
import { RealtimeClientCore, type RealtimeEnvelope } from './realtimeCore';

export type { RealtimeEnvelope };

export const realtimeClient = new RealtimeClientCore(() => WS_BASE_URL);
