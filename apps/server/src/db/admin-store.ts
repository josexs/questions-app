import crypto from 'node:crypto';
import type { Db } from 'mongodb';

export type AdminRole = 'owner' | 'editor';

export interface AdminUserDoc {
  _id: string;
  username: string;
  usernameNormalized: string;
  passwordHash: string;
  role: AdminRole;
  createdAt: string;
  updatedAt: string;
  disabledAt: string | null;
  lastLoginAt: string | null;
}

export interface AdminSessionDoc {
  _id: string;
  userId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastSeenAt: string;
  ipHash: string | null;
  userAgent: string | null;
}

export interface PublicAdminUser {
  id: string;
  username: string;
  role: AdminRole;
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export function hashAdminToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function makeAdminToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export class AdminAuthStore {
  constructor(private db: Db) {}

  private users() {
    return this.db.collection<AdminUserDoc>('admin_users');
  }
  private sessions() {
    return this.db.collection<AdminSessionDoc>('admin_sessions');
  }

  async findUserByUsernameNormalized(usernameNormalized: string): Promise<AdminUserDoc | null> {
    return this.users().findOne({ usernameNormalized });
  }

  async findUserById(id: string): Promise<AdminUserDoc | null> {
    return this.users().findOne({ _id: id });
  }

  async countUsers(): Promise<number> {
    return this.users().countDocuments();
  }

  async insertUser(doc: AdminUserDoc): Promise<void> {
    await this.users().insertOne(doc);
  }

  async listUsers(): Promise<AdminUserDoc[]> {
    return this.users().find().sort({ createdAt: 1 }).toArray();
  }

  async countActiveOwners(excludeId?: string): Promise<number> {
    const q: Record<string, unknown> = { role: 'owner', disabledAt: null };
    if (excludeId) q._id = { $ne: excludeId };
    return this.users().countDocuments(q);
  }

  /** Compatibilidad: documentos antiguos con role 'admin' cuentan como owner. */
  async countActiveOwnersIncludingLegacy(excludeId?: string): Promise<number> {
    const q: Record<string, unknown> = { role: { $in: ['owner', 'admin'] }, disabledAt: null };
    if (excludeId) q._id = { $ne: excludeId };
    return this.users().countDocuments(q);
  }

  async updateUser(id: string, patch: Partial<AdminUserDoc>): Promise<void> {
    const { _id: _omit, ...rest } = patch;
    void _omit;
    await this.users().updateOne({ _id: id }, { $set: rest });
  }

  async insertSession(doc: AdminSessionDoc): Promise<void> {
    await this.sessions().insertOne(doc);
  }

  async findSessionByTokenHash(tokenHash: string): Promise<AdminSessionDoc | null> {
    return this.sessions().findOne({ tokenHash });
  }

  async revokeSession(id: string, revokedAt: string): Promise<void> {
    await this.sessions().updateOne({ _id: id, revokedAt: null }, { $set: { revokedAt } });
  }

  async revokeSessionsByUserId(userId: string, revokedAt: string): Promise<number> {
    const res = await this.sessions().updateMany({ userId, revokedAt: null }, { $set: { revokedAt } });
    return res.modifiedCount;
  }

  async touchSession(id: string, lastSeenAt: string): Promise<void> {
    await this.sessions().updateOne({ _id: id }, { $set: { lastSeenAt } });
  }
}
