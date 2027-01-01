/**
 * GCAD Main Application Entry Point
 */
import React, { Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { enablePatches, enableMapSet } from 'immer';
import { App } from './App';
import { AppErrorBoundary } from './ui/AppErrorBoundary';

const LazyHudGallery = React.lazy(() =>
  import('./ui/HudGallery').then((m) => ({ default: m.HudGallery })),
);
import { installGcadBridge } from './core/commands/bridge';
import { installBugLogCapture } from './core/diagnostics/bugLogs';
import { installFusionWalkerApi } from './fusion/walkerApi';
import { useDesignStore } from './session/designStore';
import { initTheme } from './ui/themeStore';

enablePatches();
enableMapSet();
installBugLogCapture();
installGcadBridge();
installFusionWalkerApi();
initTheme();

const isHudGallery =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).has('hud-gallery');

if (isHudGallery) {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <AppErrorBoundary>
        <Suspense fallback={<div style={{ padding: 20, color: '#94a3b8' }}>Loading HUD Gallery…</div>}>
          <LazyHudGallery />
        </Suspense>
      </AppErrorBoundary>
    </React.StrictMode>,
  );
} else {
  /**
   * The design library loads before React draws. The open design, its saved picture,
   * its camera, and the list the drawer shows must already exist on the first frame,
   * or the name would flash in empty and the viewport would open on the wrong camera.
   */
  void useDesignStore
    .getState()
    .init()
    .catch((error) => {
      console.error('[gcad] design library init failed', error);
    })
    .finally(() => {
      // The library restored the design's sketch session and camera during init.
      ReactDOM.createRoot(document.getElementById('root')!).render(
        <React.StrictMode>
          <AppErrorBoundary>
            <App />
          </AppErrorBoundary>
        </React.StrictMode>,
      );
    });
}
