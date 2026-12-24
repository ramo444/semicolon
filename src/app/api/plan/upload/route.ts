import { NextResponse } from "next/server";
import { assertOwnsStudent, AuthorizationError, getSession } from "@/lib/auth.ts";
import { getDataset, savePlan } from "@/lib/db.ts";
import { parseStudyPlan, savePlanMeta } from "@/lib/plan/parser.ts";

const PDF_MIME_TYPES = new Set([
  "application/pdf",
  "application/x-pdf",
  "application/acrobat",
  "applications/vnd.pdf",
  "text/pdf",
  "text/x-pdf",
]);

const PDF_ONLY_ERROR =
  "Only PDF files are accepted. Please upload your study plan as a .pdf file. / يُقبل فقط ملفات PDF — يرجى رفع الخطة الدراسية بصيغة .pdf.";

function isPdfUpload(file: File, buffer: Buffer): boolean {
  const name = (file.name || "").trim().toLowerCase();
  if (!name.endsWith(".pdf")) return false;
  const mime = (file.type || "").toLowerCase().split(";")[0].trim();
  const mimeAllowed =
    mime === "" || mime === "application/octet-stream" || PDF_MIME_TYPES.has(mime);
  if (!mimeAllowed) return false;
  // Verify the real file signature (not just the extension / MIME header)
  return buffer.subarray(0, 1024).toString("latin1").includes("%PDF-");
}

export async function POST(request: Request) {
  try {
    const session = getSession(request);
    if (!session) {
      return NextResponse.json(
        {
          error:
            "Authentication required. Please sign in as a student (e.g. s1001) first. / يرجى تسجيل الدخول أولاً.",
        },
        { status: 401 }
      );
    }

    const contentType = request.headers.get("content-type") || "";
    let file: File | null = null;
    let rawText = "";
    let requestedStudentId = "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const f = formData.get("file");
      if (f instanceof File && f.size > 0) {
        file = f;
      }
      rawText = String(formData.get("raw_text") ?? "").trim();
      requestedStudentId = String(formData.get("student_id") ?? "").trim();
    } else if (contentType.includes("application/json")) {
      const body = (await request.json()) as { raw_text?: string; student_id?: string; filename?: string };
      rawText = String(body.raw_text ?? "").trim();
      requestedStudentId = String(body.student_id ?? "").trim();
    } else {
      return NextResponse.json(
        { error: "Expected multipart/form-data with 'file' or JSON with 'raw_text'." },
        { status: 400 }
      );
    }

    const targetStudentId =
      requestedStudentId || (session.role === "student" ? session.id : "s1001");

    // Enforce server-side ownership (403 if student tries uploading for another student)
    assertOwnsStudent(session, targetStudentId);

    if (!file && !rawText) {
      return NextResponse.json(
        {
          error:
            "Please attach a PDF study plan under 'file' or provide 'raw_text'. / يرجى إرفاق ملف الخطة الدراسية بصيغة PDF أو لصق النص.",
        },
        { status: 400 }
      );
    }

    // Limit file size to 10MB
    if (file && file.size > 10 * 1024 * 1024) {
      return NextResponse.json(
        { error: "File exceeds 10MB limit. / حجم الملف يتجاوز الحد المسموح (10 ميجابايت)." },
        { status: 400 }
      );
    }

    const buffer = file ? Buffer.from(await file.arrayBuffer()) : undefined;

    // Study-plan uploads accept PDF files only (enforced server-side)
    if (file && buffer && !isPdfUpload(file, buffer)) {
      return NextResponse.json({ error: PDF_ONLY_ERROR }, { status: 400 });
    }

    const dataset = getDataset();
    const filename = file ? file.name : "pasted-plan.txt";

    const parsed = parseStudyPlan({
      studentId: targetStudentId,
      catalog: dataset.catalog,
      fileName: filename,
      mimeType: file?.type ?? "text/plain",
      buffer,
      rawText: rawText || undefined,
    });

    // Save plan with confirmed: false (MANDATORY: never usable until student confirms)
    const savedPlan = savePlan({
      ...parsed.plan,
      confirmed: false,
    });

    const meta = {
      student_id: targetStudentId,
      filename,
      uploaded_at: new Date().toISOString(),
      metadata: parsed.metadata,
      printed_comparison: parsed.printed_comparison,
      redactions: parsed.redactions,
      pii_check_passed: parsed.pii_check_passed,
      last_llm_payload: parsed.last_llm_payload,
      injection_warnings: parsed.injection_warnings,
      notes_ar: parsed.notes_ar,
      notes_en: parsed.notes_en,
      in_progress_credits: parsed.calculation.in_progress_credits,
      attempted_gpa_credits: parsed.calculation.attempted_gpa_credits,
    };
    savePlanMeta(meta);

    return NextResponse.json({
      ok: true,
      plan: savedPlan,
      meta,
      calculation: {
        gpa: parsed.calculation.gpa,
        completed_credits: parsed.calculation.completed_credits,
        attempted_gpa_credits: parsed.calculation.attempted_gpa_credits,
        in_progress_credits: parsed.calculation.in_progress_credits,
        quality_points: parsed.calculation.quality_points,
        bucket_credits: parsed.calculation.bucket_credits,
      },
      printed_comparison: parsed.printed_comparison,
      redactions: parsed.redactions,
      pii_check_passed: parsed.pii_check_passed,
      last_llm_payload: parsed.last_llm_payload,
      injection_warnings: parsed.injection_warnings,
      notes_ar: parsed.notes_ar,
      notes_en: parsed.notes_en,
      catalog_loaded: dataset.catalog.length > 0,
    });
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to parse study plan.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
