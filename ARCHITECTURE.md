# Smart Registration Advisor Architecture

Person 3 implements `/advisor` as a deterministic, rule-checked schedule layer.

```mermaid
flowchart LR
  U[Arabic/English student request] --> I[intent.ts]
  I --> P[parse API]
  I --> S[solver.ts]
  D[(Dataset + plan)] --> S
  S --> V[validateSchedule R1-R9]
  V --> API[advisor schedule API]
  G[registration guide] --> QA[qa.ts]
  QA --> Q[QA API]
  API --> UI[/advisor UI]
  Q --> UI
  API --> DB[(saved schedule set)]
```

**Design choices**
- `intent.ts` is the only AI-facing text parser; it extracts a strict conditions/preferences schema and never receives student PII. A local parser provides deterministic offline fallback.
- `solver.ts` sorts courses and sections, uses fixed backtracking, and sends every candidate through Person 1's `validateSchedule()` before returning a schedule.
- No-time sections are preserved separately and seats set to `0` are excluded. Preferences are scored but remain relaxable.
- `qa.ts` uses guide search only and refuses uncovered questions instead of guessing.
- All schedule writes and reads use server-side auth; cross-student reads return `403`.
