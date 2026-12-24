import { NextResponse } from "next/server";
import { getDataset, saveCatalog, saveGuide, saveTimetable } from "@/lib/db.ts";
import {
  detectCsvKind,
  parseCatalogCsv,
  parseCsvRows,
  parseTimetableCsv,
  ValidationError,
} from "@/lib/csv-parser.ts";
import { getActiveGuide, parseGuideMarkdown, setActiveGuide } from "@/lib/guide.ts";
import { assertAdmin, AuthorizationError, getSession } from "@/lib/auth.ts";
import type { GuideArticle } from "@/lib/types.ts";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_TARGETS = new Set(["catalog", "timetable", "guide", "auto"]);
const GUIDE_EXTENSIONS = [".md", ".markdown", ".txt"];

const CSV_MIME_TYPES = new Set([
  "",
  "text/csv",
  "text/plain",
  "text/x-csv",
  "application/csv",
  "application/vnd.ms-excel",
  "application/octet-stream",
]);

const GUIDE_MIME_TYPES = new Set([
  "",
  "text/markdown",
  "text/x-markdown",
  "text/md",
  "text/plain",
  "application/octet-stream",
]);

function hasAnyExtension(lowerName: string, extensions: string[]): boolean {
  return extensions.some((ext) => lowerName.endsWith(ext));
}

function normalizeMime(raw: string | undefined): string {
  if (!raw) return "";
  return raw.split(";")[0].trim().toLowerCase();
}

function isAllowedMime(raw: string | undefined, allowed: Set<string>): boolean {
  return allowed.has(normalizeMime(raw));
}

function isMeaningfulArticle(article: unknown): article is GuideArticle {
  if (!article || typeof article !== "object" || Array.isArray(article)) return false;
  const record = article as Record<string, unknown>;
  return (
    typeof record.article_no === "number" &&
    Number.isFinite(record.article_no) &&
    typeof record.title === "string" &&
    record.title.trim().length > 0 &&
    typeof record.text === "string" &&
    record.text.trim().length > 0
  );
}

function hasGuideStructure(content: string): boolean {
  return /(?:^|\n)\s*(?:#{1,6}\s+\S|(?:[-*]\s+)?\*{0,2}\s*(?:article|المادة|الماده|مادة|ماده)\s*[(\[]?\s*[0-9٠-٩]+)/i.test(
    content
  );
}

export async function POST(request: Request) {
  try {
    const session = getSession(request);
    assertAdmin(session);

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        {
          error:
            "Invalid upload request: expected multipart/form-data with field 'file'. / طلب رفع غير صالح: يجب إرسال ملف عبر الحقل 'file'.",
        },
        { status: 400 }
      );
    }

    const rawTarget = formData.get("target");
    let requestedTarget = "auto";
    if (typeof rawTarget === "string") {
      requestedTarget = rawTarget.trim().toLowerCase() || "auto";
    } else if (rawTarget !== null) {
      requestedTarget = "__invalid__";
    }

    if (!ALLOWED_TARGETS.has(requestedTarget)) {
      // Preserve existing dataset untouched on invalid target
      const existing = getDataset();
      return NextResponse.json(
        {
          error: `Unknown upload target "${requestedTarget}". Use catalog, timetable, guide, or auto.`,
          meta: existing.meta,
        },
        { status: 400 }
      );
    }

    const file = formData.get("file");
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

    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        {
          error:
            "Uploaded file is too large (maximum allowed size is 5 MB). / حجم الملف كبير جداً (الحد الأقصى المسموح 5 ميجابايت).",
        },
        { status: 413 }
      );
    }

    const fileName = typeof file.name === "string" && file.name.trim() ? file.name : "upload";
    const lowerName = fileName.trim().toLowerCase();
    const isGuideExt = hasAnyExtension(lowerName, GUIDE_EXTENSIONS);
    const isCsvExt = lowerName.endsWith(".csv");

    if (requestedTarget === "catalog" || requestedTarget === "timetable") {
      if (!isCsvExt) {
        return NextResponse.json(
          {
            error: `Unsupported file format "${fileName}" for ${requestedTarget}. ${requestedTarget} must be uploaded as a .csv file. / صيغة الملف غير مناسبة لهذا الحقل: يجب رفع ملف CSV.`,
          },
          { status: 400 }
        );
      }
      if (!isAllowedMime(file.type, CSV_MIME_TYPES)) {
        return NextResponse.json(
          {
            error: `Unsupported MIME type "${normalizeMime(file.type)}" for ${requestedTarget}. Please upload a CSV file. / نوع محتوى الملف غير مدعوم، يرجى رفع ملف CSV.`,
          },
          { status: 400 }
        );
      }
    } else if (requestedTarget === "guide") {
      if (!isGuideExt) {
        return NextResponse.json(
          {
            error: `Unsupported file format "${fileName}" for guide. Guide upload must be .md, .markdown, or .txt. / صيغة الملف غير مناسبة للدليل: يجب رفع ملف ‎.md أو ‎.markdown أو ‎.txt.`,
          },
          { status: 400 }
        );
      }
      if (!isAllowedMime(file.type, GUIDE_MIME_TYPES)) {
        return NextResponse.json(
          {
            error: `Unsupported MIME type "${normalizeMime(file.type)}" for guide. Please upload a Markdown or text file. / نوع محتوى الملف غير مدعوم للدليل، يرجى رفع ملف Markdown أو نصي.`,
          },
          { status: 400 }
        );
      }
    } else {
      // auto mode: classify strictly by extension
      if (!isCsvExt && !isGuideExt) {
        return NextResponse.json(
          {
            error: `Unsupported file format "${fileName}". Auto mode accepts .csv (catalog/timetable) or .md/.markdown/.txt (guide). / نوع الملف غير مدعوم: الوضع التلقائي يقبل ‎.csv أو ‎.md/.markdown/.txt.`,
          },
          { status: 400 }
        );
      }
      if (isGuideExt && !isAllowedMime(file.type, GUIDE_MIME_TYPES)) {
        return NextResponse.json(
          {
            error: `Unsupported MIME type "${normalizeMime(file.type)}" for guide. Please upload a Markdown or text file. / نوع محتوى الملف غير مدعوم للدليل، يرجى رفع ملف Markdown أو نصي.`,
          },
          { status: 400 }
        );
      }
      if (isCsvExt && !isAllowedMime(file.type, CSV_MIME_TYPES)) {
        return NextResponse.json(
          {
            error: `Unsupported MIME type "${normalizeMime(file.type)}" for CSV. Please upload a CSV file. / نوع محتوى الملف غير مدعوم، يرجى رفع ملف CSV.`,
          },
          { status: 400 }
        );
      }
    }

    let content: string;
    try {
      content = await file.text();
    } catch {
      return NextResponse.json(
        { error: "Could not read the uploaded file. / تعذرت قراءة الملف المرفوع." },
        { status: 400 }
      );
    }

    // Guide upload (explicit target or auto-detected markdown/text)
    if (requestedTarget === "guide" || (requestedTarget === "auto" && isGuideExt)) {
      const previousGuide = getActiveGuide();
      let parsedArticles: GuideArticle[];
      try {
        parsedArticles = parseGuideMarkdown(content);
      } catch (err) {
        setActiveGuide(previousGuide);
        throw err;
      }

      const validArticles = Array.isArray(parsedArticles)
        ? parsedArticles.filter(isMeaningfulArticle)
        : [];
      if (validArticles.length === 0 || !hasGuideStructure(content)) {
        setActiveGuide(previousGuide);
        return NextResponse.json(
          {
            error:
              "Guide file contains no readable articles or headings. / ملف الدليل لا يحتوي على مواد أو عناوين صالحة.",
          },
          { status: 400 }
        );
      }

      const articlesToSave =
        validArticles.length === parsedArticles.length ? parsedArticles : validArticles;

      let dataset;
      try {
        dataset = saveGuide(articlesToSave, content, fileName);
      } catch (err) {
        setActiveGuide(previousGuide);
        throw err;
      }
      return NextResponse.json({
        ok: true,
        target: "guide",
        count: articlesToSave.length,
        filename: fileName,
        meta: dataset.meta,
        message_ar: `تم تحميل دليل التسجيل بنجاح (${articlesToSave.length} مادة).`,
        message_en: `Registration guide uploaded successfully (${articlesToSave.length} articles).`,
      });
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
        catalog_filename: fileName,
        detected_layout: layout,
      });
      return NextResponse.json({
        ok: true,
        target: "catalog",
        count: courses.length,
        layout,
        filename: fileName,
        meta: dataset.meta,
        message_ar: `تم تحميل كتالوج المواد بنجاح (${courses.length} مادة).`,
        message_en: `Course catalog uploaded successfully (${courses.length} courses).`,
      });
    }

    if (target === "timetable") {
      const { sections, layout } = parseTimetableCsv(content);
      const dataset = saveTimetable(sections, {
        timetable_filename: fileName,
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
        filename: fileName,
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

    // Should be unreachable, but keep existing data untouched just in case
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
    return NextResponse.json(
      {
        error:
          "Upload failed due to an internal server error. / فشل الرفع بسبب خطأ داخلي في الخادم.",
      },
      { status: 500 }
    );
  }
}
