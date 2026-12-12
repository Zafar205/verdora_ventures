import type { Role } from "../model";

export type UserStatus = "pending" | "active" | "disabled";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: UserStatus;
  createdAt: number;
  lastLoginAt: number | null;
}

export interface UserRow extends User {
  passwordHash: string;
}

export type UserPatch = Partial<Pick<UserRow, "name" | "role" | "status" | "passwordHash" | "lastLoginAt">>;

export interface AuthStore {
  /** Returns null when the email is already registered. */
  createUser(u: { email: string; name: string; passwordHash: string; role: Role; status: UserStatus }): Promise<UserRow | null>;
  findByEmail(email: string): Promise<UserRow | null>;
  findById(id: string): Promise<UserRow | null>;
  listUsers(): Promise<User[]>;
  updateUser(id: string, patch: UserPatch): Promise<UserRow | null>;
  deleteUser(id: string): Promise<void>;
  countActiveAdmins(): Promise<number>;

  createSession(userId: string, tokenHash: string, expiresAt: number): Promise<void>;
  /** Joined with the user so role/status changes apply on the very next request. */
  getSession(tokenHash: string): Promise<UserRow | null>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteUserSessions(userId: string): Promise<void>;

  createReset(userId: string, tokenHash: string, expiresAt: number): Promise<void>;
  /** Single-use: returns the user id once, then null. */
  consumeReset(tokenHash: string): Promise<string | null>;
  /** Shared rate-limit counters (must survive across serverless instances). */
  rateCount(key: string, windowMs: number): Promise<number>;
  rateAdd(key: string): Promise<void>;
  rateClear(key: string): Promise<void>;
  purgeExpired(): Promise<void>;
}

export const strip = (r: UserRow): User => ({ id: r.id, email: r.email, name: r.name, role: r.role, status: r.status, createdAt: r.createdAt, lastLoginAt: r.lastLoginAt });
