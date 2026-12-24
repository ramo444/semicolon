"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BookText,
  CheckCircle2,
  FileSpreadsheet,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";
import type {
  Course,
  DatasetMeta,
  GuideArticle,
  RuleResult,
  Section,
  SessionUser,
} from "@/lib/types";
import styles from "./admin.module.css";

interface DatasetResponse {
  catalog: Course[];
  sections: Section[];
  guide: GuideArticle[];
  meta: DatasetMeta;
}

interface UploadNotice {
  kind: "ok" | "error";
  message: string;
  details?: {
    target?: string;
    detected_as?: string;
    headers_found?: string[];
    expected_columns?: string[];
    row_errors?: string[];
  };
}

interface GuideSearchHit {
  article: GuideArticle;
  score: number;
  snippet: string;
}

function fmtMin(min: number | null): string {
  if (min === null) return "—";
  const hh = String(Math.floor(min / 60)).padStart(2, "0");
  const mm = String(min % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export default function AdminPage() {
  const [sessionUser, setSessionUser] = useState<SessionUser | null>(null);
  const [catalog, setCatalog] = useState<Course[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [guide, setGuide] = useState<GuideArticle[]>([]);
  const [meta, setMeta] = useState<DatasetMeta>({});
  const [activeTab, setActiveTab] = useState<"catalog" | "timetable" | "guide" | "tester">(
    "catalog"
  );
  const [uploading, setUploading] = useState<string | null>(null);
  const [notice, setNotice] = useState<UploadNotice | null>(null);

  // Guide search state
  const [guideQuery, setGuideQuery] = useState("");
  const [guideHits, setGuideHits] = useState<GuideSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  // R1-R9 Rule tester state
  const [selectedSectionIds, setSelectedSectionIds] = useState<string[]>([]);
  const [testerGpa, setTesterGpa] = useState("2.87");
  const [testerProbation, setTesterProbation] = useState(false);
  const [testerAdvisorApproved, setTesterAdvisorApproved] = useState(false);
  const [testerEnforceMin, setTesterEnforceMin] = useState(true);
  const [testerPassedRaw, setTesterPassedRaw] = useState("");
  const [testerResult, setTesterResult] = useState<RuleResult | null>(null);
  const [validating, setValidating] = useState(false);

  const loadSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth", { cache: "no-store" });
      const data = (await res.json()) as { user: SessionUser | null };
      setSessionUser(data.user);
    } catch {
      setSessionUser(null);
    }
  }, []);

  const loadDataset = useCallback(async () => {
    const res = await fetch("/api/admin/dataset", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as DatasetResponse;
    setCatalog(data.catalog);
    setSections(data.sections);
    setGuide(data.guide);
    setMeta(data.meta);
  }, []);

  useEffect(() => {
    loadSession();
    loadDataset();
    const handler = () => loadSession();
    window.addEventListener("sra-session-changed", handler);
    return () => window.removeEventListener("sra-session-changed", handler);
  }, [loadSession, loadDataset]);

  async function handleFileUpload(
    target: "catalog" | "timetable" | "guide",
    file: File | null
  ) {
    if (!file) return;
    setUploading(target);
    setNotice(null);
    try {
      const formData = new FormData();
      formData.append("target", target);
      formData.append("file", file);

      const res = await fetch("/api/admin/upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setNotice({
          kind: "error",
          message: data.error || `Upload failed (${res.status}).`,
          details: data.details,
        });
        return;
      }
      setNotice({
        kind: "ok",
        message: `${data.message_ar} · ${data.message_en}`,
      });
      await loadDataset();
      setActiveTab(target);
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Network error while uploading.",
      });
    } finally {
      setUploading(null);
    }
  }

  async function handleClear(part: "catalog" | "timetable" | "guide") {
    setNotice(null);
    const res = await fetch(`/api/admin/dataset?part=${part}`, { method: "DELETE" });
    const data = await res.json();
    if (!res.ok) {
      setNotice({ kind: "error", message: data.error || "Failed to clear data." });
      return;
    }
    setNotice({ kind: "ok", message: `Cleared ${part} dataset.` });
    await loadDataset();
  }

  async function handleGuideSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = guideQuery.trim();
    if (!q) {
      setGuideHits(null);
      return;
    }
    setSearching(true);
    try {
      const res = await fetch(`/api/admin/dataset?q=${encodeURIComponent(q)}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as { hits: GuideSearchHit[] };
      setGuideHits(data.hits ?? []);
    } finally {
      setSearching(false);
    }
  }

  function toggleSection(id: string) {
    setSelectedSectionIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleValidateSchedule() {
    setValidating(true);
    setTesterResult(null);
    try {
      // Parse simple "CS101:B, CS102:IN_PROGRESS" syntax
      const courses = testerPassedRaw
        .split(",")
        .map((chunk) => chunk.trim())
        .filter(Boolean)
        .map((chunk) => {
          const [codePart, gradePart] = chunk.split(":").map((s) => s.trim().toUpperCase());
          return {
            code: codePart,
            grade: gradePart || "B",
            counts_in_gpa: gradePart !== "IN_PROGRESS",
          };
        });

      const res = await fetch("/api/admin/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          section_ids: selectedSectionIds,
          enforce_min_credits: testerEnforceMin,
          plan: {
            gpa: Number(testerGpa) || 0,
            on_probation: testerProbation,
            advisor_approved: testerAdvisorApproved,
            courses,
          },
        }),
      });
      const data = (await res.json()) as RuleResult;
      setTesterResult(data);
    } finally {
      setValidating(false);
    }
  }

  const noTimeCount = sections.filter((s) => s.start_min === null).length;
  const fullCount = sections.filter((s) => s.seats === 0).length;

  return (
    <div className={`container ${styles.page}`}>
      <div className={styles.headerRow}>
        <div>
          <h1 className={styles.title}>Data &amp; Rules Console</h1>
          <p className={styles.subtitle}>
            رفع ملفات الكتالوج وجدول الشعب ودليل التسجيل مع تحقق صارم، واختبار محرك القواعد{" "}
            <span className="mono">R1–R9</span> الحتمي.
          </p>
        </div>

        <div className={styles.statsStrip}>
          <div className={styles.statBox}>
            <div className={styles.statValue}>{catalog.length}</div>
            <div className={styles.statLabel}>Courses</div>
          </div>
          <div className={styles.statBox}>
            <div className={styles.statValue}>{sections.length}</div>
            <div className={styles.statLabel}>Sections</div>
          </div>
          <div className={styles.statBox}>
            <div className={styles.statValue}>{noTimeCount}</div>
            <div className={styles.statLabel}>No-Time</div>
          </div>
          <div className={styles.statBox}>
            <div className={styles.statValue}>{guide.length}</div>
            <div className={styles.statLabel}>Guide Articles</div>
          </div>
        </div>
      </div>

      {sessionUser?.role !== "admin" && (
        <div className={`${styles.banner} ${styles.bannerWarn}`} role="alert">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <ShieldAlert size={18} />
            <span>
              <strong>Admin role required for uploads.</strong> Switch the Session selector in the
              top bar to <strong>Registration Admin (admin)</strong> to upload or clear files.
              (Non-admin requests are rejected server-side with <span className="mono">401/403</span>.)
            </span>
          </div>
        </div>
      )}

      {notice && (
        <div
          id="upload-notice"
          className={`${styles.banner} ${
            notice.kind === "ok" ? styles.bannerOk : styles.bannerError
          }`}
          role="status"
        >
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            {notice.kind === "ok" ? (
              <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            ) : (
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            )}
            <div>
              <div style={{ fontWeight: 600 }}>{notice.message}</div>
              {notice.details?.detected_as && (
                <div className={styles.bannerDetails}>
                  detected_as: {notice.details.detected_as} | target: {notice.details.target}
                </div>
              )}
              {notice.details?.headers_found && (
                <div className={styles.bannerDetails}>
                  found headers: [{notice.details.headers_found.join(", ")}]
                </div>
              )}
              {notice.details?.expected_columns && (
                <div className={styles.bannerDetails}>
                  expected columns: [{notice.details.expected_columns.join(", ")}]
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: "4px 10px", fontSize: 12 }}
            onClick={() => setNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Upload Cards */}
      <section className={styles.uploadGrid} aria-label="Dataset upload controls">
        <div className={`${styles.card} ${styles.uploadCard}`}>
          <div className={styles.uploadCardHead}>
            <div>
              <h2 className={styles.uploadCardTitle}>1. Course Catalog (CSV)</h2>
              <div className={styles.uploadCardMeta}>
                {meta.catalog_filename
                  ? `Loaded: ${meta.catalog_filename}`
                  : "Not uploaded yet (catalog.csv)"}
              </div>
            </div>
            <FileSpreadsheet size={20} color="#0f5c5c" />
          </div>
          <label className={styles.dropzone} htmlFor="upload-catalog-input">
            <input
              id="upload-catalog-input"
              className={styles.dropzoneInput}
              type="file"
              accept=".csv,text/csv"
              disabled={uploading === "catalog"}
              onChange={(e) => {
                handleFileUpload("catalog", e.target.files?.[0] ?? null);
                e.currentTarget.value = "";
              }}
            />
            <Upload size={18} color="#0f5c5c" />
            <span className={styles.dropzoneText}>
              {uploading === "catalog" ? "Validating CSV..." : "Click or drop catalog.csv"}
            </span>
            <span className={styles.dropzoneHint}>
              Rejects timetable CSVs automatically (400)
            </span>
          </label>
          {catalog.length > 0 && (
            <button
              type="button"
              id="clear-catalog-btn"
              className="btn btn-danger-ghost"
              style={{ alignSelf: "flex-end" }}
              onClick={() => handleClear("catalog")}
            >
              <Trash2 size={14} /> Clear
            </button>
          )}
        </div>

        <div className={`${styles.card} ${styles.uploadCard}`}>
          <div className={styles.uploadCardHead}>
            <div>
              <h2 className={styles.uploadCardTitle}>2. Term Timetable (CSV)</h2>
              <div className={styles.uploadCardMeta}>
                {meta.timetable_filename
                  ? `Loaded: ${meta.timetable_filename}`
                  : "Not uploaded yet (timetable_*.csv)"}
              </div>
            </div>
            <FileSpreadsheet size={20} color="#0f5c5c" />
          </div>
          <label className={styles.dropzone} htmlFor="upload-timetable-input">
            <input
              id="upload-timetable-input"
              className={styles.dropzoneInput}
              type="file"
              accept=".csv,text/csv"
              disabled={uploading === "timetable"}
              onChange={(e) => {
                handleFileUpload("timetable", e.target.files?.[0] ?? null);
                e.currentTarget.value = "";
              }}
            />
            <Upload size={18} color="#0f5c5c" />
            <span className={styles.dropzoneText}>
              {uploading === "timetable" ? "Validating CSV..." : "Click or drop timetable.csv"}
            </span>
            <span className={styles.dropzoneHint}>
              Keeps no-time sections; 0 seats = Full, empty = Unknown
            </span>
          </label>
          {sections.length > 0 && (
            <button
              type="button"
              id="clear-timetable-btn"
              className="btn btn-danger-ghost"
              style={{ alignSelf: "flex-end" }}
              onClick={() => handleClear("timetable")}
            >
              <Trash2 size={14} /> Clear
            </button>
          )}
        </div>

        <div className={`${styles.card} ${styles.uploadCard}`}>
          <div className={styles.uploadCardHead}>
            <div>
              <h2 className={styles.uploadCardTitle}>3. Registration Guide (MD)</h2>
              <div className={styles.uploadCardMeta}>
                {meta.guide_filename
                  ? `Loaded: ${meta.guide_filename}`
                  : "Not uploaded yet (registration-guide.md)"}
              </div>
            </div>
            <BookText size={20} color="#0f5c5c" />
          </div>
          <label className={styles.dropzone} htmlFor="upload-guide-input">
            <input
              id="upload-guide-input"
              className={styles.dropzoneInput}
              type="file"
              accept=".md,.txt,text/markdown,text/plain"
              disabled={uploading === "guide"}
              onChange={(e) => {
                handleFileUpload("guide", e.target.files?.[0] ?? null);
                e.currentTarget.value = "";
              }}
            />
            <Upload size={18} color="#0f5c5c" />
            <span className={styles.dropzoneText}>
              {uploading === "guide" ? "Parsing articles..." : "Click or drop registration-guide.md"}
            </span>
            <span className={styles.dropzoneHint}>
              Preserves verbatim quotes &amp; supports Arabic normalization
            </span>
          </label>
          {guide.length > 0 && (
            <button
              type="button"
              id="clear-guide-btn"
              className="btn btn-danger-ghost"
              style={{ alignSelf: "flex-end" }}
              onClick={() => handleClear("guide")}
            >
              <Trash2 size={14} /> Clear
            </button>
          )}
        </div>
      </section>

      {/* Tabs Inspector */}
      <section className={styles.card}>
        <div className={styles.tabs} role="tablist">
          <button
            type="button"
            id="tab-catalog"
            role="tab"
            aria-selected={activeTab === "catalog"}
            className={`${styles.tabBtn} ${activeTab === "catalog" ? styles.tabBtnActive : ""}`}
            onClick={() => setActiveTab("catalog")}
          >
            Catalog ({catalog.length})
          </button>
          <button
            type="button"
            id="tab-timetable"
            role="tab"
            aria-selected={activeTab === "timetable"}
            className={`${styles.tabBtn} ${activeTab === "timetable" ? styles.tabBtnActive : ""}`}
            onClick={() => setActiveTab("timetable")}
          >
            Timetable ({sections.length})
          </button>
          <button
            type="button"
            id="tab-guide"
            role="tab"
            aria-selected={activeTab === "guide"}
            className={`${styles.tabBtn} ${activeTab === "guide" ? styles.tabBtnActive : ""}`}
            onClick={() => setActiveTab("guide")}
          >
            Guide &amp; Arabic Search ({guide.length})
          </button>
          <button
            type="button"
            id="tab-tester"
            role="tab"
            aria-selected={activeTab === "tester"}
            className={`${styles.tabBtn} ${activeTab === "tester" ? styles.tabBtnActive : ""}`}
            onClick={() => setActiveTab("tester")}
          >
            Rule Engine Tester (R1–R9)
          </button>
        </div>

        {/* Catalog Tab */}
        {activeTab === "catalog" && (
          <div className={styles.tableWrap}>
            {catalog.length === 0 ? (
              <div className={styles.emptyState}>
                No catalog uploaded yet. Sign in as Admin and drop <span className="mono">catalog.csv</span> above.
              </div>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Credits</th>
                    <th>Difficulty</th>
                    <th>Prerequisites</th>
                    <th>Corequisites</th>
                    <th>Bucket</th>
                  </tr>
                </thead>
                <tbody>
                  {catalog.map((c) => (
                    <tr key={c.code}>
                      <td className="mono" style={{ fontWeight: 600 }}>
                        {c.code}
                      </td>
                      <td>
                        <div>{c.name_en}</div>
                        {c.name_ar && (
                          <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                            {c.name_ar}
                          </div>
                        )}
                      </td>
                      <td className="mono">{c.credits}</td>
                      <td>
                        <span
                          className={`badge ${
                            c.difficulty >= 4 ? "badge-warn" : "badge-neutral"
                          }`}
                        >
                          {c.difficulty}/5 {c.difficulty >= 4 ? "· Hard" : ""}
                        </span>
                      </td>
                      <td className="mono">{c.prereqs.length ? c.prereqs.join(", ") : "—"}</td>
                      <td className="mono">{c.coreqs.length ? c.coreqs.join(", ") : "—"}</td>
                      <td>{c.bucket || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* Timetable Tab */}
        {activeTab === "timetable" && (
          <div className={styles.tableWrap}>
            {sections.length === 0 ? (
              <div className={styles.emptyState}>
                No timetable uploaded yet. Sign in as Admin and drop{" "}
                <span className="mono">timetable_*.csv</span> above.
              </div>
            ) : (
              <>
                <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap" }}>
                  <span className="badge badge-accent">No-time preserved: {noTimeCount}</span>
                  <span className="badge badge-danger">Full (seats = 0): {fullCount}</span>
                  <span className="badge badge-neutral">
                    Unknown seats (empty): {sections.filter((s) => s.seats === null).length}
                  </span>
                </div>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Section ID</th>
                      <th>Course</th>
                      <th>Days</th>
                      <th>Time</th>
                      <th>Room</th>
                      <th>Seats</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sections.map((s) => (
                      <tr key={s.id}>
                        <td className="mono" style={{ fontWeight: 600 }}>
                          {s.id}
                        </td>
                        <td>
                          <span className="mono">{s.course_code}</span>
                          {s.course_name_raw && (
                            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                              {s.course_name_raw}
                            </div>
                          )}
                        </td>
                        <td>{s.days.length ? s.days.join(", ") : "—"}</td>
                        <td className="mono">
                          {s.start_min === null ? (
                            <span className="badge badge-accent">No time / بدون وقت</span>
                          ) : (
                            `${fmtMin(s.start_min)} – ${fmtMin(s.end_min)}`
                          )}
                        </td>
                        <td>{s.room}</td>
                        <td>
                          {s.seats === null ? (
                            <span className="badge badge-neutral">Unknown / غير محدد</span>
                          ) : s.seats === 0 ? (
                            <span className="badge badge-danger">0 · Full / ممتلئ</span>
                          ) : (
                            <span className="badge badge-ok">{s.seats} free</span>
                          )}
                        </td>
                        <td>
                          {s.offered ? (
                            <span className="badge badge-ok">Offered</span>
                          ) : (
                            <span className="badge badge-danger">Closed</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        )}

        {/* Guide Search Tab */}
        {activeTab === "guide" && (
          <div>
            <form onSubmit={handleGuideSearch} className={styles.searchBar}>
              <input
                id="guide-search-input"
                type="text"
                className={styles.input}
                placeholder='Search Arabic/English (try: "الانذار", "الإنذار", "ماده", "مادة", or "وين موقف الباصات؟")'
                value={guideQuery}
                onChange={(e) => setGuideQuery(e.target.value)}
              />
              <button
                type="submit"
                id="guide-search-btn"
                className="btn btn-primary"
                disabled={searching || guide.length === 0}
              >
                <Search size={16} /> Search Guide
              </button>
              {guideHits !== null && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setGuideHits(null);
                    setGuideQuery("");
                  }}
                >
                  Show All
                </button>
              )}
            </form>

            {guide.length === 0 ? (
              <div className={styles.emptyState}>
                No guide uploaded yet. Drop <span className="mono">registration-guide.md</span>{" "}
                above to enable verbatim quotes.
              </div>
            ) : guideHits !== null ? (
              guideHits.length === 0 ? (
                <div className={`${styles.banner} ${styles.bannerWarn}`}>
                  <span>
                    No matching article found in the registration guide for{" "}
                    <strong>&ldquo;{guideQuery}&rdquo;</strong>. The guide does not cover this
                    question — please refer to the Admissions &amp; Registration Department. / لا
                    يوجد نص في دليل التسجيل يجيب عن هذا السؤال، يرجى مراجعة دائرة القبول والتسجيل
                    (المادة 19).
                  </span>
                </div>
              ) : (
                guideHits.map((hit) => (
                  <div key={hit.article.article_no} className={styles.articleCard}>
                    <div className={styles.articleHead}>
                      <span className={styles.articleTitle}>
                        Article {hit.article.article_no}: {hit.article.title}
                        {hit.article.page ? ` (p. ${hit.article.page})` : ""}
                      </span>
                      <span className="badge badge-accent mono">score {hit.score}</span>
                    </div>
                    <div className={styles.quoteBlock}>
                      <strong>Verbatim quote:</strong> &ldquo;{hit.snippet}&rdquo;
                    </div>
                  </div>
                ))
              )
            ) : (
              guide.map((article) => (
                <div key={article.article_no} className={styles.articleCard}>
                  <div className={styles.articleHead}>
                    <span className={styles.articleTitle}>
                      Article {article.article_no}: {article.title}
                    </span>
                    {article.page && (
                      <span className="badge badge-neutral mono">Page {article.page}</span>
                    )}
                  </div>
                  <p className={styles.articleBody}>{article.text}</p>
                </div>
              ))
            )}
          </div>
        )}

        {/* Rule Engine Tester Tab */}
        {activeTab === "tester" && (
          <div className={styles.testerGrid}>
            <div>
              <h3 style={{ marginTop: 0, marginBottom: 10, fontSize: 15 }}>
                Select Candidate Sections &amp; Student State
              </h3>

              <div className={styles.controlsRow}>
                <label className={styles.checkLabel}>
                  GPA:
                  <input
                    id="tester-gpa-input"
                    type="number"
                    step="0.01"
                    min="0"
                    max="4"
                    className={styles.input}
                    style={{ width: 82, minWidth: 82, padding: "4px 8px" }}
                    value={testerGpa}
                    onChange={(e) => setTesterGpa(e.target.value)}
                  />
                </label>
                <label className={styles.checkLabel}>
                  <input
                    id="tester-probation-chk"
                    type="checkbox"
                    checked={testerProbation}
                    onChange={(e) => setTesterProbation(e.target.checked)}
                  />
                  On Probation
                </label>
                <label className={styles.checkLabel}>
                  <input
                    id="tester-advisor-chk"
                    type="checkbox"
                    checked={testerAdvisorApproved}
                    onChange={(e) => setTesterAdvisorApproved(e.target.checked)}
                  />
                  Advisor Approved
                </label>
                <label className={styles.checkLabel}>
                  <input
                    id="tester-mincredits-chk"
                    type="checkbox"
                    checked={testerEnforceMin}
                    onChange={(e) => setTesterEnforceMin(e.target.checked)}
                  />
                  Enforce min 12 hrs
                </label>
              </div>

              <div style={{ marginBottom: 12 }}>
                <label
                  htmlFor="tester-passed-input"
                  style={{ display: "block", fontSize: 12.5, color: "var(--text-secondary)", marginBottom: 4 }}
                >
                  Student course history (comma-separated, e.g.{" "}
                  <span className="mono">CS101:B, MATH101:IN_PROGRESS, CS102:F</span>)
                </label>
                <input
                  id="tester-passed-input"
                  type="text"
                  className={styles.input}
                  style={{ width: "100%" }}
                  placeholder="CS101:B, CS102:D, CS201:IN_PROGRESS"
                  value={testerPassedRaw}
                  onChange={(e) => setTesterPassedRaw(e.target.value)}
                />
              </div>

              {sections.length === 0 ? (
                <div className={styles.emptyState}>
                  Upload a catalog and timetable first to select sections for validation.
                </div>
              ) : (
                <div className={styles.sectionChecklist}>
                  {sections.map((s) => {
                    const checked = selectedSectionIds.includes(s.id);
                    return (
                      <label
                        key={s.id}
                        className={`${styles.sectionRow} ${
                          checked ? styles.sectionRowSelected : ""
                        }`}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSection(s.id)}
                          />
                          <div>
                            <div className="mono" style={{ fontWeight: 600, fontSize: 13 }}>
                              {s.id} · {s.course_code}
                            </div>
                            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                              {s.start_min === null
                                ? "No time (never clashes)"
                                : `${s.days.join(", ")} ${fmtMin(s.start_min)}-${fmtMin(s.end_min)}`}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`badge ${
                            s.seats === 0
                              ? "badge-danger"
                              : s.seats === null
                                ? "badge-neutral"
                                : "badge-ok"
                          }`}
                        >
                          {s.seats === null ? "seats ?" : `${s.seats} seats`}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              <div style={{ marginTop: 14, display: "flex", gap: 10 }}>
                <button
                  type="button"
                  id="validate-schedule-btn"
                  className="btn btn-primary"
                  disabled={validating}
                  onClick={handleValidateSchedule}
                >
                  {validating ? "Checking R1–R9..." : "Validate Against R1–R9"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setSelectedSectionIds([]);
                    setTesterResult(null);
                  }}
                >
                  Reset Selection
                </button>
              </div>
            </div>

            <div>
              <h3 style={{ marginTop: 0, marginBottom: 10, fontSize: 15 }}>Validation Output</h3>
              {!testerResult ? (
                <div className={styles.articleCard} style={{ color: "var(--text-muted)" }}>
                  Select one or more sections and click <strong>Validate Against R1–R9</strong> to
                  inspect deterministic rule checks and verbatim guide quotes.
                </div>
              ) : (
                <div>
                  <div
                    className={`${styles.banner} ${
                      testerResult.ok ? styles.bannerOk : styles.bannerError
                    }`}
                  >
                    <div>
                      <strong>
                        {testerResult.ok
                          ? "PASS — No rule violations found."
                          : `REJECTED — ${testerResult.violations.length} rule violation(s) found.`}
                      </strong>
                      <div className={styles.bannerDetails}>
                        total_credits: {testerResult.total_credits} | hard_courses:{" "}
                        {testerResult.hard_courses_count}
                      </div>
                    </div>
                  </div>

                  {testerResult.conditional_notes.map((note, idx) => (
                    <div key={idx} className={`${styles.banner} ${styles.bannerWarn}`}>
                      <div>
                        <strong>Conditional ({note.course_code}):</strong> {note.message_ar}
                        <div style={{ fontSize: 12.5 }}>{note.message_en}</div>
                      </div>
                    </div>
                  ))}

                  {testerResult.violations.map((v, idx) => (
                    <div key={idx} className={styles.violationCard}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                        <span className="badge badge-danger mono">{v.code}</span>
                        {v.course_code && <span className="mono">{v.course_code}</span>}
                      </div>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>{v.message_ar}</div>
                      <div style={{ fontSize: 12.5, color: "#6d1b13", marginTop: 2 }}>
                        {v.message_en}
                      </div>
                      {v.source && (
                        <div className={styles.quoteBlock}>
                          <strong>
                            Article {v.source.article_no}
                            {v.source.page ? ` (p. ${v.source.page})` : ""}:
                          </strong>{" "}
                          &ldquo;{v.source.quote}&rdquo;
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
