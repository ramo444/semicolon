import Link from "next/link";
import { ArrowRight, BookOpenCheck, CalendarRange, Database } from "lucide-react";
import { getDataset } from "@/lib/db.ts";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const dataset = getDataset();

  return (
    <div className="container" style={{ paddingTop: 48, paddingBottom: 64 }}>
      <section style={{ maxWidth: 760, marginBottom: 40 }}>
        <h1
          style={{
            fontSize: "clamp(2rem, 3.6vw, 2.8rem)",
            lineHeight: 1.15,
            letterSpacing: "-0.03em",
            margin: "0 0 14px",
            fontWeight: 700,
          }}
        >
          Smart Registration Advisor
        </h1>
        <p style={{ fontSize: 17, color: "var(--text-secondary)", margin: 0 }}>
          منصة ذكية لقراءة الخطة الدراسية وفهم طلب الطالب بالعربي والإنجليزي واقتراح
          جدول فصلي لا يكسر أي قاعدة من قواعد دليل التسجيل (
          <span className="mono">R1–R9</span>). كل قرار
          مبني على البيانات المرفوعة ومصحوب باقتباس حرفي من الدليل.
        </p>
      </section>

      <section
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))",
          gap: 18,
          marginBottom: 36,
        }}
      >
        <div
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius-lg)",
            padding: 24,
            boxShadow: "var(--shadow-sm)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 18,
          }}
        >
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <Database size={22} color="#0f5c5c" />
              <span className="badge badge-ok">Person 1 · Ready</span>
            </div>
            <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>/admin — Data & Rules Console</h2>
            <p style={{ margin: 0, fontSize: 14, color: "var(--text-secondary)" }}>
              Upload course catalog, term timetable, and registration guide with strict
              wrong-file rejection, Arabic-normalized guide search, and the deterministic
              <span className="mono"> R1–R9 </span> rule engine tester.
            </p>
            <div
              className="mono"
              style={{
                marginTop: 14,
                fontSize: 12.5,
                color: "var(--text-muted)",
                display: "flex",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <span>{dataset.catalog.length} courses</span>
              <span>{dataset.sections.length} sections</span>
              <span>{dataset.guide.length} articles</span>
            </div>
          </div>
          <Link href="/admin" id="open-admin-btn" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>
            Open /admin <ArrowRight size={16} />
          </Link>
        </div>

        <div
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius-lg)",
            padding: 24,
            boxShadow: "var(--shadow-sm)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 18,
          }}
        >
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <BookOpenCheck size={22} color="#535e70" />
              <span className="badge badge-neutral">Person 2 · Branch</span>
            </div>
            <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>/plan — Study Plan & Eligibility</h2>
            <p style={{ margin: 0, fontSize: 14, color: "var(--text-secondary)" }}>
              PDF-only study-plan upload with server-side PII stripping, ambiguous code/grade
              confirmation questions, GPA verification, and “What can I take?” reasons.
            </p>
          </div>
          <span className="mono" style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
            See PERSON-2-PLAN.md
          </span>
        </div>

        <div
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius-lg)",
            padding: 24,
            boxShadow: "var(--shadow-sm)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 18,
          }}
        >
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <CalendarRange size={22} color="#535e70" />
              <span className="badge badge-neutral">Person 3 · Branch</span>
            </div>
            <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>/advisor — Schedule Builder & Q&A</h2>
            <p style={{ margin: 0, fontSize: 14, color: "var(--text-secondary)" }}>
              Bilingual AR/EN intent parsing (Conditions vs Preferences), deterministic
              generation of up to 3 schedules, and strictly grounded guide Q&A.
            </p>
          </div>
          <span className="mono" style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
            See PERSON-3-ADVISOR.md
          </span>
        </div>
      </section>
    </div>
  );
}
