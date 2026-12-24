import { NextResponse } from "next/server";
import { getScheduleSet } from "@/lib/db";
import { assertOwnsStudent, AuthorizationError, getSession } from "@/lib/auth";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const record = getScheduleSet(id);
  if (!record) return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
  try {
    assertOwnsStudent(getSession(request), record.student_id);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
  return NextResponse.json(record.payload);
}
