const TIMEOUT_MS = 10_000;

export interface Message {
  template: 'reservation_confirmed' | 'reservation_cancelled' | 'waitlist_reopened';
  channel: 'push' | 'sms' | 'email';
  to: string;
  locale: 'es' | 'gl';
  variables: Record<string, string>;
}
export type SendResult = 'sent' | 'no_device' | 'failed';
export type SendMessage = (message: Message) => Promise<SendResult>;

export interface NotifyClientOptions {
  notifyUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}

/** Sends one message through bp-notify. */
export function createNotifyClient({ notifyUrl, getServiceToken }: NotifyClientOptions): SendMessage {
  return async (message) => {
    try {
      const response = await fetch(`${notifyUrl}/internal/notifications`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await getServiceToken('notifications.send')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 409) return 'no_device';
      return response.ok ? 'sent' : 'failed';
    } catch {
      return 'failed';
    }
  };
}
