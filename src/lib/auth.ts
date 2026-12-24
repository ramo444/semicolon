import crypto from "node:crypto";
import type { SessionUser } from "./types.ts";

export const SESSION_COOKIE_NAME = "sra_session";

// Built-in demo accounts for hackathon role switching (no real passwords or PII)
export const DEMO_USERS: Record<string, SessionUser> = {
  admin: { id: "admin", role: "admin", display_name: "Registration Admin" },
  s1001: { id: "s1001", role: "student", display_name: "Student S1001" },
  s1002: { id: "s1002", role: "student", display_name: "Student S1002" },
};

const PLACEHOLDER_SESSION_SECRET = "change-this-to-a-random-local-secret-before-demo";
// Stored on globalThis so separately-bundled route handlers in the same Next.js
// server process share the generated fallback secret (otherwise a token issued by
// /api/auth could not be verified by /api/plan/* or /api/advisor/*).
const globalForSessionSecret = globalThis as typeof globalThis & {
  __sraSessionFallbackSecret?: string;
};

function getFallbackSecret(): string {
  if (!globalForSessionSecret.__sraSessionFallbackSecret) {
    globalForSessionSecret.__sraSessionFallbackSecret = crypto.randomBytes(32).toString("hex");
  }
  return globalForSessionSecret.__sraSessionFallbackSecret;
}

function getSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret !== PLACEHOLDER_SESSION_SECRET) {
    return envSecret;
  }
  return getFallbackSecret();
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

function isValidRole(value: unknown): value is SessionUser["role"] {
  return value === "admin" || value === "student";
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
  try {
    if (typeof token !== "string" || !token) return null;
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [payloadB64, sig] = parts;
    if (!payloadB64 || !sig) return null;
    if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(sig)) {
      return null;
    }

    const expectedSig = sign(payloadB64);
    const sigBuf = Buffer.from(sig, "utf8");
    const expBuf = Buffer.from(expectedSig, "utf8");
    if (sigBuf.length !== expBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

    const parsed: unknown = JSON.parse(base64UrlDecode(payloadB64));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

    const record = parsed as Record<string, unknown>;
    const id = record.id;
    const role = record.role;
    const exp = record.exp;

    if (typeof id !== "string" || id.trim().length === 0) return null;
    if (!isValidRole(role)) return null;
    if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= Date.now()) {
      return null;
    }

    const displayName =
      typeof record.display_name === "string" && record.display_name.trim().length > 0
        ? record.display_name
        : id;

    return {
      id,
      role,
      display_name: displayName,
    };
  } catch {
    return null;
  }
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  try {
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim();
      if (!key) continue;
      const val = part.slice(idx + 1).trim();
      out[key] = safeDecodeURIComponent(val);
    }
  } catch {
    // Ignore malformed cookie headers entirely
  }
  return out;
}

export function getSession(request: Request): SessionUser | null {
  try {
    if (!request || !request.headers || typeof request.headers.get !== "function") {
      return null;
    }
    const cookies = parseCookieHeader(request.headers.get("cookie"));
    return verifySessionToken(cookies[SESSION_COOKIE_NAME]);
  } catch {
    return null;
  }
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
 * - Non-admin accessing another student's resource => 403
 * - Admin may access any student's data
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
  if (session.role !== "admin" && session.id !== studentId) {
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
