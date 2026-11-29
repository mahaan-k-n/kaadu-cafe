import crypto from 'node:crypto';

/** A printed QR code carries `<place>.<signature>`. Without the secret nobody can make a code for a table, so guests cannot order "from" a table they are not at by guessing ids. */
export function signPlace(place: string, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update('place:' + place).digest('base64url').slice(0, 22);
  return `${place}.${sig}`;
}

export function verifyPlaceToken(token: string, secret: string): string | null {
  const i = token.lastIndexOf('.');
  if (i < 1 || token.length > 64) return null;
  const place = token.slice(0, i);
  const want = Buffer.from(signPlace(place, secret));
  const got = Buffer.from(token);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? place : null;
}
