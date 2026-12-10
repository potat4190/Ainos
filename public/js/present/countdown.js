// A countdown on the slides ("Service begins in 4:59"), pure so Node tests reach it.
// The presenter starts it; the slides window and this screen show it over the background
// and tick on their own clock (both windows run on the same computer).

export const COUNTDOWN_MINUTES = [1, 2, 3, 5, 10, 15, 20, 30];
export const COUNTDOWN_KEY_MINUTES = 5; // C on the keyboard
const MAX_MS = 60 * 60 * 1000;
const LABEL_MAX = 80;

/** "4:59", "0:07", "60:00": minutes and seconds left, rounded up, never below 0:00. */
export function countdownText(msLeft) {
  const s = Math.max(0, Math.ceil((Number(msLeft) || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A countdown that ends minutes from now. */
export function newCountdown(minutes, label, now = Date.now()) {
  const m = Math.min(60, Math.max(1, Math.round(Number(minutes) || 0)));
  return { endsAt: now + m * 60_000, label: String(label ?? '').slice(0, LABEL_MAX) };
}

/**
 * A countdown from a message (the slides window trusts nothing it is sent): { endsAt, label }
 * with endsAt a time no more than an hour ahead, else null.
 */
export function cleanCountdown(v, now = Date.now()) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const endsAt = Number(v.endsAt);
  if (!Number.isFinite(endsAt) || endsAt > now + MAX_MS + 5000 || endsAt < now - MAX_MS) return null;
  return { endsAt, label: typeof v.label === 'string' ? v.label.slice(0, LABEL_MAX) : '' };
}
