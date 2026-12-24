import { NextResponse } from "next/server";
import { getDataset } from "@/lib/db";
import { parseIntent } from "@/lib/advisor/intent";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { prompt_text?: string } | null;
  const prompt = typeof body?.prompt_text === "string" ? body.prompt_text.trim() : "";
  if (!prompt) {
    return NextResponse.json({ error: "prompt_text is required" }, { status: 400 });
  }
  const { guide } = getDataset();
  return NextResponse.json(parseIntent(prompt, guide));
}
