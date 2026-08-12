import "server-only";

import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { getActiveAdminCredentials } from "../../../lib/admin-credentials";

const DEFAULT_PAGE = 1;
const DEFAULT_PER_PAGE = 50;
const MAX_PER_PAGE = 100;
const SESSION_ROWS_PER_USER = 10;

type SearchParamValue = string | string[] | undefined;
export type AdminSearchParams = Record<string, SearchParamValue>;

export interface AdminConfig {
  adminCredentialsConfigured: boolean;
  missingKeys: string[];
  serviceRoleKey: string | null;
  supabaseUrl: string | null;
}

interface ResolvedAdminConfig {
  serviceRoleKey: string;
  supabaseUrl: string;
}

interface UserProfileRow {
  user_id: string;
  display_name: string | null;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

interface ChartLayoutRow {
  user_id: string;
  name: string;
  is_autosave: boolean;
  created_at: string;
  updated_at: string;
}

interface UserSessionActivityRow {
  auth_session_id: string;
  browser_context: Record<string, unknown> | null;
  fingerprint_hash: string;
  fingerprint_version: string;
  ip_source: string | null;
  last_event_type: string;
  last_ip_address: string | null;
  last_seen_at: string;
  login_ip_address: string | null;
  sign_in_count: number;
  signed_in_at: string;
  signed_out_at: string | null;
  user_agent: string | null;
  user_id: string;
}

interface LayoutSummary {
  autosaveCount: number;
  latestLayoutName: string | null;
  latestUpdatedAt: string | null;
  totalCount: number;
}

export interface SessionSummary {
  latestFingerprintHash: string | null;
  latestLastIpAddress: string | null;
  latestLoginIpAddress: string | null;
  latestSeenAt: string | null;
  openCount: number;
  recentSessions: UserSessionActivityRow[];
  totalCount: number;
}

interface AdminUserRow {
  layoutSummary: LayoutSummary;
  profile: UserProfileRow | null;
  providers: string[];
  sessionSummary: SessionSummary;
  status: AccountStatus;
  user: User;
}

interface AccountStatus {
  label: string;
  tone: "good" | "warning" | "danger" | "neutral";
}

export interface AdminUsersResult {
  fetchErrors: string[];
  lastPage: number;
  nextPage: number | null;
  page: number;
  perPage: number;
  rows: AdminUserRow[];
  total: number;
}

interface SupabaseFetchErrorLike {
  code?: string;
  details?: string;
  hint?: string;
  message?: string;
}

const SESSION_ACTIVITY_MISSING_TABLE_WARNING =
  "Session activity tracking is not deployed yet. Run the Supabase migrate helper for the production runtime, then reload this page.";

const getSupabaseFetchErrorText = (error: unknown): string => {
  if (!error || typeof error !== "object") {
    return "";
  }

  const { code, details, hint, message } = error as SupabaseFetchErrorLike;
  return [code, message, details, hint].filter((value): value is string => Boolean(value)).join(" ");
};

const isMissingSessionActivityTableError = (error: unknown): boolean => {
  const errorText = getSupabaseFetchErrorText(error).toLowerCase();

  return (
    errorText.includes("user_session_activity") &&
    (errorText.includes("schema cache") ||
      errorText.includes("could not find the table") ||
      errorText.includes("does not exist") ||
      errorText.includes("relation") ||
      errorText.includes("pgrst205") ||
      errorText.includes("42p01"))
  );
};

const formatSupabaseFetchError = (error: unknown): string | null => {
  if (!error) {
    return null;
  }

  if (isMissingSessionActivityTableError(error)) {
    return SESSION_ACTIVITY_MISSING_TABLE_WARNING;
  }

  const errorText = getSupabaseFetchErrorText(error);
  return errorText || "Unknown Supabase fetch error.";
};

const getFirstEnv = (...names: string[]): string | null => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) {
      return value;
    }
  }

  return null;
};

export const getAdminConfig = async (): Promise<AdminConfig> => {
  const supabaseUrl = getFirstEnv("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL");
  const serviceRoleKey = getFirstEnv("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "SERVICE_ROLE_KEY");
  const adminCredentialsConfigured = Boolean(await getActiveAdminCredentials());
  const missingKeys: string[] = [];

  if (!adminCredentialsConfigured) {
    missingKeys.push("PROCHARTS_ADMIN_USERNAME and PROCHARTS_ADMIN_PASSWORD or admin credentials file");
  }

  if (!supabaseUrl) {
    missingKeys.push("SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL");
  }

  if (!serviceRoleKey) {
    missingKeys.push("SUPABASE_SERVICE_ROLE_KEY");
  }

  return {
    adminCredentialsConfigured,
    missingKeys,
    serviceRoleKey,
    supabaseUrl,
  };
};

const getSearchParam = (searchParams: AdminSearchParams, key: string): string | undefined => {
  const value = searchParams[key];
  return Array.isArray(value) ? value[0] : value;
};

const parsePositiveInteger = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

const createAdminClient = (config: ResolvedAdminConfig) =>
  createClient(config.supabaseUrl, config.serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers: {
        "X-Client-Info": "procharting-admin-users",
      },
    },
  });

const loadProfiles = async (
  supabase: SupabaseClient,
  userIds: string[]
): Promise<{ error: string | null; profiles: UserProfileRow[] }> => {
  if (userIds.length === 0) {
    return { error: null, profiles: [] };
  }

  const { data, error } = await supabase
    .from("user_profiles")
    .select("user_id, display_name, avatar_url, created_at, updated_at")
    .in("user_id", userIds);

  return {
    error: formatSupabaseFetchError(error),
    profiles: (data ?? []) as UserProfileRow[],
  };
};

const loadLayoutRows = async (
  supabase: SupabaseClient,
  userIds: string[]
): Promise<{ error: string | null; layouts: ChartLayoutRow[] }> => {
  if (userIds.length === 0) {
    return { error: null, layouts: [] };
  }

  const { data, error } = await supabase
    .from("chart_layouts")
    .select("user_id, name, is_autosave, created_at, updated_at")
    .is("deleted_at", null)
    .in("user_id", userIds);

  return {
    error: formatSupabaseFetchError(error),
    layouts: (data ?? []) as ChartLayoutRow[],
  };
};

const loadSessionRows = async (
  supabase: SupabaseClient,
  userIds: string[]
): Promise<{ error: string | null; sessions: UserSessionActivityRow[] }> => {
  if (userIds.length === 0) {
    return { error: null, sessions: [] };
  }

  const { data, error } = await supabase
    .from("user_session_activity")
    .select(
      [
        "user_id",
        "auth_session_id",
        "fingerprint_hash",
        "fingerprint_version",
        "login_ip_address",
        "last_ip_address",
        "ip_source",
        "user_agent",
        "browser_context",
        "sign_in_count",
        "signed_in_at",
        "last_seen_at",
        "signed_out_at",
        "last_event_type",
      ].join(", ")
    )
    .in("user_id", userIds)
    .order("last_seen_at", { ascending: false })
    .limit(userIds.length * SESSION_ROWS_PER_USER);

  return {
    error: formatSupabaseFetchError(error),
    sessions: (data ?? []) as unknown as UserSessionActivityRow[],
  };
};

const createEmptyLayoutSummary = (): LayoutSummary => ({
  autosaveCount: 0,
  latestLayoutName: null,
  latestUpdatedAt: null,
  totalCount: 0,
});

const createEmptySessionSummary = (): SessionSummary => ({
  latestFingerprintHash: null,
  latestLastIpAddress: null,
  latestLoginIpAddress: null,
  latestSeenAt: null,
  openCount: 0,
  recentSessions: [],
  totalCount: 0,
});

const summarizeLayouts = (layouts: ChartLayoutRow[]): Map<string, LayoutSummary> => {
  const summaries = new Map<string, LayoutSummary>();

  for (const layout of layouts) {
    const current = summaries.get(layout.user_id) ?? createEmptyLayoutSummary();
    current.totalCount += 1;
    if (layout.is_autosave) {
      current.autosaveCount += 1;
    }

    const latestTimestamp = current.latestUpdatedAt ? Date.parse(current.latestUpdatedAt) : -Infinity;
    if (Date.parse(layout.updated_at) > latestTimestamp) {
      current.latestLayoutName = layout.name;
      current.latestUpdatedAt = layout.updated_at;
    }

    summaries.set(layout.user_id, current);
  }

  return summaries;
};

const summarizeSessions = (sessions: UserSessionActivityRow[]): Map<string, SessionSummary> => {
  const summaries = new Map<string, SessionSummary>();

  for (const session of sessions) {
    const current = summaries.get(session.user_id) ?? createEmptySessionSummary();
    current.totalCount += 1;

    if (!session.signed_out_at) {
      current.openCount += 1;
    }

    const latestTimestamp = current.latestSeenAt ? Date.parse(current.latestSeenAt) : -Infinity;
    if (Date.parse(session.last_seen_at) > latestTimestamp) {
      current.latestFingerprintHash = session.fingerprint_hash;
      current.latestLastIpAddress = session.last_ip_address;
      current.latestLoginIpAddress = session.login_ip_address;
      current.latestSeenAt = session.last_seen_at;
    }

    if (current.recentSessions.length < SESSION_ROWS_PER_USER) {
      current.recentSessions.push(session);
    }

    summaries.set(session.user_id, current);
  }

  return summaries;
};

const getAccountStatus = (user: User): AccountStatus => {
  if (user.deleted_at) {
    return { label: "Deleted", tone: "danger" };
  }

  if (user.banned_until && Date.parse(user.banned_until) > Date.now()) {
    return { label: "Banned", tone: "danger" };
  }

  const confirmed = Boolean(user.confirmed_at ?? user.email_confirmed_at ?? user.phone_confirmed_at);
  if (!confirmed) {
    return { label: "Pending confirmation", tone: "warning" };
  }

  if (user.last_sign_in_at) {
    return { label: "Active", tone: "good" };
  }

  return { label: "Confirmed", tone: "neutral" };
};

const getProviders = (user: User): string[] => {
  const providers = new Set<string>();

  if (user.app_metadata.provider) {
    providers.add(user.app_metadata.provider);
  }

  for (const provider of user.app_metadata.providers ?? []) {
    providers.add(provider);
  }

  for (const identity of user.identities ?? []) {
    if (identity.provider) {
      providers.add(identity.provider);
    }
  }

  return Array.from(providers).sort((a, b) => a.localeCompare(b));
};

export const loadAdminUsers = async (
  config: ResolvedAdminConfig,
  searchParams: AdminSearchParams
): Promise<AdminUsersResult> => {
  const page = parsePositiveInteger(getSearchParam(searchParams, "page"), DEFAULT_PAGE);
  const perPage = clamp(parsePositiveInteger(getSearchParam(searchParams, "perPage"), DEFAULT_PER_PAGE), 1, MAX_PER_PAGE);
  const supabase = createAdminClient(config);
  const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });

  if (error) {
    throw new Error(error.message);
  }

  const users = data.users;
  const total = data.total && data.total > 0 ? data.total : users.length;
  const userIds = users.map((user) => user.id);
  const [profileResult, layoutResult, sessionResult] = await Promise.all([
    loadProfiles(supabase, userIds),
    loadLayoutRows(supabase, userIds),
    loadSessionRows(supabase, userIds),
  ]);
  const profilesByUserId = new Map(profileResult.profiles.map((profile) => [profile.user_id, profile]));
  const layoutSummariesByUserId = summarizeLayouts(layoutResult.layouts);
  const sessionSummariesByUserId = summarizeSessions(sessionResult.sessions);

  return {
    fetchErrors: [profileResult.error, layoutResult.error, sessionResult.error].filter((message): message is string =>
      Boolean(message)
    ),
    lastPage: data.lastPage ?? page,
    nextPage: data.nextPage ?? null,
    page,
    perPage,
    rows: users.map((user) => ({
      layoutSummary: layoutSummariesByUserId.get(user.id) ?? createEmptyLayoutSummary(),
      profile: profilesByUserId.get(user.id) ?? null,
      providers: getProviders(user),
      sessionSummary: sessionSummariesByUserId.get(user.id) ?? createEmptySessionSummary(),
      status: getAccountStatus(user),
      user,
    })),
    total,
  };
};
