import { NextResponse } from "next/server";
import { getDataset, saveCatalog, saveGuide, saveTimetable } from "@/lib/db.ts";
import {
  detectCsvKind,
  parseCatalogCsv,
  parseCsvRows,
  parseTimetableCsv,
  ValidationError,
} from "@/lib/csv-parser.ts";
import { parseGuideMarkdown } from "@/lib/guide.ts";
import { assertAdmin, AuthorizationError, getSession } from "@/lib/auth.ts";

export async function POST(request: Request) {
  try {
    const session = getSession(request);
    assertAdmin(session);

    const formData = await request.formData();
    const file = formData.get("file");
    const requestedTarget = String(formData.get("target") || "auto").toLowerCase();

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Please attach a CSV or Markdown file under field 'file'. / يرجى إرفاق ملف CSV أو Markdown." },
        { status: 400 }
      );
    }

    if (file.size === 0) {
      return NextResponse.json(
        { error: "Uploaded file is empty. / الملف المرفوع فارغ." },
        { status: 400 }
      );
    }

    const content = await file.text();
    const lowerName = file.name.toLowerCase();

    // Auto-detect guide if markdown or requested target is guide
    if (requestedTarget === "guide" || (requestedTarget === "auto" && (lowerName.endsWith(".md") || lowerName.endsWith(".txt")))) {
      const articles = parseGuideMarkdown(content);
      if (articles.length === 0) {
        return NextResponse.json(
          {
            error:
              "Guide file contains no readable articles or headings. / ملف الدليل لا يحتوي على مواد أو عناوين صالحة.",
          },
          { status: 400 }
        );
      }
      const dataset = saveGuide(articles, content, file.name);
      return NextResponse.json({
        ok: true,
        target: "guide",
        count: articles.length,
        filename: file.name,
        meta: dataset.meta,
        message_ar: `تم تحميل دليل التسجيل بنجاح (${articles.length} مادة).`,
        message_en: `Registration guide uploaded successfully (${articles.length} articles).`,
      });
    }

    // Reject non-CSV when catalog/timetable is expected
    if (lowerName.endsWith(".md") || lowerName.endsWith(".pdf") || lowerName.endsWith(".png") || lowerName.endsWith(".jpg")) {
      return NextResponse.json(
        {
          error: `Unsupported file format "${file.name}" for ${requestedTarget}. Please upload a valid CSV file. / صيغة الملف غير مناسبة لهذا الحقل، يرجى رفع ملف CSV.`,
        },
        { status: 400 }
      );
    }

    let target = requestedTarget;
    if (target === "auto") {
      const { headers } = parseCsvRows(content);
      const detected = detectCsvKind(headers);
      if (detected === "unknown") {
        return NextResponse.json(
          {
            error:
              "Could not recognize CSV schema as either catalog or timetable. / تعذر التعرف على نوع ملف CSV (كتالوج أم جدول شعب).",
            details: { headers_found: headers },
          },
          { status: 400 }
        );
      }
      target = detected;
    }

    if (target === "catalog") {
      const { courses, layout } = parseCatalogCsv(content);
      const dataset = saveCatalog(courses, {
        catalog_filename: file.name,
        detected_layout: layout,
      });
      return NextResponse.json({
        ok: true,
        target: "catalog",
        count: courses.length,
        layout,
        filename: file.name,
        meta: dataset.meta,
        message_ar: `تم تحميل كتالوج المواد بنجاح (${courses.length} مادة).`,
        message_en: `Course catalog uploaded successfully (${courses.length} courses).`,
      });
    }

    if (target === "timetable") {
      const { sections, layout } = parseTimetableCsv(content);
      const dataset = saveTimetable(sections, {
        timetable_filename: file.name,
        detected_layout: layout,
      });
      const noTimeCount = sections.filter((s) => s.start_min === null).length;
      const fullCount = sections.filter((s) => s.seats === 0).length;
      const unknownSeatsCount = sections.filter((s) => s.seats === null).length;
      return NextResponse.json({
        ok: true,
        target: "timetable",
        count: sections.length,
        layout,
        filename: file.name,
        stats: {
          no_time_sections: noTimeCount,
          full_sections: fullCount,
          unknown_seat_sections: unknownSeatsCount,
        },
        meta: dataset.meta,
        message_ar: `تم تحميل جدول الشعب بنجاح (${sections.length} شعبة، منها ${noTimeCount} بدون وقت).`,
        message_en: `Timetable uploaded successfully (${sections.length} sections, ${noTimeCount} without time).`,
      });
    }

    // Preserve existing dataset untouched on invalid target
    const existing = getDataset();
    return NextResponse.json(
      {
        error: `Unknown upload target "${requestedTarget}". Use catalog, timetable, guide, or auto.`,
        meta: existing.meta,
      },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof ValidationError) {
      return NextResponse.json(
        { error: err.message, details: err.details },
        { status: err.status }
      );
    }
    const message = err instanceof Error ? err.message : "Unexpected upload error.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
