/** Public token metadata. The secret is returned only when a token is created. */
export interface HealthToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreateHealthTokenInput {
  name: string;
  expiresInDays: 30 | 90 | 365;
}

export interface CreatedHealthToken {
  token: HealthToken;
  secret: string;
}
