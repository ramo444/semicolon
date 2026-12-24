import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseCatalogCsv, parseTimetableCsv } from "./csv-parser.ts";
import { parseGuideMarkdown, setActiveGuide } from "./guide.ts";
import type {
  Course,
  DatasetMeta,
  DatasetState,
  GuideArticle,
  PlanState,
  Section,
  StoredScheduleSet,
} from "./types.ts";

interface StoreShape {
  dataset: DatasetState;
  plans: Record<string, PlanState>;
  schedules: Record<string, StoredScheduleSet>;
}

const STORE_DIR = process.env.DATA_STORE_DIR?.trim()
  ? path.resolve(process.env.DATA_STORE_DIR.trim())
  : path.join(process.cwd(), "data-store");
const STORE_PATH = path.join(STORE_DIR, "state.json");

type SeedKind = "catalog" | "timetable" | "guide";

interface SeedCandidate {
  file: string;
  kind: SeedKind;
  penalty: number;
}

const SKIP_SEED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "data-store",
  "src",
  "test",
  "tests",
  "__tests__",
  "plans",
]);
const warnedSeedFiles = new Set<string>();
let seedChecked = false;

function classifySeedFile(
  file: string,
  rootPenalty: number,
  depth: number
): SeedCandidate | null {
  const base = path.basename(file).toLowerCase();
  let kind: SeedKind | null = null;
  let namePenalty = 0;

  if (/^(catalog|courses?)([._-].*)?\.csv$/.test(base)) {
    kind = "catalog";
    namePenalty = base === "catalog.csv" || base === "courses.csv" ? 0 : 5;
  } else if (/^timetable([._-].*)?\.csv$/.test(base)) {
    kind = "timetable";
    namePenalty = base === "timetable.csv" ? 0 : 3;
  } else if (/^(registration[-_ ]?guide|guide)([._-].*)?\.(md|markdown)$/.test(base)) {
    kind = "guide";
    namePenalty =
      base === "registration-guide.md" || base === "guide.md" ? 0 : 5;
  }

  if (!kind) return null;

  let penalty = rootPenalty + depth * 3 + namePenalty;
  const lowerPath = file.toLowerCase().replace(/\\/g, "/");
  if (/(^|\/)(report-sample|samples?|backup|old)(\/|$)/.test(lowerPath)) {
    penalty += 50;
  }
  return { file, kind, penalty };
}

function collectSeedCandidates(
  root: string,
  maxDepth: number,
  rootPenalty: number,
  out: Map<string, SeedCandidate>
): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(root);
  } catch {
    return;
  }

  const addFile = (file: string, depth: number) => {
    const candidate = classifySeedFile(file, rootPenalty, depth);
    if (!candidate) return;
    const key = path.resolve(file).toLowerCase();
    const existing = out.get(key);
    if (!existing || candidate.penalty < existing.penalty) {
      out.set(key, candidate);
    }
  };

  if (stat.isFile()) {
    addFile(root, 0);
    return;
  }
  if (!stat.isDirectory()) return;

  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          depth < maxDepth &&
          !entry.name.startsWith(".") &&
          !SKIP_SEED_DIRS.has(entry.name.toLowerCase())
        ) {
          walk(full, depth + 1);
        }
      } else if (entry.isFile()) {
        addFile(full, depth);
      }
    }
  };

  walk(root, 0);
}

/**
 * Finds bundled/official data files without modifying them.
 * Search order: HACKATHON_DATA_DIR (recursive) -> common project data folders -> cwd top-level.
 */
function findSeedCandidates(): Partial<Record<SeedKind, SeedCandidate>> {
  const roots: { dir: string; maxDepth: number; penalty: number }[] = [];
  const cwd = process.cwd();

  const envRoots = (process.env.HACKATHON_DATA_DIR || "")
    .split(path.delimiter)
    .map((part) => part.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  for (const envRoot of envRoots) {
    roots.push({ dir: path.resolve(envRoot), maxDepth: 4, penalty: 0 });
  }

  for (const name of ["data", "hackathon-data", "hackathon_data", "dataset", "guide"]) {
    roots.push({ dir: path.join(cwd, name), maxDepth: 2, penalty: 10 });
  }
  roots.push({ dir: cwd, maxDepth: 0, penalty: 25 });

  const all = new Map<string, SeedCandidate>();
  for (const root of roots) {
    // Scan files directly inside the root first. If they already cover all three
    // data kinds, do not recursively crawl (important when HACKATHON_DATA_DIR points
    // at a large shared folder such as ~/Downloads).
    const direct = new Map<string, SeedCandidate>();
    collectSeedCandidates(root.dir, 0, root.penalty, direct);
    for (const [key, candidate] of direct) all.set(key, candidate);

    const foundKinds = new Set(Array.from(all.values()).map((c) => c.kind));
    if (root.maxDepth > 0 && foundKinds.size < 3) {
      const nested = new Map<string, SeedCandidate>();
      collectSeedCandidates(root.dir, root.maxDepth, root.penalty, nested);
      for (const [key, candidate] of nested) {
        const existing = all.get(key);
        if (!existing || candidate.penalty < existing.penalty) all.set(key, candidate);
      }
    }
  }

  const ordered = Array.from(all.values()).sort(
    (a, b) => a.penalty - b.penalty || a.file.localeCompare(b.file)
  );
  const picked: Partial<Record<SeedKind, SeedCandidate>> = {};
  for (const candidate of ordered) {
    if (!picked[candidate.kind]) picked[candidate.kind] = candidate;
  }
  return picked;
}

function warnSeedFailure(file: string, err: unknown): void {
  if (warnedSeedFiles.has(file)) return;
  warnedSeedFiles.add(file);
  const message = err instanceof Error ? err.message : String(err);
  console.warn(`[db] skipped auto-load for "${file}": ${message}`);
}

/**
 * Auto-loads official/bundled catalog, timetable and guide files from disk when found.
 * - Only fills dataset parts that are currently empty unless `force` is true.
 * - Validates each file before touching the stored dataset (failed files are ignored).
 * - Read-only with respect to the original data files.
 */
export function autoLoadDatasetFromDisk(force = false): DatasetState {
  const store = readStore();
  const needCatalog = force || store.dataset.catalog.length === 0;
  const needTimetable = force || store.dataset.sections.length === 0;
  const needGuide = force || store.dataset.guide.length === 0;

  if (!needCatalog && !needTimetable && !needGuide) {
    setActiveGuide(store.dataset.guide);
    return store.dataset;
  }

  const candidates = findSeedCandidates();
  let changed = false;
  const now = new Date().toISOString();

  if (needCatalog && candidates.catalog) {
    try {
      const raw = fs.readFileSync(candidates.catalog.file, "utf8");
      const parsed = parseCatalogCsv(raw);
      store.dataset.catalog = parsed.courses;
      store.dataset.meta = {
        ...store.dataset.meta,
        catalog_filename: path.basename(candidates.catalog.file),
        catalog_updated_at: now,
        detected_layout: parsed.layout,
      };
      changed = true;
    } catch (err) {
      warnSeedFailure(candidates.catalog.file, err);
    }
  }

  if (needTimetable && candidates.timetable) {
    try {
      const raw = fs.readFileSync(candidates.timetable.file, "utf8");
      const parsed = parseTimetableCsv(raw);
      store.dataset.sections = parsed.sections;
      store.dataset.meta = {
        ...store.dataset.meta,
        timetable_filename: path.basename(candidates.timetable.file),
        timetable_updated_at: now,
        detected_layout: parsed.layout,
      };
      changed = true;
    } catch (err) {
      warnSeedFailure(candidates.timetable.file, err);
    }
  }

  if (needGuide && candidates.guide) {
    try {
      const raw = fs.readFileSync(candidates.guide.file, "utf8");
      const articles = parseGuideMarkdown(raw);
      if (articles.length > 0) {
        store.dataset.guide = articles;
        store.dataset.guide_raw = raw;
        store.dataset.meta = {
          ...store.dataset.meta,
          guide_filename: path.basename(candidates.guide.file),
          guide_updated_at: now,
        };
        changed = true;
      }
    } catch (err) {
      warnSeedFailure(candidates.guide.file, err);
    }
  }

  if (changed) writeStore(store);
  setActiveGuide(store.dataset.guide);
  return store.dataset;
}

function emptyStore(): StoreShape {
  return {
    dataset: {
      catalog: [],
      sections: [],
      guide: [],
      guide_raw: "",
      meta: {},
    },
    plans: {},
    schedules: {},
  };
}

function ensureStoreDir(): void {
  if (!fs.existsSync(STORE_DIR)) {
    fs.mkdirSync(STORE_DIR, { recursive: true });
  }
}

function asNullProtoRecord<T>(value: unknown): Record<string, T> {
  const out: Record<string, T> = Object.create(null);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, val] of Object.entries(value as Record<string, T>)) {
      out[key] = val;
    }
  }
  return out;
}

/** Preserves an unreadable/corrupt store for manual recovery instead of silently overwriting it. */
function quarantineCorruptStore(reason: unknown): void {
  try {
    if (!fs.existsSync(STORE_PATH)) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const corruptPath = `${STORE_PATH}.corrupt-${stamp}`;
    fs.renameSync(STORE_PATH, corruptPath);
    const message = reason instanceof Error ? reason.message : String(reason);
    console.warn(`[db] corrupt state file moved to "${corruptPath}": ${message}`);
  } catch (err) {
    // If quarantine fails we still surface the read issue through the thrown error upstream.
    console.warn("[db] failed to quarantine corrupt state file:", err);
  }
}

function readStore(): StoreShape {
  let raw: string;
  try {
    raw = fs.readFileSync(STORE_PATH, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return emptyStore();
    }
    throw err;
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(raw);
  } catch (err) {
    quarantineCorruptStore(err);
    return emptyStore();
  }

  if (!parsedUnknown || typeof parsedUnknown !== "object" || Array.isArray(parsedUnknown)) {
    quarantineCorruptStore("state root is not a JSON object");
    return emptyStore();
  }

  const parsed = parsedUnknown as Partial<StoreShape>;
  const ds = parsed.dataset;
  return {
    dataset: {
      catalog: Array.isArray(ds?.catalog) ? ds.catalog : [],
      sections: Array.isArray(ds?.sections) ? ds.sections : [],
      guide: Array.isArray(ds?.guide) ? ds.guide : [],
      guide_raw: typeof ds?.guide_raw === "string" ? ds.guide_raw : "",
      meta:
        ds?.meta && typeof ds.meta === "object" && !Array.isArray(ds.meta)
          ? ds.meta
          : {},
    },
    plans: asNullProtoRecord<PlanState>(parsed.plans),
    schedules: asNullProtoRecord<StoredScheduleSet>(parsed.schedules),
  };
}

function writeStore(store: StoreShape): void {
  ensureStoreDir();
  const tmpPath = `${STORE_PATH}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const payload = JSON.stringify(store, null, 2);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, "w");
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors while unwinding
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // temp file may not exist
    }
    throw err;
  }
}

export function getDataset(): DatasetState {
  // Attempt bundled/official data auto-load once per server process (first read).
  if (!seedChecked) {
    seedChecked = true;
    try {
      return autoLoadDatasetFromDisk(false);
    } catch (err) {
      warnSeedFailure("auto-load", err);
    }
  }
  const dataset = readStore().dataset;
  setActiveGuide(dataset.guide);
  return dataset;
}

export function saveCatalog(
  catalog: Course[],
  metaUpdate: Pick<DatasetMeta, "catalog_filename" | "detected_layout">
): DatasetState {
  const store = readStore();
  store.dataset.catalog = catalog;
  store.dataset.meta = {
    ...store.dataset.meta,
    ...metaUpdate,
    catalog_updated_at: new Date().toISOString(),
  };
  writeStore(store);
  return store.dataset;
}

export function saveTimetable(
  sections: Section[],
  metaUpdate: Pick<DatasetMeta, "timetable_filename" | "detected_layout">
): DatasetState {
  const store = readStore();
  store.dataset.sections = sections;
  store.dataset.meta = {
    ...store.dataset.meta,
    ...metaUpdate,
    timetable_updated_at: new Date().toISOString(),
  };
  writeStore(store);
  return store.dataset;
}

export function saveGuide(
  guide: GuideArticle[],
  guideRaw: string,
  filename: string
): DatasetState {
  const store = readStore();
  store.dataset.guide = guide;
  store.dataset.guide_raw = guideRaw;
  store.dataset.meta = {
    ...store.dataset.meta,
    guide_filename: filename,
    guide_updated_at: new Date().toISOString(),
  };
  writeStore(store);
  setActiveGuide(guide);
  return store.dataset;
}

export function getPlan(studentId: string): PlanState | null {
  const store = readStore();
  return store.plans[studentId] ?? null;
}

export function savePlan(plan: PlanState): PlanState {
  const store = readStore();
  store.plans[plan.student_id] = plan;
  writeStore(store);
  return plan;
}

export function getScheduleSet(id: string): StoredScheduleSet | null {
  const store = readStore();
  return store.schedules[id] ?? null;
}

export function saveScheduleSet(scheduleSet: StoredScheduleSet): StoredScheduleSet {
  const store = readStore();
  store.schedules[scheduleSet.id] = scheduleSet;
  writeStore(store);
  return scheduleSet;
}

export function clearDatasetPart(part: "catalog" | "timetable" | "guide"): DatasetState {
  const store = readStore();
  if (part === "catalog") {
    store.dataset.catalog = [];
    delete store.dataset.meta.catalog_filename;
    delete store.dataset.meta.catalog_updated_at;
  } else if (part === "timetable") {
    store.dataset.sections = [];
    delete store.dataset.meta.timetable_filename;
    delete store.dataset.meta.timetable_updated_at;
  } else {
    store.dataset.guide = [];
    store.dataset.guide_raw = "";
    delete store.dataset.meta.guide_filename;
    delete store.dataset.meta.guide_updated_at;
    setActiveGuide([]);
  }
  // Layout metadata described whichever part was uploaded last; it is no longer reliable.
  delete store.dataset.meta.detected_layout;
  writeStore(store);
  return store.dataset;
}
