/**
 * GCAD Main Application Entry Point
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import { enablePatches, enableMapSet } from 'immer';
import { App } from './App';
import { AppErrorBoundary } from './ui/AppErrorBoundary';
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
