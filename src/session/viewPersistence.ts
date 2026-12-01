export interface PersistedCameraState {
  pos: [number, number, number];
  quat: [number, number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  zoom: number;
}

export interface PersistedViewState {
  camera?: PersistedCameraState;
  inSketch?: boolean;
  sketchId?: string | null;
  gridSnap?: boolean;
}

const VIEW_STATE_KEY = 'gcad:viewState:v1';
const CAMERA_KEY_PREFIX = 'gcad:camera:v1:';
const SKETCH_KEY_PREFIX = 'gcad:sketch:v1:';

export interface PersistedSketchSession {
  sketchId: string;
  gridSnap: boolean;
}

/**
 * The sketch a design was left in belongs to that design, the same way the camera
 * does. Opening the design again puts you back inside the sketch you were editing.
 */
export function saveSketchFor(docId: string, session: PersistedSketchSession | null): void {
  if (!docId || typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (session?.sketchId) {
      window.localStorage.setItem(`${SKETCH_KEY_PREFIX}${docId}`, JSON.stringify(session));
    } else {
      window.localStorage.removeItem(`${SKETCH_KEY_PREFIX}${docId}`);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadSketchFor(docId: string | null | undefined): PersistedSketchSession | null {
  if (!docId || typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(`${SKETCH_KEY_PREFIX}${docId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedSketchSession;
    return parsed && typeof parsed.sketchId === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function loadViewState(): PersistedViewState | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(VIEW_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedViewState;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeViewState(next: PersistedViewState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(VIEW_STATE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * The camera belongs to one design, not to the app. A design reopens on the view
 * it was left on. Writes stay in localStorage because they happen while orbiting.
 */
export function saveCameraFor(docId: string, camera: PersistedCameraState): void {
  if (!docId || typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(`${CAMERA_KEY_PREFIX}${docId}`, JSON.stringify(camera));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadCameraFor(docId: string | null | undefined): PersistedCameraState | null {
  if (!docId || typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(`${CAMERA_KEY_PREFIX}${docId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedCameraState;
    return parsed && Array.isArray(parsed.pos) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSketchViewState(sketch: {
  inSketch: boolean;
  sketchId: string | null;
  gridSnap: boolean;
}): void {
  const prev = loadViewState() ?? {};
  writeViewState({
    ...prev,
    inSketch: sketch.inSketch,
    sketchId: sketch.sketchId,
    gridSnap: sketch.gridSnap,
  });
}

export function clearViewState(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(VIEW_STATE_KEY);
  } catch {
    // Ignore
  }
}

const DOC_SNAPSHOT_KEY = 'gcad:docSnapshot:v1';

export function saveDocumentSnapshot(json: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(DOC_SNAPSHOT_KEY, json);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadDocumentSnapshot(): string | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    return window.localStorage.getItem(DOC_SNAPSHOT_KEY);
  } catch {
    return null;
  }
}

export function clearDocumentSnapshot(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(DOC_SNAPSHOT_KEY);
  } catch {
    // Ignore
  }
}
