const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?\d{9,15}$/;

export type Contact = { channel: 'sms' | 'email'; value: string };

/** Spanish numbers may come without the country code. */
export function normalizePhone(text: string): string | null {
  const digits = text.replaceAll(' ', '');
  if (!PHONE.test(digits)) return null;
  return digits.startsWith('+') ? digits : digits.length === 9 ? `+34${digits}` : `+${digits}`;
}

/** Reads a phone or an email; null when it is neither. */
export function parseContact(text: string): Contact | null {
  const value = text.trim();
  if (EMAIL.test(value)) return { channel: 'email', value: value.toLowerCase() };
  const phone = normalizePhone(value);
  return phone === null ? null : { channel: 'sms', value: phone };
}

/** Hides most of a contact, enough for the staff to recognize it. */
export function maskContact(value: string): string {
  const at = value.indexOf('@');
  return at > 0 ? `${value.slice(0, 1)}•••${value.slice(at)}` : `••• ${value.slice(-3)}`;
}
