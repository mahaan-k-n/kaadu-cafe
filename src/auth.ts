import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const P = { N: 16384, r: 8, p: 1 };

export const ROLES = ['waiter', 'kitchen', 'billing', 'owner'] as const;
export type Role = (typeof ROLES)[number];

/** PINs are 4 to 8 digits. Repeats and simple runs are refused: with only 10,000 four-digit PINs, the easy ones go first in any guess. */
export function pinProblem(pin: unknown): string | null {
  if (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin)) return 'PIN must be 4 to 8 digits';
  if (/^(\d)\1+$/.test(pin)) return 'PIN cannot be one repeated digit';
  const asc = '0123456789012345789', desc = '9876543210987654321';
  if (asc.includes(pin) || desc.includes(pin)) return 'PIN cannot be a simple run like 1234';
  return null;
}

export async function hashPin(pin: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const h = await scrypt(pin, salt, 32, P);
  return `scrypt$${P.N}$${P.r}$${P.p}$${salt.toString('base64')}$${h.toString('base64')}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pin, Buffer.from(salt, 'base64'), want.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** A stored hash to compare against when the handle does not exist, so a wrong handle takes as long as a wrong PIN. */
let dummy: Promise<string> | null = null;
export function dummyHash(): Promise<string> { return (dummy ??= hashPin('00000000')); }

export function newToken(): { token: string; hash: Buffer } {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: tokenHash(token) };
}
export function tokenHash(token: string): Buffer { return crypto.createHash('sha256').update(token).digest(); }

export const LOCK_AFTER = 5;          // wrong PINs before the account is paused
export const LOCK_MINUTES = 15;
