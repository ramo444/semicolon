import { NextResponse } from "next/server";
import { getDataset } from "@/lib/db.ts";
import { validateSchedule } from "@/lib/rules.ts";
import type { PlanState, Section } from "@/lib/types.ts";

interface ValidateBody {
  section_ids?: string[];
  sections?: Section[];
  plan?: Partial<PlanState>;
  enforce_min_credits?: boolean;
  term?: string;
}

export async function POST(request: Request) {
  let body: ValidateBody;
  try {
    body = (await request.json()) as ValidateBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const dataset = getDataset();
  let selectedSections: Section[] = [];

  if (Array.isArray(body.sections) && body.sections.length > 0) {
    selectedSections = body.sections;
  } else if (Array.isArray(body.section_ids)) {
    const map = new Map(dataset.sections.map((s) => [s.id, s]));
    selectedSections = body.section_ids
      .map((id) => map.get(id))
      .filter((s): s is Section => Boolean(s));
  }

  const plan: PlanState = {
    student_id: body.plan?.student_id || "tester",
    confirmed: true,
    gpa: typeof body.plan?.gpa === "number" ? body.plan.gpa : 2.87,
    completed_credits:
      typeof body.plan?.completed_credits === "number" ? body.plan.completed_credits : 50,
    required_credits:
      typeof body.plan?.required_credits === "number" ? body.plan.required_credits : undefined,
    on_probation: Boolean(body.plan?.on_probation),
    advisor_approved: Boolean(body.plan?.advisor_approved),
    is_graduating: Boolean(body.plan?.is_graduating),
    courses: Array.isArray(body.plan?.courses) ? body.plan.courses : [],
    unresolved_questions: [],
  };

  const result = validateSchedule(
    selectedSections,
    plan,
    dataset.catalog,
    dataset.guide,
    { enforceMinCredits: body.enforce_min_credits ?? true, term: body.term }
  );

  return NextResponse.json(result);
}
