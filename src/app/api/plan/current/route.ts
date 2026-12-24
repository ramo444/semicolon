import { NextResponse } from "next/server";
import { assertOwnsStudent, AuthorizationError, getSession } from "@/lib/auth.ts";
import { getPlan } from "@/lib/db.ts";
import { getPlanMeta } from "@/lib/plan/parser.ts";
import { getLastLLMPayload } from "@/lib/plan/pii-redact.ts";

export async function GET(request: Request) {
  try {
    const session = getSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Authentication required. / يرجى تسجيل الدخول أولاً." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const requestedStudentId = searchParams.get("student_id")?.trim() || "";
    const targetStudentId =
      requestedStudentId || (session.role === "student" ? session.id : "s1001");

    // Server-side ownership check (403 Forbidden if student tries viewing another student's plan)
    assertOwnsStudent(session, targetStudentId);

    const plan = getPlan(targetStudentId);
    const meta = getPlanMeta(targetStudentId);
    const lastPayload = meta?.last_llm_payload ?? getLastLLMPayload();

    return NextResponse.json({
      student_id: targetStudentId,
      plan,
      meta,
      last_llm_payload: lastPayload,
    });
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load current study plan." }, { status: 500 });
  }
}
