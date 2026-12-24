import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDataset, getPlan, saveScheduleSet } from "@/lib/db";
import { assertOwnsStudent, AuthorizationError, getSession } from "@/lib/auth";
import { getQuoteForArticle } from "@/lib/guide";
import { isStudentOnProbation } from "@/lib/rules";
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
    return NextResponse.json(
      {
        error:
          "The student plan must be confirmed before building a schedule. / يجب تأكيد الخطة الدراسية أولاً قبل بناء الجدول — افتح /plan وأكّد المواد.",
      },
      { status: 409 }
    );
  }

  const onProbation = isStudentOnProbation(plan);
  if (target !== null && target < 12 && !plan.is_graduating) {
    return NextResponse.json({
      schedule_set_id: "",
      understood,
      schedules: [],
      refusal: {
        message_ar: `طلبك (${target} ساعة) أقل من الحد الأدنى للعبء الدراسي في الفصل الرئيسي (12 ساعة معتمدة).`,
        message_en: `Your request (${target} credits) is below the regular-term minimum load of 12 credit hours.`,
        source: getQuoteForArticle(dataset.guide, 3) ?? undefined,
      },
    });
  }
  if (target !== null && onProbation && target > 12) {
    return NextResponse.json({
      schedule_set_id: "",
      understood,
      schedules: [],
      refusal: {
        message_ar: "الطالب تحت الإنذار الأكاديمي، والحد الأعلى المسموح هو 12 ساعة معتمدة.",
        message_en: "The student is on academic probation; the maximum allowed load is 12 credit hours.",
        source: getQuoteForArticle(dataset.guide, 5) ?? getQuoteForArticle(dataset.guide, 4) ?? undefined,
      },
    });
  }
  if (target !== null && !onProbation && target > 18 && !(plan.gpa >= 3.0 && plan.advisor_approved)) {
    return NextResponse.json({
      schedule_set_id: "",
      understood,
      schedules: [],
      refusal: {
        message_ar: `لا يمكن تسجيل ${target} ساعة: التحميل فوق 18 وحتى 21 ساعة يتطلب معدلاً تراكمياً 3.0 أو أعلى وموافقة المرشد الأكاديمي (المعدل الحالي: ${plan.gpa}، الموافقة: ${plan.advisor_approved ? "نعم" : "لا"}).`,
        message_en: `Cannot register ${target} credits: loads above 18 up to 21 require a GPA of 3.0 or higher and advisor approval (current GPA: ${plan.gpa}, approved: ${plan.advisor_approved ? "yes" : "no"}).`,
        source: getQuoteForArticle(dataset.guide, 4) ?? undefined,
      },
    });
  }

  const schedules = solveSchedules(understood, plan, dataset);
  if (schedules.length === 0) {
    return NextResponse.json({
      schedule_set_id: "",
      understood,
      schedules: [],
      refusal: {
        message_ar:
          "لم أتمكن من بناء جدول يحقق جميع شروطك الإلزامية ضمن المواد المسموحة والشعب المتاحة. جرّب تخفيف الشروط (مثل الساعات أو أوقات المنع أو الأيام الممنوعة) أو راجع المواد المسموحة في /plan.",
        message_en:
          "I could not build a schedule that satisfies all of your mandatory conditions with the eligible courses and available sections. Try relaxing a condition (credits, blocked times, or blocked days) or review eligible courses in /plan.",
        source: getQuoteForArticle(dataset.guide, 8, ["المواد المطروحة", "offered"]) ?? undefined,
      },
    });
  }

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
