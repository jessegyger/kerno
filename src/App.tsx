/**
 * GCAD Root Application Component
 * Connects Document Store, SMLib Worker, 3D Viewport, and Velocity UX.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useDocumentStore } from './core/commands/store';
import { consumeResolvedSyncRecipe, kernelAcceptsModelEdits, useKernelStore } from './kernel/client';
import { Viewport } from './viewport/Viewport';
import { SketchToolbar } from './ui/SketchToolbar';
import { Timeline } from './ui/Timeline';
import { Browser } from './ui/Browser';
import { DesignBar } from './ui/DesignBar';
import { DesignDrawer } from './ui/DesignDrawer';
import { DesignNamePrompt } from './ui/DesignNamePrompt';
import { CloseTabPrompt } from './ui/CloseTabPrompt';
import { DesignSwitchVeil } from './ui/DesignSwitchVeil';
import { useDesignStore } from './session/designStore';
import { useAssetStore } from './session/assetStore';
import { useFusionLibraryStore } from './fusion/fusionLibraryStore';
import { CommandPalette } from './ui/CommandPalette';
import { useAppearanceStore } from './ui/appearanceSession';
import { BuildStamp } from './ui/BuildStamp';
import { PerfLogWindow } from './ui/PerfLogWindow';
import { KernelBusyIndicator } from './ui/KernelBusyIndicator';
import { LineToolHud } from './ui/LineToolHud';
import { ExtrudeHud } from './ui/ExtrudeHud';
import { RevolveHud } from './ui/RevolveHud';
import { LoftHud } from './ui/LoftHud';
import { FilletHud } from './ui/FilletHud';
import { ChamferHud } from './ui/ChamferHud';
import { ShellHud } from './ui/ShellHud';
import { ScaleHud } from './ui/ScaleHud';
import { DraftHud } from './ui/DraftHud';
import { SphereHud } from './ui/SphereHud';
import { CylinderHud } from './ui/CylinderHud';
import { TorusHud } from './ui/TorusHud';
import { BoxHud } from './ui/BoxHud';
import { CoilHud } from './ui/CoilHud';
import { PipeHud } from './ui/PipeHud';
import { SweepHud } from './ui/SweepHud';
import { HoleHud } from './ui/HoleHud';
import { ThreadHud } from './ui/ThreadHud';
import { CombineHud } from './ui/CombineHud';
import { SplitBodyHud } from './ui/SplitBodyHud';
import { MirrorHud } from './ui/MirrorHud';
import { PatternRectHud } from './ui/PatternRectHud';
import { PatternCircHud } from './ui/PatternCircHud';
import { PatternPathHud } from './ui/PatternPathHud';
import { SketchPatternPathHud } from './ui/SketchPatternPathHud';
import { MoveHud } from './ui/MoveHud';
import { AlignHud } from './ui/AlignHud';
import { AppearanceHud } from './ui/AppearanceHud';
import './ui/appearanceTool';
import { SectionAnalysisHud } from './ui/SectionAnalysisHud';
import { PhysicsHud } from './ui/PhysicsHud';
import { ConstructionPlaneHud } from './ui/ConstructionPlaneHud';
import { MeasureHud } from './ui/MeasureHud';
import { ErrorCopy } from './ui/ErrorCopy';
import { AiChat } from './ui/ai/AiChat';
import { useMcpStore } from './ui/ai/mcpBridge';
import { CornerGear } from './ui/CornerGear';
import { SettingsApp } from './ui/SettingsApp';
import { AssetsPage } from './ui/AssetsPage';
import { PrintOrientationHud } from './ui/PrintOrientationHud';
import { OverhangHud } from './ui/OverhangHud';
import { PrintProfilesPage } from './ui/PrintProfilesPage';
import { PrintDialog } from './ui/PrintDialog';
import { VariablesWindow } from './ui/VariablesWindow';
import { ToastHost, toast } from './ui/Toast';
import { MinimizedWindowTray } from './ui/windowTray';
import { ComparatorWindow } from './ui/ComparatorWindow';
import { FusionImportWindow } from './ui/FusionImportWindow';
import { FusionLibraryPage } from './ui/FusionLibraryPage';
import { TouchKeysBar } from './ui/TouchKeysBar';
import { TouchShiftButton } from './ui/TouchShiftButton';
import { UpdateBanner } from './ui/UpdateBanner';
import { initialPenBarrelState, stepPenBarrel } from './ui/penBarrel';
import { useCloudStore } from './cloud/cloudStore';
import { useSettingsStore } from './ui/settingsStore';
import { QuickActionsPopup } from './ui/QuickActionsPopup';
import { usePrintStore } from './print/printStore';
import { cssVar } from './ui/theme';
import './core/commands/coreCommands'; // Ensure core commands are registered
import './sketch/commands';
import './print/printTool';
import { documentRecipeKey } from './core/document/recipe';
import {
  deleteSelectedBodiesAndFeatures,
  deleteSelectedConstraints,
  deleteSelectedFillet,
  deleteSelectedHole,
  deleteSelectedLines,
  toggleSelectedVisibility,
} from './session/selection';
import { dismissTransient } from './ui/dismiss';
import './sketch/lineTool';
import './sketch/rectTool';
import './sketch/circleTool';
import './sketch/arcTool';
import './sketch/ellipseTool';
import './sketch/splineTool';
import './sketch/polygonTool';
import './sketch/pointTool';
import './sketch/textTool';
import { TextHud } from './ui/TextHud';
import './sketch/assetPlaceTool';
import { useAssetPlaceStore } from './sketch/assetPlaceSession';
import { AssetPlaceHud } from './ui/AssetPlaceHud';
import './sketch/mirrorTool';
import './sketch/offsetTool';
import './sketch/fillet2dTool';
import './sketch/chamferTool';
import './sketch/constraintTools';
import { useSketchStore } from './sketch/store';
import { sketchById } from './sketch/model';
import { setActiveLengthUnit } from './core/expressions/units';
import './solid/extrudeTool';
import './solid/textFeature';
import './solid/revolveTool';
import './solid/loftTool';
import './solid/filletTool';
import './solid/chamferTool';
import './solid/shellTool';
import './solid/scaleTool';
import './solid/draftTool';
import './solid/sphereTool';
import './solid/holeTool';
import './solid/combineTool';
import './solid/combineKeys';
import './solid/splitBodyTool';
import './solid/mirrorTool';
import './solid/patternRectTool';
import './solid/patternCircTool';
import './solid/patternPathTool';
import './sketch/patternPathTool';
import './solid/moveTool';
import './solid/alignTool';
import './solid/removeFaces';
import './construction/constructionPlaneTools';
import './solid/sectionAnalysisTool';
import './print/printOrientationTool';
import './physics/physicsTool';
import './measure/measureTool';
import './measure/comparatorTool';
import './solid/import';
import { ensureSketchSolver } from './sketch/solver';
import { repeatLastCommand, runToolAction, sketchTools, startRegisteredTool } from './sketch/registry';
import { editShortcut } from './ui/editKeys';
import { useToolbarStore } from './ui/toolbarStore';
import { findToolForShortcutEvent } from './ui/keybindings';
import { deferSolidTextBrep, takeAcceptedSolidRecipe } from './sketch/solidTextPreview';
import { stepTextRedo, stepTextUndo, useTextSession } from './sketch/textSession';
import { spaceAction, targetOwnsSpace } from './ui/spaceRepeat';
import { installBrowserBackGuard } from './ui/browserBackGuard';

export const App: React.FC = () => {
  const { document, resetNonce, undo, redo, canUndo, canRedo } = useDocumentStore();
  const { initWorker, regenerate } = useKernelStore();
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const commandPaletteOpenRef = useRef(isCommandPaletteOpen);
  commandPaletteOpenRef.current = isCommandPaletteOpen;
  const [windowFileDropActive, setWindowFileDropActive] = useState(false);
  const closeSettings = useSettingsStore((s) => s.closeSettings);

  useEffect(() => {
    return installBrowserBackGuard({
      isCommandPaletteOpen: () => commandPaletteOpenRef.current,
      closeCommandPalette: () => setIsCommandPaletteOpen(false),
    });
  }, []);

  useEffect(() => {
    void ensureSketchSolver().then(() => useSketchStore.setState({ solverReady: true }));
    initWorker();
    void useCloudStore.getState().init();
  }, [initWorker]);

  // Remember active sketch per browser tab so refreshing keeps you inside the sketch you were editing.
  const pendingSketchRestoreRef = useRef<{ docId: string; sketchId: string; gridSnap: boolean } | null | undefined>(
    undefined,
  );
  if (pendingSketchRestoreRef.current === undefined) {
    let parsed: { docId: string; sketchId: string; gridSnap: boolean } | null = null;
    try {
      const raw = window.sessionStorage.getItem('kerno_active_sketch_v1');
      if (raw) {
        const obj = JSON.parse(raw) as Partial<{ docId: string; sketchId: string; gridSnap: boolean }>;
        if (typeof obj.docId === 'string' && typeof obj.sketchId === 'string' && obj.sketchId.length > 0) {
          parsed = { docId: obj.docId, sketchId: obj.sketchId, gridSnap: Boolean(obj.gridSnap) };
        }
      }
    } catch {
      parsed = null;
    }
    pendingSketchRestoreRef.current = parsed;
  }

  useEffect(() => {
    useMcpStore.getState().init();
  }, []);

  useEffect(() => {
    const raw = document.units?.length;
    setActiveLengthUnit(raw === 'cm' || raw === 'in' ? raw : 'mm');
  }, [document.units?.length]);

  useEffect(() => {
    const pending = pendingSketchRestoreRef.current;
    if (!pending) return;
    if (document.id !== pending.docId) return;
    if (!sketchById(document, pending.sketchId)) return;
    pendingSketchRestoreRef.current = null;
    const sketchNow = useSketchStore.getState();
    if (sketchNow.mode === 'idle') {
      sketchNow.restoreSession(pending.sketchId, pending.gridSnap);
    }
  }, [document]);

  useEffect(() => {
    return useSketchStore.subscribe((next, prev) => {
      const inSketch = (next.mode === 'sketch' || next.mode === 'draw') && Boolean(next.sketchId);
      const wasInSketch = (prev.mode === 'sketch' || prev.mode === 'draw') && Boolean(prev.sketchId);
      try {
        if (inSketch && next.sketchId) {
          pendingSketchRestoreRef.current = null;
          window.sessionStorage.setItem(
            'kerno_active_sketch_v1',
            JSON.stringify({
              docId: useDocumentStore.getState().document.id,
              sketchId: next.sketchId,
              gridSnap: next.gridSnap,
            }),
          );
        } else if (wasInSketch && next.mode === 'idle') {
          pendingSketchRestoreRef.current = null;
          window.sessionStorage.removeItem('kerno_active_sketch_v1');
        }
      } catch {
        // Ignore private-browsing storage errors.
      }
    });
  }, []);

  const dragActive = useSketchStore((s) => s.dragSession !== null || s.splineHandleDragging);
  const deferSolidTextBrepPreview = useTextSession(deferSolidTextBrep);
  const lastRegenRecipeRef = useRef<string | null>(null);
  const lastResetNonceRef = useRef<number>(resetNonce);
  const skippedSolidTextRecipeRef = useRef<string | null>(null);
  const recipe = documentRecipeKey(document);
  const docRecipe = `${document.id}:${resetNonce}:${recipe}`;
  useEffect(() => {
    const isFreshReset = lastResetNonceRef.current !== resetNonce;
    if (isFreshReset) {
      lastResetNonceRef.current = resetNonce;
      skippedSolidTextRecipeRef.current = null;
      lastRegenRecipeRef.current = docRecipe;
      regenerate(useDocumentStore.getState().document);
      return;
    }
    if (dragActive) return;
    if (takeAcceptedSolidRecipe(recipe)) {
      lastRegenRecipeRef.current = docRecipe;
      skippedSolidTextRecipeRef.current = null;
      return;
    }
    const skipped = skippedSolidTextRecipeRef.current;
    if (consumeResolvedSyncRecipe(recipe) && skipped !== docRecipe) {
      lastRegenRecipeRef.current = docRecipe;
      return;
    }
    // Selecting or placing keeps the current body. Leaving that mode, or OK, builds the solid.
    if (deferSolidTextBrepPreview) {
      skippedSolidTextRecipeRef.current = docRecipe;
      return;
    }
    if (lastRegenRecipeRef.current === docRecipe && skipped !== docRecipe) {
      skippedSolidTextRecipeRef.current = null;
      return;
    }
    skippedSolidTextRecipeRef.current = null;
    lastRegenRecipeRef.current = docRecipe;
    regenerate(useDocumentStore.getState().document);
  }, [docRecipe, recipe, resetNonce, dragActive, regenerate, deferSolidTextBrepPreview]);

  // Global Keyboard Shortcuts (Undo, Redo, Command Palette)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // The print dialog is modal: it owns Escape and holds the keyboard.
      if (usePrintStore.getState().active) return;

      // Saving is automatic; this only skips the trailing wait. Works while typing too.
      // The first save of an unnamed design asks for a name first.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        const designs = useDesignStore.getState();
        if (!designs.isNamed()) designs.openNamePrompt();
        else void designs.forceSave();
        return;
      }

      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;

      // 'S' key opens / toggles the Spotlight Command Palette (unless typing in input/textarea)
      if (e.key === 'Escape') {
        e.preventDefault();
        if (useDesignStore.getState().namePrompt) {
          useDesignStore.getState().closeNamePrompt();
          return;
        }
        if (isCommandPaletteOpen) {
          setIsCommandPaletteOpen(false);
          return;
        }
        if (useSettingsStore.getState().open) {
          closeSettings();
          return;
        }
        dismissTransient();
        return;
      }

      if (useSettingsStore.getState().open) return;

      // A saved picture is on screen. Editing waits until the rebuilt model replaces it.
      if (!kernelAcceptsModelEdits()) return;

      const shortcut = editShortcut(e, isMac);
      if (shortcut.prevent) {
        e.preventDefault();
        const assetPlace = useAssetPlaceStore.getState();
        if (assetPlace.active && assetPlace.step === 'adjust') {
          if (shortcut.action === 'redo') assetPlace.redo();
          else if (shortcut.action === 'undo') assetPlace.undo();
          return;
        }
        if (useTextSession.getState().active) {
          if (shortcut.action === 'redo') {
            void stepTextRedo();
          } else if (shortcut.action === 'undo') void stepTextUndo();
          return;
        }
        if (useAppearanceStore.getState().active) {
          if (shortcut.action === 'redo') useAppearanceStore.getState().redo();
          else if (shortcut.action === 'undo') useAppearanceStore.getState().undo();
          return;
        }
        if (shortcut.action === 'redo') {
          if (canRedo) redo();
        } else if (shortcut.action === 'undo' && canUndo) undo();
        return;
      }

      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      // A focused field owns the keys. A numeric input is where a variable name is typed,
      // so a tool letter must not switch tools or eat the character.
      if (!typing && !isCommandPaletteOpen && !e.repeat) {
        if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === 'F6') {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('gcad:fit-view'));
          return;
        }
        const keybindings = useToolbarStore.getState().keybindings;
        const sketchNow = useSketchStore.getState();
        if (
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey &&
          e.key.toLowerCase() === 'm' &&
          !Object.prototype.hasOwnProperty.call(keybindings, 'sketchMove') &&
          sketchNow.sketchId &&
          (sketchNow.mode === 'sketch' || sketchNow.mode === 'draw')
        ) {
          e.preventDefault();
          if (!startRegisteredTool('sketchMove')) sketchNow.startSketchMove();
          return;
        }
        const tool = findToolForShortcutEvent(e, sketchTools(), keybindings);
        if (tool) {
          e.preventDefault();
          tool.start();
          return;
        }
      }
      if (typing) return;

      // Space hides/shows selected bodies & sketches/planes when any are selected.
      if (
        e.key === ' ' &&
        !e.repeat &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        !isCommandPaletteOpen &&
        useSketchStore.getState().editingDimension === null &&
        !useAssetStore.getState().open &&
        !useFusionLibraryStore.getState().open &&
        !useDesignStore.getState().namePrompt
      ) {
        if (toggleSelectedVisibility()) {
          e.preventDefault();
          return;
        }
      }

      // Space repeats the last command. A text field or dimension box already returned above.
      const space = spaceAction(e, {
        targetOwnsKey: targetOwnsSpace(e.target),
        dimensionEditing: useSketchStore.getState().editingDimension !== null,
        paletteOpen: isCommandPaletteOpen,
        overlayOpen:
          useAssetStore.getState().open ||
          useFusionLibraryStore.getState().open ||
          useDesignStore.getState().namePrompt,
      });
      if (space !== 'pass') {
        e.preventDefault();
        if (space === 'repeat') repeatLastCommand();
        return;
      }

      if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (runToolAction('tab')) {
          e.preventDefault();
          return;
        }
      }

      if (e.key === 'Enter') {
        if (runToolAction('enter')) {
          e.preventDefault();
          return;
        }
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        const sketch = useSketchStore.getState();
        if (
          deleteSelectedConstraints() ||
          (sketch.selectedSplinePoint &&
            sketch.deleteSplinePoint(
              sketch.selectedSplinePoint.sketchId,
              sketch.selectedSplinePoint.splineId,
              sketch.selectedSplinePoint.pointId,
            )) ||
          deleteSelectedLines() ||
          deleteSelectedFillet(useKernelStore.getState().solids) ||
          deleteSelectedHole(useKernelStore.getState().solids) ||
          (kernelAcceptsModelEdits() && deleteSelectedBodiesAndFeatures())
        ) {
          e.preventDefault();
          return;
        }
      }

      if ((e.key === 's' || e.key === 'S') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }

    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo, canUndo, canRedo, isCommandPaletteOpen, closeSettings]);

  // S Pen barrel button opens the S menu. The recognizer ignores finger
  // long-press, mouse right-click, and the pen orbit button.
  useEffect(() => {
    let barrel = initialPenBarrelState;
    const onPointer = (event: Event) => {
      const pointer = event as Partial<PointerEvent>;
      const step = stepPenBarrel(barrel, {
        type: event.type,
        pointerType: pointer.pointerType,
        button: pointer.button,
        buttons: pointer.buttons,
        pressure: pointer.pressure,
      });
      barrel = step.state;
      if (step.consume) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (step.open) setIsCommandPaletteOpen(true);
    };
    const capture = true;
    window.addEventListener('pointerdown', onPointer, capture);
    window.addEventListener('pointermove', onPointer, capture);
    window.addEventListener('pointerup', onPointer, capture);
    window.addEventListener('pointercancel', onPointer, capture);
    window.addEventListener('contextmenu', onPointer, capture);
    window.addEventListener('auxclick', onPointer, capture);
    return () => {
      window.removeEventListener('pointerdown', onPointer, capture);
      window.removeEventListener('pointermove', onPointer, capture);
      window.removeEventListener('pointerup', onPointer, capture);
      window.removeEventListener('pointercancel', onPointer, capture);
      window.removeEventListener('contextmenu', onPointer, capture);
      window.removeEventListener('auxclick', onPointer, capture);
    };
  }, []);

  // Window-level drag-and-drop: dropping a STEP/CAD file onto the main 3D viewport
  // inserts it directly into the workspace (skipping the redundant preview pass).
  // Dropping an SVG, image, or .krno opens staging in AssetsPage.
  useEffect(() => {
    let dragDepth = 0;
    const hasFiles = (e: DragEvent): boolean =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files'));

    const onDragEnter = (e: DragEvent) => {
      if (useAssetStore.getState().open || !hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      setWindowFileDropActive(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (useAssetStore.getState().open || !hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = (e: DragEvent) => {
      if (useAssetStore.getState().open || !hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setWindowFileDropActive(false);
    };

    const onDrop = (e: DragEvent) => {
      if (useAssetStore.getState().open || !hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      setWindowFileDropActive(false);
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      void useAssetStore
        .getState()
        .importFileDirectlyToWorkspace(file)
        .then(({ insertedDirectly, filename }) => {
          if (insertedDirectly) {
            toast(`Importing ${filename} into workspace…`, { ms: 3200 });
          }
        })
        .catch((err: unknown) => {
          toast(err instanceof Error ? err.message : String(err), { kind: 'error', ms: 4200 });
        });
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        position: 'relative',
        backgroundColor: cssVar('app-bg'),
      }}
    >
      <SketchToolbar />
      <Browser />
      <DesignBar />
      <DesignDrawer />
      <DesignNamePrompt />
      <CloseTabPrompt />
      <DesignSwitchVeil />

      {/* 2. Full-Screen 3D CAD Viewport */}
      <Viewport />

      {/* 3. Scrubbable Timeline */}
      <Timeline />

      {/* 4. 'S'-Key Spotlight Command Palette & Tool HUDs */}
      <PerfLogWindow />
      <LineToolHud />
      <TextHud />
      <AssetPlaceHud />
      <ExtrudeHud />
      <RevolveHud />
      <LoftHud />
      <FilletHud />
      <ChamferHud />
      <ShellHud />
      <ScaleHud />
      <DraftHud />
      <SphereHud />
      <CylinderHud />
      <TorusHud />
      <BoxHud />
      <CoilHud />
      <PipeHud />
      <SweepHud />
      <HoleHud />
      <ThreadHud />
      <CombineHud />
      <SplitBodyHud />
      <MirrorHud />
      <PatternRectHud />
      <PatternCircHud />
      <PatternPathHud />
      <SketchPatternPathHud />
      <MoveHud />
      <AlignHud />
      <AppearanceHud />
      <SectionAnalysisHud />
      <PrintOrientationHud />
      <OverhangHud />
      <PhysicsHud />
      <ConstructionPlaneHud />
      <MeasureHud />
      <ErrorCopy />
      <AiChat />
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
      />
      <CornerGear />
      <SettingsApp />
      <AssetsPage />
      <PrintProfilesPage />
      <PrintDialog />
      <VariablesWindow />
      <ComparatorWindow />
      <FusionImportWindow />
      <FusionLibraryPage />
      <TouchKeysBar onTogglePalette={() => setIsCommandPaletteOpen((prev) => !prev)} />
      <TouchShiftButton />
      <QuickActionsPopup />
      <UpdateBanner />
      <ToastHost />
      <MinimizedWindowTray />
      <KernelBusyIndicator />
      <BuildStamp />
      {windowFileDropActive ? (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(15, 23, 42, 0.32)',
            backdropFilter: 'blur(2px)',
          }}
        >
          <div
            style={{
              padding: '22px 32px',
              borderRadius: 14,
              border: `2px dashed ${cssVar('accent')}`,
              background: cssVar('surface-solid'),
              color: cssVar('text'),
              boxShadow: '0 16px 40px rgba(0,0,0,0.28)',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600 }}>Drop to import into workspace</div>
            <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
              STEP, IGES, BREP, SMB, USD, STL, OBJ, 3MF, .krno insert directly · SVG &amp; Images open staging
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
