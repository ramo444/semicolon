import { NextResponse } from "next/server";
import { assertOwnsStudent, AuthorizationError, getSession } from "@/lib/auth.ts";
import { getDataset, getPlan, savePlan } from "@/lib/db.ts";
import { calculateGpaAndCredits } from "@/lib/plan/gpa.ts";
import { normalizeCourseCode, VALID_GRADES } from "@/lib/plan/normalize.ts";
import { getPlanMeta, savePlanMeta } from "@/lib/plan/parser.ts";
import type { Grade, PlanState, StudentCourseRecord } from "@/lib/types.ts";

interface ConfirmPayload {
  student_id?: string;
  courses?: Array<{
    code?: string;
    name_raw?: string;
    grade?: string;
    term?: string;
    unclear?: boolean;
  }>;
  answers?: Record<string, string>;
  advisor_approved?: boolean;
  completed_buckets?: Record<string, boolean>;
  required_credits?: number;
}

const VALID_GRADE_SET = new Set<string>(VALID_GRADES);

export async function POST(request: Request) {
  try {
    const session = getSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Authentication required. / يرجى تسجيل الدخول أولاً." },
        { status: 401 }
      );
    }

    const body = (await request.json()) as ConfirmPayload;
    const targetStudentId =
      body.student_id?.trim() || (session.role === "student" ? session.id : "s1001");

    // Server-side ownership check (403 if student accesses another student)
    assertOwnsStudent(session, targetStudentId);

    const existingPlan = getPlan(targetStudentId);
    const existingMeta = getPlanMeta(targetStudentId);
    const dataset = getDataset();

    if (!Array.isArray(body.courses) || body.courses.length === 0) {
      return NextResponse.json(
        {
          error:
            "At least one course is required to confirm your study plan. / يجب إدخال مادة واحدة على الأقل قبل التأكيد.",
        },
        { status: 400 }
      );
    }

    const answers = body.answers && typeof body.answers === "object" ? body.answers : {};

    // Check that every unresolved question from the uploaded plan has an explicit non-empty answer
    const remainingQuestions = (existingPlan?.unresolved_questions ?? []).filter((q) => {
      const ans = answers[q.id];
      return typeof ans !== "string" || ans.trim().length === 0;
    });

    if (remainingQuestions.length > 0) {
      return NextResponse.json(
        {
          error:
            "Please answer all confirmation questions before confirming your plan. / يرجى الإجابة على جميع أسئلة التأكيد قبل الحفظ.",
          remaining_questions: remainingQuestions,
        },
        { status: 400 }
      );
    }

    // Validate & sanitize courses strictly on server
    const validatedCourses: StudentCourseRecord[] = [];
    for (let i = 0; i < body.courses.length; i++) {
      const raw = body.courses[i];
      const code = normalizeCourseCode(String(raw.code ?? ""));
      const gradeStr = String(raw.grade ?? "").trim().toUpperCase();

      if (!code) {
        return NextResponse.json(
          { error: `Course row #${i + 1} is missing a course code. / رمز المادة مفقود في الصف ${i + 1}.` },
          { status: 400 }
        );
      }

      if (raw.unclear || !VALID_GRADE_SET.has(gradeStr)) {
        return NextResponse.json(
          {
            error: `Course ${code} still has an unclear or invalid grade ("${gradeStr || "empty"}"). Please choose a valid grade before confirming. / علامة المادة ${code} غير واضحة أو غير صالحة.`,
          },
          { status: 400 }
        );
      }

      validatedCourses.push({
        code,
        name_raw: raw.name_raw ? String(raw.name_raw).trim() : undefined,
        grade: gradeStr as Grade,
        term: raw.term ? String(raw.term).trim() : undefined,
        counts_in_gpa:
          gradeStr !== "W" && gradeStr !== "I" && gradeStr !== "P" && gradeStr !== "IN_PROGRESS",
        unclear: false,
      });
    }

    // Server ALWAYS recalculates GPA and completed credits deterministically (never trusts client GPA!)
    // Credit hours for non-catalog rows come from the server-side parse metadata, never the request body.
    const calc = calculateGpaAndCredits(
      validatedCourses,
      dataset.catalog,
      existingMeta?.credit_overrides ?? {}
    );

    // Probation is derived deterministically from the recalculated GPA (never a stale client flag).
    const onProbation = calc.on_probation;

    const confirmedPlan: PlanState = {
      student_id: targetStudentId,
      confirmed: true,
      gpa: calc.gpa,
      completed_credits: calc.completed_credits,
      required_credits:
        existingPlan?.required_credits ??
        (typeof body.required_credits === "number" && body.required_credits > 0
          ? body.required_credits
          : undefined),
      on_probation: onProbation,
      advisor_approved: Boolean(body.advisor_approved),
      completed_buckets:
        body.completed_buckets && typeof body.completed_buckets === "object"
          ? body.completed_buckets
          : existingPlan?.completed_buckets,
      courses: calc.courses,
      unresolved_questions: [],
    };

    const saved = savePlan(confirmedPlan);

    // Refresh sidecar metadata stats after confirmation
    if (existingMeta) {
      savePlanMeta({
        ...existingMeta,
        in_progress_credits: calc.in_progress_credits,
        attempted_gpa_credits: calc.attempted_gpa_credits,
      });
    }

    return NextResponse.json({
      ok: true,
      plan: saved,
      calculated: {
        gpa: calc.gpa,
        completed_credits: calc.completed_credits,
        attempted_gpa_credits: calc.attempted_gpa_credits,
        in_progress_credits: calc.in_progress_credits,
        quality_points: calc.quality_points,
        on_probation: onProbation,
        unknown_credit_courses: calc.unknown_credit_courses,
        bucket_credits: calc.bucket_credits,
      },
      message_ar: `تم تأكيد الخطة الدراسية بنجاح (المعدل: ${calc.gpa.toFixed(2)}، الساعات المنجزة: ${calc.completed_credits}).`,
      message_en: `Study plan confirmed (GPA: ${calc.gpa.toFixed(2)}, completed credits: ${calc.completed_credits}).`,
    });
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to confirm study plan.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
