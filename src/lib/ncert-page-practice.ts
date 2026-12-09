// NCERT Page Practice — page-wise NCERT Biology questions.
//
// Content comes from /api/ncert-pages.php (Hostinger MySQL, ncert_pp_* tables)
// and falls back to the static JSON shipped in /api/ncert-pages/ so the
// feature keeps working even if the PHP API is down.
// Images are read from the upstream neetbuddy-media repo
// (harshitraj4767-byte/neetbuddy-media, where they were uploaded):
//   ncert/pages/<file>-pNN.jpg  — NCERT page scans
//   ncert/fig/<name>.jpg        — diagram questions
const NCERT_MEDIA_BASE = "https://raw.githubusercontent.com/harshitraj4767-byte/neetbuddy-media/main";
const mediaAsset = (path: string) => `${NCERT_MEDIA_BASE}/${path.replace(/^\/+/, "")}`;

const API = "/api/ncert-pages.php";
const STATIC = "/api/ncert-pages";
const LOCAL_KEY = "nb-ncert-pages-v1";

export type SourceBox = { p: number; b: [number, number, number, number][] };

export type PPQuestion = {
  id: string;
  /** Question format, e.g. Single, Match, Diagram, Assertion–Reason. */
  k: string;
  q: string;
  o: string[];
  a: number;
  e: string;
  pyq?: string;
  img?: string;
  src?: SourceBox;
};

export type PPPage = { pg: number; title: string; desc: string; qs: PPQuestion[] };

export type PPChapterMeta = {
  id: string;
  cls: number;
  ch: number;
  ord: number;
  title: string;
  file: string;
  off: number;
  pdf: string | null;
  pages: number;
  questions: number;
  pyqs: number;
};

export type PPChapter = PPChapterMeta & { secs: PPPage[] };

export type PPProgress = {
  /** question id -> selected option index */
  attempts: Record<string, number>;
  bookmarks: string[];
};

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) return null;
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("json")) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function listPPChapters(): Promise<PPChapterMeta[]> {
  const api = await getJson<{ chapters?: PPChapterMeta[] }>(`${API}?action=chapters`);
  if (api?.chapters?.length) return api.chapters;
  const local = await getJson<{ chapters?: PPChapterMeta[] }>(`${STATIC}/index.json`);
  if (local?.chapters?.length) return local.chapters;
  throw new Error("Could not load chapters. Check your connection and try again.");
}

export async function getPPChapter(id: string): Promise<PPChapter> {
  const api = await getJson<PPChapter>(`${API}?action=chapter&id=${encodeURIComponent(id)}`);
  if (api?.secs?.length) return api;
  const local = await getJson<PPChapter>(`${STATIC}/${encodeURIComponent(id)}.json`);
  if (local?.secs?.length) return local;
  throw new Error("Could not load this chapter. Check your connection and try again.");
}

/* ------------------------------ images ------------------------------ */

/** NCERT page scan for a book page number, e.g. ncert/pages/kebo101-p03.jpg. */
export function pageImageUrl(ch: Pick<PPChapterMeta, "file" | "off">, pg: number): string {
  const n = String(Math.max(pg - (ch.off ?? 0), 1)).padStart(2, "0");
  return mediaAsset(`ncert/pages/${ch.file}-p${n}.jpg`);
}

/** Diagram image used by a question, e.g. ncert/fig/c1-fig1-1.jpg. */
export function figureUrl(img: string): string {
  return mediaAsset(`ncert/fig/${img.replace(/^fig\//, "")}`);
}

/* ----------------------------- progress ----------------------------- */

function readLocal(): PPProgress {
  if (typeof window === "undefined") return { attempts: {}, bookmarks: [] };
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "null");
    return {
      attempts: raw?.attempts && typeof raw.attempts === "object" ? raw.attempts : {},
      bookmarks: Array.isArray(raw?.bookmarks) ? raw.bookmarks : [],
    };
  } catch {
    return { attempts: {}, bookmarks: [] };
  }
}

function writeLocal(p: PPProgress) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(p));
  } catch {
    /* storage full or blocked — progress still lives in memory */
  }
}

/** Local progress merged with the signed-in user's saved progress (server wins). */
export async function loadPPProgress(signedIn: boolean): Promise<PPProgress> {
  const local = readLocal();
  if (!signedIn) return local;
  const remote = await getJson<{ signed_in?: boolean; attempts?: Record<string, number>; bookmarks?: string[] }>(
    `${API}?action=progress`,
  );
  if (!remote?.signed_in) return local;
  const merged: PPProgress = {
    attempts: { ...local.attempts, ...(remote.attempts ?? {}) },
    bookmarks: Array.from(new Set([...(remote.bookmarks ?? []), ...local.bookmarks])),
  };
  writeLocal(merged);
  return merged;
}

async function post(action: string, body: unknown) {
  try {
    await fetch(`${API}?action=${action}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    /* offline — local copy is kept and re-sent on the next answer */
  }
}

export function saveLocalProgress(p: PPProgress) {
  writeLocal(p);
}

export function syncAnswer(signedIn: boolean, chapterId: string, q: PPQuestion, selected: number) {
  if (!signedIn) return;
  void post("answer", { chapter_id: chapterId, question_id: q.id, selected, is_correct: selected === q.a });
}

export function syncBookmark(signedIn: boolean, chapterId: string, questionId: string, on: boolean) {
  if (!signedIn) return;
  void post("bookmark", { chapter_id: chapterId, question_id: questionId, on });
}

export function syncReset(signedIn: boolean, chapterId: string) {
  if (!signedIn) return;
  void post("reset", { chapter_id: chapterId });
}

/** Chapter id a question belongs to ("c11-1:p3:0" -> "c11-1"). */
export function chapterOf(questionId: string): string {
  return questionId.split(":")[0] ?? "";
}
