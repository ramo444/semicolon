import { NextResponse } from "next/server";
import { getDataset } from "@/lib/db";
import { answerGuideQuestion } from "@/lib/advisor/qa";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { question?: string } | null;
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question) return NextResponse.json({ error: "question is required" }, { status: 400 });
  return NextResponse.json(answerGuideQuestion(question, getDataset().guide));
}
