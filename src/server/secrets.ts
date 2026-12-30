import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

export const isValidPin = (pin: string) => /^\d{4,6}$/.test(pin);

// PINs are looked up by keyed hash (the kiosk only gets a PIN, not a name).
// Without PIN_PEPPER, a stolen database file doesn't reveal PINs.
export function pinHmac(pin: string) {
  if (!isValidPin(pin)) throw new Error("PIN must be 4 to 6 digits");
  return createHmac("sha256", pepper()).update(pin).digest("hex");
}

// Short-lived signed values (kiosk tickets). Same secret, different purpose prefix.
export const sign = (value: string) => createHmac("sha256", pepper()).update(`sign:${value}`).digest("base64url");
export function verifySignature(value: string, signature: string) {
  const expected = Buffer.from(sign(value)), given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

function pepper() {
  const p = process.env.PIN_PEPPER;
  if (!p || p.length < 32) throw new Error("PIN_PEPPER is missing or too short. Run `npm run setup`.");
  return p;
}

export function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 64).toString("hex")}`;
}

export function verifyPassword(password: string, stored: string) {
  const [scheme, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) return false;
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, "hex"), 64), Buffer.from(key, "hex"));
}
