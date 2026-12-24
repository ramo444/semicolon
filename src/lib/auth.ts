import crypto from "node:crypto";
import type { SessionUser } from "./types.ts";

export const SESSION_COOKIE_NAME = "sra_session";

// Built-in demo accounts for hackathon role switching (no real passwords or PII)
export const DEMO_USERS: Record<string, SessionUser> = {
  admin: { id: "admin", role: "admin", display_name: "Registration Admin" },
  s1001: { id: "s1001", role: "student", display_name: "Student S1001" },
  s1002: { id: "s1002", role: "student", display_name: "Student S1002" },
};

function getSecret(): string {
  return process.env.SESSION_SECRET || "dev-local-session-secret-change-in-env";
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

function sign(payloadB64: string): string {
  return crypto
    .createHmac("sha256", getSecret())
    .update(payloadB64)
    .digest("base64url");
}

export function createSessionToken(user: SessionUser): string {
  const payload = JSON.stringify({
    ...user,
    exp: Date.now() + 1000 * 60 * 60 * 12,
  });
  const payloadB64 = base64UrlEncode(payload);
  const sig = sign(payloadB64);
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token: string | undefined | null): SessionUser | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = sign(payloadB64);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecode(payloadB64)) as SessionUser & {
      exp?: number;
    };
    if (!parsed.id || !parsed.role) return null;
    if (typeof parsed.exp === "number" && Date.now() > parsed.exp) return null;
    return {
      id: parsed.id,
      role: parsed.role,
      display_name: parsed.display_name || parsed.id,
    };
  } catch {
    return null;
  }
}

function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

export function getSession(request: Request): SessionUser | null {
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  return verifySessionToken(cookies[SESSION_COOKIE_NAME]);
}

export class AuthorizationError extends Error {
  status: number;
  constructor(message: string, status = 403) {
    super(message);
    this.name = "AuthorizationError";
    this.status = status;
  }
}

/**
 * Server-side ownership check:
 * - Unauthenticated => 401
 * - Student accessing another student's resource => 403
 * - Admin may access admin routes; for student data we also allow explicit check or restrict as needed
 */
export function assertOwnsStudent(
  session: SessionUser | null,
  studentId: string
): SessionUser {
  if (!session) {
    throw new AuthorizationError(
      "Authentication required. Please sign in first. / يرجى تسجيل الدخول أولاً.",
      401
    );
  }
  if (session.role === "student" && session.id !== studentId) {
    throw new AuthorizationError(
      `Forbidden: student ${session.id} cannot access data belonging to ${studentId}. / غير مصرح: لا يمكنك الوصول إلى بيانات طالب آخر.`,
      403
    );
  }
  return session;
}

export function assertAdmin(session: SessionUser | null): SessionUser {
  if (!session) {
    throw new AuthorizationError(
      "Authentication required. Please sign in as Registration Admin. / يرجى تسجيل الدخول كمسؤول التسجيل.",
      401
    );
  }
  if (session.role !== "admin") {
    throw new AuthorizationError(
      "Forbidden: admin role required. / غير مصرح: هذه العملية لمسؤول التسجيل فقط.",
      403
    );
  }
  return session;
}
