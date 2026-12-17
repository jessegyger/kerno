/**
 * Browser Back button guard & in-app back navigation router.
 *
 * Three-layer protection against accidentally leaving Kerno to a blank page:
 * 1. Direct mouse side-button intercept (`button === 3` Back / `button === 4` Forward)
 *    with `preventDefault()` on `mousedown`/`mouseup`/`auxclick` so hardware mouse-back
 *    never triggers browser navigation — even on rapid repeated clicks.
 * 2. Persistent `history.pushState` + `popstate` sentinel that re-arms on the next user
 *    gesture after every `popstate` AND stacks a real user-activated entry whenever you
 *    step into a Designs folder (satisfying Chrome/Safari's history-intervention rules).
 * 3. `beforeunload` confirmation safety net while a sketch/tool edit is in progress or
 *    the document has unsaved changes.
 */
import { useDesignStore } from '../session/designStore';
import { useAssetStore } from '../session/assetStore';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { usePrintStore } from '../print/printStore';
import { useSketchStore } from '../sketch/store';
import { toolSessionActive } from '../session/toolCoordinator';
import { useSettingsStore } from './settingsStore';

export type BackActionOutcome =
  | 'commandPalette'
  | 'settings'
  | 'assets'
  | 'fusionLibrary'
  | 'print'
  | 'designFolderUp'
  | 'designDrawerClose'
  | 'absorbed';

export interface BackHandlerContext {
  isCommandPaletteOpen: () => boolean;
  closeCommandPalette: () => void;
  /** Whether the Design Drawer auto-closes on small/touch screens. */
  isCompactViewport?: () => boolean;
}

const GUARD_STATE_KEY = '__kernoBackGuard';
const MOUSE_BACK_DEDUPE_MS = 180;

/**
 * Desktop/wide screens keep the Design Drawer open beside the 3D viewport when
 * switching designs; phones, tablets, portrait tablets, and narrow windows auto-close it.
 */
export function shouldAutoCloseDesignDrawer(
  device: 'phone' | 'tablet' | 'desktop',
  viewportWidth: number,
  viewportHeight?: number,
): boolean {
  if (device !== 'desktop') return true;
  if (viewportWidth < 960) return true;
  if (viewportHeight !== undefined && viewportWidth < viewportHeight && viewportWidth < 1100) {
    return true;
  }
  return false;
}

function defaultIsCompactViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return shouldAutoCloseDesignDrawer(
    coarse ? 'tablet' : 'desktop',
    window.innerWidth,
    window.innerHeight,
  );
}

/**
 * Executes one in-app Back step in priority order:
 * 1. Close modal / full-screen pages (Command Palette, Settings, Assets, Fusion Library, Print).
 * 2. Step up one folder when the Designs drawer is open inside a folder.
 * 3. Close the Designs drawer at root on compact/mobile/tablet screens.
 * 4. Otherwise stay safely inside Kerno (absorb accidental back press).
 */
export function handleBrowserBack(ctx: BackHandlerContext): BackActionOutcome {
  if (ctx.isCommandPaletteOpen()) {
    ctx.closeCommandPalette();
    return 'commandPalette';
  }

  const settings = useSettingsStore.getState();
  if (settings.open) {
    settings.closeSettings();
    return 'settings';
  }

  const assets = useAssetStore.getState();
  if (assets.open) {
    assets.closePage();
    return 'assets';
  }

  const fusionLib = useFusionLibraryStore.getState();
  if (fusionLib.open) {
    fusionLib.closePage();
    return 'fusionLibrary';
  }

  const print = usePrintStore.getState();
  if (print.active) {
    print.close();
    return 'print';
  }

  const designs = useDesignStore.getState();
  if (designs.drawerOpen) {
    if (designs.activeFolderId !== null) {
      const current = (designs.index.folders ?? []).find((f) => f.id === designs.activeFolderId);
      designs.setActiveFolder(current?.parentId ?? null);
      return 'designFolderUp';
    }
    const compact = (ctx.isCompactViewport ?? defaultIsCompactViewport)();
    if (compact) {
      designs.toggleDrawer(false);
      return 'designDrawerClose';
    }
  }

  return 'absorbed';
}

/** True when leaving the page right now would lose an active edit or unsaved work. */
export function shouldConfirmPageLeave(): boolean {
  try {
    if (useDesignStore.getState().status === 'pending') return true;
    const sketchMode = useSketchStore.getState().mode;
    if (sketchMode === 'draw' || sketchMode === 'sketch') return true;
    if (toolSessionActive()) return true;
  } catch {
    // Ignore store read issues during teardown
  }
  return false;
}

function hasGuardState(): boolean {
  const st = window.history.state as Record<string, unknown> | null;
  return Boolean(st && st[GUARD_STATE_KEY] === true);
}

function pushGuardEntry(): void {
  try {
    const base =
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};
    window.history.pushState({ ...base, [GUARD_STATE_KEY]: true }, '', window.location.href);
  } catch {
    // Ignore history API errors in restricted iframes/environments.
  }
}

/**
 * Installs all three back-navigation protection layers:
 * - Hardware mouse side-button interception (`button === 3` Back, `button === 4` Forward)
 * - User-activated `history.pushState` / `popstate` sentinel with per-gesture & folder re-arming
 * - `beforeunload` confirmation safety net while actively sketching, running a tool, or dirty
 */
export function installBrowserBackGuard(ctx: BackHandlerContext): () => void {
  if (typeof window === 'undefined' || !window.history?.pushState) {
    return () => {};
  }

  if (!hasGuardState()) {
    pushGuardEntry();
  }

  let needsGestureRearm = true;
  let lastMouseBackAt = -Infinity;

  const armOnUserGesture = () => {
    if (!needsGestureRearm) return;
    needsGestureRearm = false;
    pushGuardEntry();
  };

  // Stack a fresh user-activated history entry whenever the user navigates deeper
  // into a Designs folder so consecutive toolbar Back presses step cleanly back out.
  let prevFolderId = useDesignStore.getState().activeFolderId;
  const unsubFolders = useDesignStore.subscribe((state) => {
    const nextFolderId = state.activeFolderId;
    if (nextFolderId !== prevFolderId) {
      const enteredFolder = nextFolderId !== null;
      prevFolderId = nextFolderId;
      if (enteredFolder) {
        needsGestureRearm = false;
        pushGuardEntry();
      }
    }
  });

  const blockSideButton = (e: MouseEvent) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onMouseUp = (e: MouseEvent) => {
    if (e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.button === 3) {
      e.preventDefault();
      e.stopPropagation();
      lastMouseBackAt = performance.now();
      handleBrowserBack(ctx);
    }
  };

  const onPopState = () => {
    // Re-arm immediately (and flag for a fresh user-activated push on the next click/key).
    pushGuardEntry();
    needsGestureRearm = true;
    if (performance.now() - lastMouseBackAt < MOUSE_BACK_DEDUPE_MS) {
      return;
    }
    handleBrowserBack(ctx);
  };

  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (!shouldConfirmPageLeave()) return;
    e.preventDefault();
    e.returnValue = '';
  };

  window.addEventListener('pointerdown', armOnUserGesture, { capture: true, passive: true });
  window.addEventListener('keydown', armOnUserGesture, { capture: true, passive: true });
  window.addEventListener('mousedown', blockSideButton, true);
  window.addEventListener('auxclick', blockSideButton, true);
  window.addEventListener('mouseup', onMouseUp, true);
  window.addEventListener('popstate', onPopState);
  window.addEventListener('beforeunload', onBeforeUnload);

  return () => {
    unsubFolders();
    window.removeEventListener('pointerdown', armOnUserGesture, true);
    window.removeEventListener('keydown', armOnUserGesture, true);
    window.removeEventListener('mousedown', blockSideButton, true);
    window.removeEventListener('auxclick', blockSideButton, true);
    window.removeEventListener('mouseup', onMouseUp, true);
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('beforeunload', onBeforeUnload);
  };
}
