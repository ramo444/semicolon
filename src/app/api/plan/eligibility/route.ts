import { NextResponse } from "next/server";
import { assertOwnsStudent, AuthorizationError, getSession } from "@/lib/auth.ts";
import { getDataset, getPlan } from "@/lib/db.ts";
import { getPlanMeta } from "@/lib/plan/parser.ts";
import {
  computeEligibilityReport,
  simulateWhatIfEligibility,
} from "@/lib/plan/eligibility.ts";
import { VALID_GRADES } from "@/lib/plan/normalize.ts";
import type { Grade } from "@/lib/types.ts";

const VALID_GRADE_SET = new Set<string>(VALID_GRADES);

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

    // 403 Forbidden if student tries to access another student's eligibility
    assertOwnsStudent(session, targetStudentId);

    const plan = getPlan(targetStudentId);
    if (!plan) {
      return NextResponse.json(
        {
          error:
            "No study plan uploaded yet for this student. / لا توجد خطة دراسية مرفوعة لهذا الطالب بعد.",
        },
        { status: 404 }
      );
    }

    // 409 Conflict: MANDATORY — never use or return eligibility before confirmation!
    if (!plan.confirmed || plan.unresolved_questions.length > 0) {
      return NextResponse.json(
        {
          error:
            "Study plan is not confirmed yet. Answer all confirmation questions and press Confirm before checking eligibility. / لا يمكن عرض المواد المسموحة قبل تأكيد الخطة والإجابة على كل الأسئلة.",
          confirmed: plan.confirmed,
          unresolved_questions_count: plan.unresolved_questions.length,
        },
        { status: 409 }
      );
    }

    const dataset = getDataset();
    if (dataset.catalog.length === 0) {
      return NextResponse.json(
        {
          error:
            "No course catalog loaded yet. Please ask the Registration Admin to upload catalog.csv in /admin. / لا يوجد كتالوج مواد محمّل بعد.",
        },
        { status: 400 }
      );
    }

    const report = computeEligibilityReport(
      plan,
      dataset.catalog,
      dataset.sections,
      dataset.guide
    );

    return NextResponse.json(report);
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to compute eligibility." }, { status: 500 });
  }
}

/**
 * Bonus: Non-mutating "What if?" simulator.
 * Tests what happens to eligibility if selected course(s) receive a hypothetical grade (e.g. F / W / D / B).
 */
export async function POST(request: Request) {
  try {
    const session = getSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Authentication required. / يرجى تسجيل الدخول أولاً." },
        { status: 401 }
      );
    }

    const body = (await request.json()) as {
      student_id?: string;
      overrides?: Record<string, string>;
    };

    const targetStudentId =
      body.student_id?.trim() || (session.role === "student" ? session.id : "s1001");

    assertOwnsStudent(session, targetStudentId);

    const plan = getPlan(targetStudentId);
    if (!plan) {
      return NextResponse.json({ error: "No study plan found." }, { status: 404 });
    }
    if (!plan.confirmed || plan.unresolved_questions.length > 0) {
      return NextResponse.json(
        { error: "Plan must be confirmed before running What-If simulation." },
        { status: 409 }
      );
    }

    const rawOverrides = body.overrides && typeof body.overrides === "object" ? body.overrides : {};
    const validOverrides: Record<string, Grade> = {};
    for (const [code, grade] of Object.entries(rawOverrides)) {
      const g = String(grade).toUpperCase();
      if (!VALID_GRADE_SET.has(g)) {
        return NextResponse.json({ error: `Invalid hypothetical grade "${grade}" for ${code}.` }, { status: 400 });
      }
      validOverrides[code] = g as Grade;
    }

    const dataset = getDataset();
    const sim = simulateWhatIfEligibility(
      plan,
      validOverrides,
      dataset.catalog,
      dataset.sections,
      dataset.guide,
      getPlanMeta(targetStudentId)?.credit_overrides ?? {}
    );

    return NextResponse.json(sim);
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to run What-If simulation." }, { status: 500 });
  }
}
