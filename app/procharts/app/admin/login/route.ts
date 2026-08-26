import { NextResponse, type NextRequest } from "next/server";
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  createAdminSessionValue,
  getRequestOrigin,
  sanitizeAdminNextPath,
} from "../../../lib/admin-session";
import {
  getActiveAdminCredentials,
  getAdminSessionConfigFromCredentials,
  verifyAdminPassword,
} from "../../../lib/admin-credentials";
import {
  adminLoginRateLimiter,
  createAdminLoginAttemptKey,
} from "../../../lib/admin-login-rate-limit";

export const runtime = "nodejs";

const createLoginRedirect = (request: NextRequest, error: string, nextPath: string) => {
  const redirectUrl = new URL("/admin", getRequestOrigin(request.headers, request.url));
  redirectUrl.searchParams.set("error", error);
  redirectUrl.searchParams.set("next", sanitizeAdminNextPath(nextPath));
  return NextResponse.redirect(redirectUrl, { status: 303 });
};

export async function POST(request: NextRequest) {
  const formData = await request.formData();
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const nextPath = sanitizeAdminNextPath(formData.get("next"));
  const adminCredentials = await getActiveAdminCredentials();

  if (!adminCredentials) {
    return createLoginRedirect(request, "config", nextPath);
  }

  const now = Date.now();
  const attemptKey = createAdminLoginAttemptKey(request.headers);
  const rateLimitCheck = await adminLoginRateLimiter.check(attemptKey, now);
  if (rateLimitCheck !== "allowed") {
    return createLoginRedirect(request, "rate", nextPath);
  }

  if (username !== adminCredentials.username || !(await verifyAdminPassword(password, adminCredentials))) {
    if (await adminLoginRateLimiter.recordFailure(attemptKey, now) === "unavailable") {
      return createLoginRedirect(request, "rate", nextPath);
    }
    return createLoginRedirect(request, "credentials", nextPath);
  }

  if (await adminLoginRateLimiter.clear(attemptKey) === "unavailable") {
    return createLoginRedirect(request, "rate", nextPath);
  }
  const sessionValue = await createAdminSessionValue(getAdminSessionConfigFromCredentials(adminCredentials), now);
  const response = NextResponse.redirect(new URL(nextPath, getRequestOrigin(request.headers, request.url)), { status: 303 });
  response.cookies.set(ADMIN_SESSION_COOKIE, sessionValue, {
    httpOnly: true,
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
    path: "/admin",
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
  });

  return response;
}
