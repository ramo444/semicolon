import { NextResponse } from "next/server";
import { clearDatasetPart, getDataset } from "@/lib/db.ts";
import { searchGuide } from "@/lib/guide.ts";
import { assertAdmin, AuthorizationError, getSession } from "@/lib/auth.ts";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const query = searchParams.get("q");
    const dataset = getDataset();

    if (query && query.trim().length > 0) {
      const hits = searchGuide(dataset.guide, query, 5);
      return NextResponse.json({
        query,
        hits,
        meta: dataset.meta,
      });
    }

    return NextResponse.json({
      catalog: dataset.catalog,
      sections: dataset.sections,
      guide: dataset.guide,
      meta: dataset.meta,
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to load dataset." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const session = getSession(request);
    assertAdmin(session);

    const { searchParams } = new URL(request.url);
    const part = searchParams.get("part");
    if (part !== "catalog" && part !== "timetable" && part !== "guide") {
      return NextResponse.json(
        { error: "Specify ?part=catalog|timetable|guide" },
        { status: 400 }
      );
    }

    const updated = clearDatasetPart(part);
    return NextResponse.json({ ok: true, part, meta: updated.meta });
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to clear dataset part." }, { status: 500 });
  }
}
