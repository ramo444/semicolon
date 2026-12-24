import { NextResponse } from "next/server";
import {
  createSessionToken,
  DEMO_USERS,
  getSession,
  SESSION_COOKIE_NAME,
} from "@/lib/auth.ts";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpsRequest(request: Request): boolean {
  try {
    const forwarded = request.headers.get("x-forwarded-proto");
    if (forwarded) {
      const first = forwarded.split(",")[0]?.trim().toLowerCase();
      if (first) return first === "https";
    }
  } catch {
    // Fall through to URL protocol check
  }
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  let user = null;
  try {
    user = getSession(request);
  } catch {
    user = null;
  }
  return NextResponse.json({
    user,
    available_demo_users: Object.values(DEMO_USERS),
  });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!isPlainObject(body)) {
    return NextResponse.json(
      { error: "Request body must be a JSON object." },
      { status: 400 }
    );
  }

  if (typeof body.user_id !== "string" || body.user_id.trim().length === 0) {
    return NextResponse.json(
      {
        error: `Missing or invalid user_id. Provide one of: ${Object.keys(DEMO_USERS).join(", ")}`,
      },
      { status: 400 }
    );
  }

  const userId = body.user_id.trim();
  const user = Object.prototype.hasOwnProperty.call(DEMO_USERS, userId)
    ? DEMO_USERS[userId]
    : undefined;
  if (!user) {
    return NextResponse.json(
      { error: `Unknown user_id "${userId}". Valid options: ${Object.keys(DEMO_USERS).join(", ")}` },
      { status: 400 }
    );
  }

  let token: string;
  try {
    token = createSessionToken(user);
  } catch {
    return NextResponse.json(
      { error: "Failed to create session." },
      { status: 500 }
    );
  }

  const response = NextResponse.json({ user });
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 12,
    secure: isHttpsRequest(request),
  });
  return response;
}

export async function DELETE(request: Request) {
  const response = NextResponse.json({ ok: true });
  const secure = request ? isHttpsRequest(request) : false;
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    expires: new Date(0),
    secure,
  });
  return response;
}
