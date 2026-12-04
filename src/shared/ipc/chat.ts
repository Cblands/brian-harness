import type { ChatEvent } from '../types';

export interface ChatPushes {
  'chat:event': ChatEvent;
  'conversations:changed': void;
}
