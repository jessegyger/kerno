export interface SavedOrbitView {
  pos: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
}

const STORAGE_KEY = 'kerno.fusionLib.savedOrbitViews.v1';

function isVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function readAllSavedViews(): Record<string, SavedOrbitView> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, SavedOrbitView> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') continue;
      const obj = v as Record<string, unknown>;
      if (isVec3(obj.pos) && isVec3(obj.target) && isVec3(obj.up)) {
        out[k] = { pos: obj.pos, target: obj.target, up: obj.up };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAllSavedViews(map: Record<string, SavedOrbitView>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota / private mode errors
  }
}

export function makeOrbitViewKey(designKey: string, soloBodyKey?: string | null): string {
  return soloBodyKey ? `${designKey}::body:${soloBodyKey}` : `${designKey}::all`;
}

export function getSavedOrbitView(viewKey: string): SavedOrbitView | null {
  return readAllSavedViews()[viewKey] ?? null;
}

export function listSavedOrbitViewKeys(): Set<string> {
  return new Set(Object.keys(readAllSavedViews()));
}

export function saveOrbitView(viewKey: string, view: SavedOrbitView): void {
  const all = readAllSavedViews();
  all[viewKey] = view;
  writeAllSavedViews(all);
}

export function clearSavedOrbitView(viewKey: string): void {
  const all = readAllSavedViews();
  if (!(viewKey in all)) return;
  delete all[viewKey];
  writeAllSavedViews(all);
}
