import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

const N = 16384, R = 8, P = 1, KEYLEN = 64;

const derive = (pw: string, salt: Buffer, opts: ScryptOptions) =>
  new Promise<Buffer>((res, rej) => scrypt(pw, salt, KEYLEN, opts, (e, k) => (e ? rej(e) : res(k))));

/** Format: scrypt$N$r$p$salt$hash (base64). Parameters travel with the hash so they can be raised later. */
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(pw, salt, { N, r: R, p: P });
  return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await derive(pw, Buffer.from(salt, "base64"), { N: +n, r: +r, p: +p });
  return got.length === want.length && timingSafeEqual(got, want);
}

// Verifying against this when the account doesn't exist keeps response time similar.
let dummy: Promise<string> | undefined;
export const dummyHash = () => (dummy ??= hashPassword("not-a-real-password"));

/** Returns an error message, or null when the password is acceptable. */
export function passwordProblem(pw: unknown, email?: string): string | null {
  if (typeof pw !== "string") return "Password is required";
  if (pw.length < 10) return "Use at least 10 characters";
  if (pw.length > 128) return "Use at most 128 characters";
  if (email && pw.toLowerCase().includes(email.split("@")[0].toLowerCase()) && email.split("@")[0].length >= 4)
    return "Password must not contain your email name";
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return "Include both letters and numbers";
  return null;
}

export const validEmail = (e: unknown): e is string =>
  typeof e === "string" && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
