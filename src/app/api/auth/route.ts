import { NextResponse } from "next/server";
import {
  createSessionToken,
  DEMO_USERS,
  getSession,
  SESSION_COOKIE_NAME,
} from "@/lib/auth.ts";

export async function GET(request: Request) {
  const user = getSession(request);
  return NextResponse.json({
    user,
    available_demo_users: Object.values(DEMO_USERS),
  });
}

export async function POST(request: Request) {
  let body: { user_id?: string };
  try {
    body = (await request.json()) as { user_id?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const userId = (body.user_id || "").trim();
  const user = DEMO_USERS[userId];
  if (!user) {
    return NextResponse.json(
      { error: `Unknown user_id "${userId}". Valid options: ${Object.keys(DEMO_USERS).join(", ")}` },
      { status: 400 }
    );
  }

  const token = createSessionToken(user);
  const response = NextResponse.json({ user });
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 12,
  });
  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.delete(SESSION_COOKIE_NAME);
  return response;
}
