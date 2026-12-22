// Password + unlock-token rules for superadmin page locks (Revenue). Node crypto only, no DB —
// tested in scripts/revenue-lock.test.ts.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const MIN_PASSWORD_LENGTH = 10;
/** How long one unlock lasts. */
export const UNLOCK_HOURS = 2;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function checkPassword(password: string, stored: string): boolean {
  const [kind, saltB64, hashB64] = stored.split("$");
  if (kind !== "scrypt" || !saltB64 || !hashB64) return false;
  const want = Buffer.from(hashB64, "base64");
  const got = scryptSync(password, Buffer.from(saltB64, "base64"), want.length);
  return want.length > 0 && timingSafeEqual(want, got);
}

/** Problem with a new password, or null. */
export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH)
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 200) return "That password is too long.";
  return null;
}

// The token is signed with the stored hash, so changing the password ends every unlock.
function sign(key: string, superadminId: string, exp: number): string {
  return createHmac("sha256", key).update(`${superadminId}.${exp}`).digest("base64url");
}

export function makeUnlockToken(key: string, superadminId: string, now = Date.now()) {
  const exp = now + UNLOCK_HOURS * 3600_000;
  return { token: `${exp}.${sign(key, superadminId, exp)}`, expiresAt: exp };
}

export function unlockTokenValid(
  token: string | undefined,
  key: string,
  superadminId: string,
  now = Date.now(),
): boolean {
  if (!token) return false;
  const [expRaw, mac] = token.split(".");
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= now || !mac) return false;
  const want = Buffer.from(sign(key, superadminId, exp));
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got);
}
