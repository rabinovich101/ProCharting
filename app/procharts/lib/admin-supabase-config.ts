import "server-only";

export interface AdminSupabaseConfig {
  missingKeys: string[];
  serviceRoleKey: string | null;
  supabaseUrl: string | null;
}

export interface ResolvedAdminSupabaseConfig {
  serviceRoleKey: string;
  supabaseUrl: string;
}

const getFirstEnv = (...names: string[]): string | null => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) {
      return value;
    }
  }

  return null;
};

/**
 * Server-only Supabase credentials shared by every admin surface (users list and
 * database studio). The service-role key satisfies Kong's `admin` ACL group, which
 * is what publishes both the auth admin API and postgres-meta at `/pg/*`.
 */
export const getAdminSupabaseConfig = (): AdminSupabaseConfig => {
  const supabaseUrl = getFirstEnv("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL");
  const serviceRoleKey = getFirstEnv("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "SERVICE_ROLE_KEY");
  const missingKeys: string[] = [];

  if (!supabaseUrl) {
    missingKeys.push("SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL");
  }

  if (!serviceRoleKey) {
    missingKeys.push("SUPABASE_SERVICE_ROLE_KEY");
  }

  return { missingKeys, serviceRoleKey, supabaseUrl };
};

export const resolveAdminSupabaseConfig = (
  config: AdminSupabaseConfig,
): ResolvedAdminSupabaseConfig | null =>
  config.supabaseUrl && config.serviceRoleKey
    ? { serviceRoleKey: config.serviceRoleKey, supabaseUrl: config.supabaseUrl }
    : null;
