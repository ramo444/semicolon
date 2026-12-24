import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDataset, getPlan, saveScheduleSet } from "@/lib/db";
import { assertOwnsStudent, AuthorizationError, getSession } from "@/lib/auth";
import { getQuoteForArticle } from "@/lib/guide";
import { parseIntent } from "@/lib/advisor/intent";
import { MOCK_PLAN, solveSchedules } from "@/lib/advisor/solver";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { student_id?: string; prompt_text?: string } | null;
  if (!body?.student_id || typeof body.prompt_text !== "string") {
    return NextResponse.json({ error: "student_id and prompt_text are required" }, { status: 400 });
  }
  try {
    const session = getSession(request);
    assertOwnsStudent(session, body.student_id);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }

  const dataset = getDataset();
  const understood = parseIntent(body.prompt_text, dataset.guide);
  if (understood.blocked_injection) {
    return NextResponse.json({
      schedule_set_id: "",
      understood,
      schedules: [],
      refusal: {
        message_ar: understood.blocked_injection.message_ar,
        message_en: understood.blocked_injection.message_en,
        source: understood.blocked_injection.quotes[0],
      },
    });
  }

  const target = understood.conditions.target_credits;
  if (target !== null && target > 21) {
    return NextResponse.json({
      schedule_set_id: "",
      understood,
      schedules: [],
      refusal: {
        message_ar: "طلبك يتجاوز الحد الأعلى للتسجيل الذي يسمح به دليل التسجيل.",
        message_en: "Your request exceeds the maximum registration load allowed by the guide.",
        source: getQuoteForArticle(dataset.guide, 5) ?? getQuoteForArticle(dataset.guide, 3),
      },
    });
  }

  const plan = getPlan(body.student_id) ?? { ...MOCK_PLAN, student_id: body.student_id };
  if (!plan.confirmed) {
    return NextResponse.json({ error: "The student plan must be confirmed before building a schedule." }, { status: 409 });
  }

  const schedules = solveSchedules(understood, plan, dataset);
  const scheduleSetId = randomUUID();
  const payload = { schedule_set_id: scheduleSetId, understood, schedules };
  saveScheduleSet({
    id: scheduleSetId,
    student_id: body.student_id,
    created_at: new Date(0).toISOString(),
    prompt_text: body.prompt_text,
    payload,
  });
  return NextResponse.json(payload);
}
