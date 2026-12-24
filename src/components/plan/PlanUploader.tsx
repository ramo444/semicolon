"use client";

import { useRef, useState } from "react";
import {
  AlertTriangle,
  Eye,
  EyeOff,
  FileText,
  Lock,
  ShieldCheck,
  UploadCloud,
} from "lucide-react";
import type { OutboundLLMPayloadRecord, RedactionItem } from "@/lib/plan/pii-redact";
import styles from "@/app/plan/plan.module.css";

interface PlanUploaderProps {
  studentId: string;
  disabled?: boolean;
  onUploaded: (response: unknown) => void;
  redactions?: RedactionItem[];
  piiCheckPassed?: boolean;
  lastPayload?: OutboundLLMPayloadRecord | null;
  injectionWarnings?: string[];
}

export function PlanUploader({
  studentId,
  disabled = false,
  onUploaded,
  redactions = [],
  piiCheckPassed,
  lastPayload,
  injectionWarnings = [],
}: PlanUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPaste, setShowPaste] = useState(false);
  const [rawText, setRawText] = useState("");
  const [showPayload, setShowPayload] = useState(false);

  async function uploadFile(file: File) {
    setError(null);
    // Only PDF study plans are accepted
    const lower = file.name.toLowerCase();
    const mime = (file.type || "").toLowerCase();
    const looksLikePdf =
      lower.endsWith(".pdf") &&
      (mime === "" || mime === "application/pdf" || mime === "application/x-pdf" || mime === "application/octet-stream");
    if (!looksLikePdf) {
      setError(
        "Only PDF files are accepted. Please choose a .pdf file. / يُقبل فقط ملفات PDF — يرجى اختيار ملف بصيغة .pdf."
      );
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("student_id", studentId);

      const res = await fetch("/api/plan/upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Upload failed.");
        return;
      }
      onUploaded(data);
    } catch {
      setError("Network error while uploading study plan.");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function uploadPastedText() {
    if (!rawText.trim()) {
      setError("Please paste study plan text first. / يرجى لصق نص الخطة أولاً.");
      return;
    }
    setError(null);
    setUploading(true);
    try {
      const res = await fetch("/api/plan/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          student_id: studentId,
          raw_text: rawText,
          filename: "pasted-plan.txt",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to parse pasted text.");
        return;
      }
      onUploaded(data);
    } catch {
      setError("Network error while parsing pasted text.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className={styles.card} id="plan-uploader-section">
      <div className={styles.cardHeader}>
        <div>
          <h2 className={styles.cardTitle}>
            <UploadCloud size={20} color="#0f5c5c" />
            1. Upload Study Plan · رفع الخطة الدراسية
          </h2>
          <p className={styles.cardSubtitle}>
            PDF only (.pdf) — supports <span className="mono">plans/</span>, Arabic dual-column{" "}
            <span className="mono">report-sample/</span> (أ/ب/ج، تدرس، أرقام عربية), and Chromium-printed plans.
            Student name &amp; university ID are stripped before any AI call.
          </p>
        </div>
        <span className="badge badge-accent">
          <Lock size={12} /> PII Firewall Active
        </span>
      </div>

      {error && (
        <div className={`${styles.banner} ${styles.bannerError}`} role="alert">
          <span>{error}</span>
        </div>
      )}

      {injectionWarnings.length > 0 && (
        <div className={`${styles.banner} ${styles.bannerWarn}`} id="injection-warning-banner">
          <div>
            <strong>
              <AlertTriangle size={14} style={{ verticalAlign: "-2px", marginRight: 6 }} />
              Prompt Injection Blocked · تم صد محاولة حقن أوامر ({injectionWarnings.length})
            </strong>
            <div style={{ fontSize: 12.5, marginTop: 4 }}>
              Document content is treated strictly as untrusted <strong>DATA</strong>. Ignored line(s):{" "}
              <span className="mono">{injectionWarnings.join(" | ")}</span>
            </div>
          </div>
        </div>
      )}

      <div
        className={`${styles.dropzone} ${dragging ? styles.dropzoneActive : ""}`}
        onClick={() => !disabled && !uploading && inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (disabled || uploading) return;
          const file = e.dataTransfer.files?.[0];
          if (file) uploadFile(file);
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (!disabled && !uploading) inputRef.current?.click();
          }
        }}
        id="plan-dropzone"
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,application/pdf"
          style={{ display: "none" }}
          disabled={disabled || uploading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) uploadFile(file);
          }}
          id="plan-file-input"
        />
        <UploadCloud size={30} color={disabled ? "#768092" : "#0f5c5c"} />
        <div className={styles.dropzoneTitle}>
          {uploading
            ? "Parsing & stripping PII… / جاري التحليل ومسح البيانات الشخصية…"
            : "Drop study plan PDF here, or click to browse · أسقط ملف PDF هنا أو انقر للاختيار"}
        </div>
        <p className={styles.dropzoneHint}>
          Max 10MB · PDF only (.pdf) · Never confirmed automatically until you review
        </p>
      </div>

      <div className={styles.pasteBox}>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setShowPaste((v) => !v)}
          id="toggle-paste-plan"
        >
          <FileText size={15} />
          {showPaste ? "Hide Paste Text Input" : "Or Paste Study Plan Text (Demo / OCR fallback)"}
        </button>

        {showPaste && (
          <div style={{ marginTop: 12 }}>
            <textarea
              id="paste-plan-textarea"
              className={styles.textarea}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={`Student Name: Ahmad Ali\nID: 202210456\nGPA: 2.87\nCompleted Credits: 6\nCS101  Intro to Programming  3  B\nCS102  OOP  3  تدرس`}
              disabled={disabled || uploading}
            />
            <div style={{ marginTop: 10, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={uploadPastedText}
                disabled={disabled || uploading}
                id="parse-pasted-btn"
              >
                {uploading ? "Parsing…" : "Parse & Redact PII"}
              </button>
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Header name/ID lines above are redacted automatically before processing.
              </span>
            </div>
          </div>
        )}
      </div>

      {lastPayload && (
        <div className={styles.firewallBox} id="pii-firewall-proof">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <ShieldCheck size={17} color={piiCheckPassed !== false ? "#157347" : "#b42318"} />
              <strong style={{ fontSize: 13.5 }}>PII Redaction Proof · إثبات حماية الخصوصية</strong>
              {piiCheckPassed !== false ? (
                <span className="badge badge-ok">0 PII in Outbound Payload</span>
              ) : (
                <span className="badge badge-danger">Review Redaction Findings</span>
              )}
              {redactions.map((r) => (
                <span key={r.type} className="badge badge-neutral">
                  {r.label}: −{r.count}
                </span>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: "5px 10px", fontSize: 12 }}
              onClick={() => setShowPayload((v) => !v)}
              id="toggle-llm-payload-btn"
            >
              {showPayload ? <EyeOff size={13} /> : <Eye size={13} />}
              {showPayload ? "Hide Payload Log" : "Inspect Sanitized Payload"}
            </button>
          </div>
          {showPayload && (
            <pre className={styles.payloadPre} id="llm-payload-log">
              {JSON.stringify(lastPayload, null, 2)}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
