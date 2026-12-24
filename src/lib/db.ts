import fs from "node:fs";
import path from "node:path";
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

const STORE_DIR = path.join(process.cwd(), "data-store");
const STORE_PATH = path.join(STORE_DIR, "state.json");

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

function readStore(): StoreShape {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return emptyStore();
    }
    const raw = fs.readFileSync(STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoreShape>;
    return {
      dataset: {
        catalog: Array.isArray(parsed.dataset?.catalog) ? parsed.dataset.catalog : [],
        sections: Array.isArray(parsed.dataset?.sections) ? parsed.dataset.sections : [],
        guide: Array.isArray(parsed.dataset?.guide) ? parsed.dataset.guide : [],
        guide_raw: typeof parsed.dataset?.guide_raw === "string" ? parsed.dataset.guide_raw : "",
        meta: parsed.dataset?.meta ?? {},
      },
      plans: parsed.plans && typeof parsed.plans === "object" ? parsed.plans : {},
      schedules:
        parsed.schedules && typeof parsed.schedules === "object" ? parsed.schedules : {},
    };
  } catch {
    return emptyStore();
  }
}

function writeStore(store: StoreShape): void {
  ensureStoreDir();
  const tmpPath = `${STORE_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), "utf8");
  fs.renameSync(tmpPath, STORE_PATH);
}

export function getDataset(): DatasetState {
  return readStore().dataset;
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
  }
  writeStore(store);
  return store.dataset;
}
