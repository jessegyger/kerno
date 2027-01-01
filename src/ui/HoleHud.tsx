import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useKernelStore } from '../kernel/client';
import { useDocumentStore } from '../core/commands/store';
import { profileMaterials } from '../print/printProfiles';
import { resolveToolPrintContext } from '../print/printToolMath';
import { formatSketchMm } from '../sketch/snaps';
import {
  CLEARANCE_FITS,
  COUNTERSINK_ANGLE,
  DRILL_POINTS,
  HEATSET_INSERTS,
  HOLE_SIZES,
  OFFSET_MODES,
  PRESSFIT_ITEMS,
  PRESS_FITS,
  PRESS_FIT_OFFSET_MM,
  PRINT_TOL_PRESETS,
  SELFTAP_FITS,
  STANDARD_DRILL_TABLE,
  TAP_DRILL_TABLE,
  formatMmShort,
  headDiameterForHole,
  holePreset,
  tapEntriesFor,
  type ClearanceFit,
  type DrillPoint,
  type HoleKind,
  type HolePurpose,
  type PressFit,
  type SelfTapFit,
  type TapStandard,
} from '../solid/holePresets';
import { useHoleStore, type HoleTeardropMode } from '../solid/holeSession';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudStepLabelValue,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';
import { useT, type I18nKey } from '../i18n';

const selectStyle: CSSProperties = {
  background: cssVar('chrome'),
  color: cssVar('text'),
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 6,
  padding: '4px 6px',
  fontSize: 12,
  fontFamily: 'inherit',
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
};

const nudgeColStyle: CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  lineHeight: 1,
  marginLeft: 2,
  flexShrink: 0,
};

const nudgeBtnStyle: CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: cssVar('text'),
  cursor: 'pointer',
  fontSize: 8,
  lineHeight: '9px',
  padding: '0 2px',
  opacity: 0.78,
};

const specNoteStyle: CSSProperties = {
  fontSize: 11,
  lineHeight: 1.35,
  color: cssVar('text-muted'),
  background: cssVar('chrome'),
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 6,
  padding: '5px 7px',
};

const PURPOSES: { value: HolePurpose; labelKey: I18nKey; titleKey: I18nKey }[] = [
  { value: 'clearance', labelKey: 'hud.hole.purposeClear', titleKey: 'hud.hole.purposeClearTitle' },
  { value: 'selftap', labelKey: 'hud.hole.purposePla', titleKey: 'hud.hole.purposePlaTitle' },
  { value: 'tap', labelKey: 'hud.hole.purposeTap', titleKey: 'hud.hole.purposeTapTitle' },
  { value: 'insert', labelKey: 'hud.hole.purposeInsert', titleKey: 'hud.hole.purposeInsertTitle' },
  { value: 'pressfit', labelKey: 'hud.hole.purposePress', titleKey: 'hud.hole.purposePressTitle' },
  { value: 'custom', labelKey: 'hud.hole.purposeCustom', titleKey: 'hud.hole.purposeCustomTitle' },
];

const TAP_STANDARDS: { value: TapStandard; labelKey?: I18nKey; literal?: string }[] = [
  { value: 'metric-coarse', labelKey: 'hud.hole.tapCoarse' },
  { value: 'metric-fine', labelKey: 'hud.hole.tapFine' },
  { value: 'unc', literal: 'UNC' },
  { value: 'unf', literal: 'UNF' },
];

const CLEARANCE_KEYS: Record<ClearanceFit, { labelKey: I18nKey; titleKey: I18nKey }> = {
  close: { labelKey: 'hud.hole.fitClose', titleKey: 'hud.hole.fitCloseTitle' },
  medium: { labelKey: 'hud.hole.fitMedium', titleKey: 'hud.hole.fitMediumTitle' },
  loose: { labelKey: 'hud.hole.fitLoose', titleKey: 'hud.hole.fitLooseTitle' },
};

const SELFTAP_KEYS: Record<SelfTapFit, { labelKey: I18nKey; titleKey: I18nKey }> = {
  tight: { labelKey: 'hud.hole.selfTapTight', titleKey: 'hud.hole.selfTapTightTitle' },
  standard: { labelKey: 'hud.hole.selfTapStd', titleKey: 'hud.hole.selfTapStdTitle' },
  loose: { labelKey: 'hud.hole.selfTapLoose', titleKey: 'hud.hole.selfTapLooseTitle' },
};

const PRESS_FIT_KEYS: Record<PressFit, { labelKey: I18nKey; titleKey: I18nKey }> = {
  slip: { labelKey: 'hud.hole.pressSlip', titleKey: 'hud.hole.pressSlipTitle' },
  snug: { labelKey: 'hud.hole.pressSnug', titleKey: 'hud.hole.pressSnugTitle' },
  transition: { labelKey: 'hud.hole.pressTrans', titleKey: 'hud.hole.pressTransTitle' },
  light_press: { labelKey: 'hud.hole.pressLight', titleKey: 'hud.hole.pressLightTitle' },
  press: { labelKey: 'hud.hole.pressFirm', titleKey: 'hud.hole.pressFirmTitle' },
};

const PRINT_TOL_TITLE_KEYS: Record<string, I18nKey> = {
  '0': 'hud.hole.tol0Title',
  '0.1': 'hud.hole.tol01Title',
  '0.2': 'hud.hole.tol02Title',
  '0.3': 'hud.hole.tol03Title',
};

const SEAT_OPTIONS: { kind: HoleKind; labelKey: I18nKey; titleKey: I18nKey; path: string }[] = [
  { kind: 'clearance', labelKey: 'hud.hole.seatSimple', titleKey: 'hud.hole.seatSimpleTitle', path: 'M8 3 V19 H18 V3' },
  { kind: 'counterbore', labelKey: 'hud.hole.seatCbore', titleKey: 'hud.hole.seatCboreTitle', path: 'M4 3 V8 H8.5 V19 H17.5 V8 H22 V3' },
  { kind: 'countersink', labelKey: 'hud.hole.seatCsink', titleKey: 'hud.hole.seatCsinkTitle', path: 'M4 3 L9 10 V19 H17 V10 L22 3' },
];

const CHART_TABS = ['metric', 'imperial', 'inserts', 'press', 'drills'] as const;
type ChartTab = (typeof CHART_TABS)[number];

function InlineStepper({
  upLabel,
  downLabel,
  onUp,
  onDown,
}: {
  upLabel: string;
  downLabel: string;
  onUp: () => void;
  onDown: () => void;
}) {
  return (
    <span style={nudgeColStyle}>
      <button
        type="button"
        aria-label={upLabel}
        title={upLabel}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onUp}
        style={nudgeBtnStyle}
      >
        ▲
      </button>
      <button
        type="button"
        aria-label={downLabel}
        title={downLabel}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onDown}
        style={nudgeBtnStyle}
      >
        ▼
      </button>
    </span>
  );
}

/** Hole uses the unified vertical ToolHudShell layout matching ThreadHud. */
export function HoleHud() {
  const t = useT();
  const active = useHoleStore((s) => s.active);
  const editingId = useHoleStore((s) => s.editingId);
  const purpose = useHoleStore((s) => s.purpose);
  const size = useHoleStore((s) => s.size);
  const kind = useHoleStore((s) => s.kind);
  const clearanceFit = useHoleStore((s) => s.clearanceFit);
  const selfTapFit = useHoleStore((s) => s.selfTapFit);
  const tapStandard = useHoleStore((s) => s.tapStandard);
  const tapEntryId = useHoleStore((s) => s.tapEntryId);
  const insertId = useHoleStore((s) => s.insertId);
  const pressItemId = useHoleStore((s) => s.pressItemId);
  const pressFit = useHoleStore((s) => s.pressFit);
  const printTol = useHoleStore((s) => s.printTol);
  const depthMode = useHoleStore((s) => s.depthMode);
  const depth = useHoleStore((s) => s.depth);
  const depthTyped = useHoleStore((s) => s.depthTyped);
  const diameter = useHoleStore((s) => s.diameter);
  const diameterTyped = useHoleStore((s) => s.diameterTyped);
  const headDiameter = useHoleStore((s) => s.headDiameter);
  const headDepth = useHoleStore((s) => s.headDepth);
  const countersinkAngle = useHoleStore((s) => s.countersinkAngle);
  const xray = useHoleStore((s) => s.xray);
  const chartOpen = useHoleStore((s) => s.chartOpen);
  const offsetMode = useHoleStore((s) => s.offsetMode);
  const offset = useHoleStore((s) => s.offset);
  const drillPoint = useHoleStore((s) => s.drillPoint);
  const teardrop = useHoleStore((s) => s.teardrop);
  const teardropPeak = useHoleStore((s) => s.teardropPeak);
  const reversed = useHoleStore((s) => s.reversed);
  const placementMode = useHoleStore((s) => s.placementMode);
  const spotCount = useHoleStore((s) => s.spots.length);
  const placement = useHoleStore((s) => s.placement);
  const error = useHoleStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));

  const setPurpose = useHoleStore((s) => s.setPurpose);
  const setSize = useHoleStore((s) => s.setSize);
  const setKind = useHoleStore((s) => s.setKind);
  const setClearanceFit = useHoleStore((s) => s.setClearanceFit);
  const setSelfTapFit = useHoleStore((s) => s.setSelfTapFit);
  const setTapStandard = useHoleStore((s) => s.setTapStandard);
  const setTapEntryId = useHoleStore((s) => s.setTapEntryId);
  const setInsertId = useHoleStore((s) => s.setInsertId);
  const setPressItemId = useHoleStore((s) => s.setPressItemId);
  const setPressFit = useHoleStore((s) => s.setPressFit);
  const setPrintTol = useHoleStore((s) => s.setPrintTol);
  const setDepthMode = useHoleStore((s) => s.setDepthMode);
  const setDepth = useHoleStore((s) => s.setDepth);
  const setDiameter = useHoleStore((s) => s.setDiameter);
  const setHeadDiameter = useHoleStore((s) => s.setHeadDiameter);
  const setHeadDepth = useHoleStore((s) => s.setHeadDepth);
  const setCountersinkAngle = useHoleStore((s) => s.setCountersinkAngle);
  const setXray = useHoleStore((s) => s.setXray);
  const setChartOpen = useHoleStore((s) => s.setChartOpen);
  const applyChartEntry = useHoleStore((s) => s.applyChartEntry);
  const setOffsetMode = useHoleStore((s) => s.setOffsetMode);
  const setOffset = useHoleStore((s) => s.setOffset);
  const setDrillPoint = useHoleStore((s) => s.setDrillPoint);
  const setTeardrop = useHoleStore((s) => s.setTeardrop);
  const setTeardropPeak = useHoleStore((s) => s.setTeardropPeak);
  const setPlacementMode = useHoleStore((s) => s.setPlacementMode);
  const removeLastSpot = useHoleStore((s) => s.removeLastSpot);
  const clearSpots = useHoleStore((s) => s.clearSpots);
  const toggleReversed = useHoleStore((s) => s.toggleReversed);
  const commit = useHoleStore((s) => s.commit);
  const close = useHoleStore((s) => s.close);

  const depthRef = useRef<HTMLInputElement>(null);
  const diameterRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);
  const [diameterHot, setDiameterHot] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(() => offsetMode === 'offset' || drillPoint !== 'flat');
  const [chartTab, setChartTab] = useState<ChartTab>('metric');
  const shown = error || previewError;
  const placed = placement !== null;
  const doc = useDocumentStore((s) => s.document);
  const printProfile = resolveToolPrintContext(doc, placement?.bodyId ?? null)?.profile ?? null;

  useEffect(() => {
    if (!active) return;
    const unbindDepth = bindDraggedInput('hole-depth', () => depthRef.current);
    const unbindDiameter = bindDraggedInput('hole-diameter', () => diameterRef.current);
    return () => {
      unbindDepth();
      unbindDiameter();
    };
  }, [active]);

  // Focus and select the Diameter input as soon as a hole is placed so the user can type a size immediately.
  const prevPlacedRef = useRef(false);
  const prevSpotCountRef = useRef(0);
  useLayoutEffect(() => {
    const justPlaced = placed && (!prevPlacedRef.current || spotCount > prevSpotCountRef.current);
    prevPlacedRef.current = placed;
    prevSpotCountRef.current = spotCount;
    if (!active || !justPlaced) return;
    autoFocusSelect(diameterRef.current);
  }, [active, placed, spotCount]);

  useLayoutEffect(() => {
    const hasSelection = placement !== null || spotCount > 0;
    if (!active || depthMode !== 'blind' || depthTyped || !hasSelection) return;
    if (diameterRef.current && document.activeElement === diameterRef.current) return;
    autoFocusSelect(depthRef.current);
  }, [active, depth, depthTyped, depthMode, placement, spotCount]);

  // Only re-select when the value came from dragging a 3D arrow handle,
  // never while the user is typing multi-digit numbers like "10" or "12.5".
  useLayoutEffect(() => {
    if (!active || diameterTyped) return;
    const field = diameterRef.current;
    if (field && document.activeElement === field) field.select();
  }, [active, diameter, diameterTyped]);

  useLayoutEffect(() => {
    if (!active || depthMode !== 'blind' || depthTyped) return;
    const field = depthRef.current;
    if (field && document.activeElement === field) field.select();
  }, [active, depth, depthMode, depthTyped]);

  useEffect(() => {
    if (offsetMode === 'offset' || drillPoint !== 'flat') setAdvancedOpen(true);
  }, [offsetMode, drillPoint]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="hole"
      title={editingId ? t('hud.hole.titleEdit') : t('hud.hole.title')}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.hole.cancel')}
      error={shown}
      verticalWidth={292}
      minWidth={268}
      forceVertical
    >
      <HoleHudBody
        placementKind={placement?.kind ?? null}
        placed={placed}
        purpose={purpose}
        size={size}
        kind={kind}
        clearanceFit={clearanceFit}
        selfTapFit={selfTapFit}
        tapStandard={tapStandard}
        tapEntryId={tapEntryId}
        insertId={insertId}
        pressItemId={pressItemId}
        pressFit={pressFit}
        printTol={printTol}
        printProfile={printProfile}
        depthMode={depthMode}
        depth={depth}
        diameter={diameter}
        headDiameter={headDiameter}
        headDepth={headDepth}
        countersinkAngle={countersinkAngle}
        xray={xray}
        chartOpen={chartOpen}
        chartTab={chartTab}
        advancedOpen={advancedOpen}
        offsetMode={offsetMode}
        offset={offset}
        drillPoint={drillPoint}
        teardrop={teardrop}
        teardropPeak={teardropPeak}
        placementMode={placementMode}
        spotCount={spotCount}
        reversed={reversed}
        hot={hot}
        diameterHot={diameterHot}
        depthRef={depthRef}
        diameterRef={diameterRef}
        setHot={setHot}
        setDiameterHot={setDiameterHot}
        setPurpose={setPurpose}
        setSize={setSize}
        setKind={setKind}
        setClearanceFit={setClearanceFit}
        setSelfTapFit={setSelfTapFit}
        setTapStandard={setTapStandard}
        setTapEntryId={setTapEntryId}
        setInsertId={setInsertId}
        setPressItemId={setPressItemId}
        setPressFit={setPressFit}
        setPrintTol={setPrintTol}
        setDepthMode={setDepthMode}
        setDepth={setDepth}
        setDiameter={setDiameter}
        setHeadDiameter={setHeadDiameter}
        setHeadDepth={setHeadDepth}
        setCountersinkAngle={setCountersinkAngle}
        setXray={setXray}
        setChartOpen={setChartOpen}
        setChartTab={setChartTab}
        setAdvancedOpen={setAdvancedOpen}
        applyChartEntry={applyChartEntry}
        setOffsetMode={setOffsetMode}
        setOffset={setOffset}
        setDrillPoint={setDrillPoint}
        setTeardrop={setTeardrop}
        setTeardropPeak={setTeardropPeak}
        setPlacementMode={setPlacementMode}
        removeLastSpot={removeLastSpot}
        clearSpots={clearSpots}
        toggleReversed={toggleReversed}
      />
    </ToolHudShell>
  );
}

function HoleHudBody({
  placementKind,
  placed,
  purpose,
  size,
  kind,
  clearanceFit,
  selfTapFit,
  tapStandard,
  tapEntryId,
  insertId,
  pressItemId,
  pressFit,
  printTol,
  printProfile,
  depthMode,
  depth,
  diameter,
  headDiameter,
  headDepth,
  countersinkAngle,
  xray,
  chartOpen,
  chartTab,
  advancedOpen,
  offsetMode,
  offset,
  drillPoint,
  teardrop,
  teardropPeak,
  placementMode,
  spotCount,
  reversed,
  hot,
  diameterHot,
  depthRef,
  diameterRef,
  setHot,
  setDiameterHot,
  setPurpose,
  setSize,
  setKind,
  setClearanceFit,
  setSelfTapFit,
  setTapStandard,
  setTapEntryId,
  setInsertId,
  setPressItemId,
  setPressFit,
  setPrintTol,
  setDepthMode,
  setDepth,
  setDiameter,
  setHeadDiameter,
  setHeadDepth,
  setCountersinkAngle,
  setXray,
  setChartOpen,
  setChartTab,
  setAdvancedOpen,
  applyChartEntry,
  setOffsetMode,
  setOffset,
  setDrillPoint,
  setTeardrop,
  setTeardropPeak,
  setPlacementMode,
  removeLastSpot,
  clearSpots,
  toggleReversed,
}: {
  placementKind: string | null;
  placed: boolean;
  purpose: HolePurpose;
  size: (typeof HOLE_SIZES)[number];
  kind: HoleKind;
  clearanceFit: ClearanceFit;
  selfTapFit: SelfTapFit;
  tapStandard: TapStandard;
  tapEntryId: string;
  insertId: string;
  pressItemId: string;
  pressFit: (typeof PRESS_FITS)[number];
  printTol: string;
  printProfile: NonNullable<ReturnType<typeof resolveToolPrintContext>>['profile'] | null;
  depthMode: 'through' | 'blind';
  depth: string;
  diameter: string;
  headDiameter: string;
  headDepth: string;
  countersinkAngle: string;
  xray: boolean;
  chartOpen: boolean;
  chartTab: ChartTab;
  advancedOpen: boolean;
  offsetMode: (typeof OFFSET_MODES)[number];
  offset: string;
  drillPoint: DrillPoint;
  teardrop: HoleTeardropMode;
  teardropPeak: number;
  placementMode: 'single' | 'multiple';
  spotCount: number;
  reversed: boolean;
  hot: boolean;
  diameterHot: boolean;
  depthRef: React.RefObject<HTMLInputElement | null>;
  diameterRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  setDiameterHot: (hot: boolean) => void;
  setPurpose: (purpose: HolePurpose) => void;
  setSize: (size: (typeof HOLE_SIZES)[number]) => void;
  setKind: (kind: HoleKind) => void;
  setClearanceFit: (fit: ClearanceFit) => void;
  setSelfTapFit: (fit: SelfTapFit) => void;
  setTapStandard: (standard: TapStandard) => void;
  setTapEntryId: (id: string) => void;
  setInsertId: (id: string) => void;
  setPressItemId: (id: string) => void;
  setPressFit: (fit: (typeof PRESS_FITS)[number]) => void;
  setPrintTol: (tol: string) => void;
  setDepthMode: (mode: 'through' | 'blind') => void;
  setDepth: (value: string, source: 'type' | 'drag') => void;
  setDiameter: (value: string, source: 'type' | 'drag') => void;
  setHeadDiameter: (value: string) => void;
  setHeadDepth: (value: string) => void;
  setCountersinkAngle: (value: string) => void;
  setXray: (xray: boolean) => void;
  setChartOpen: (open: boolean) => void;
  setChartTab: (tab: ChartTab) => void;
  setAdvancedOpen: (open: boolean) => void;
  applyChartEntry: (
    diameterMm: number,
    opts?: { depthMm?: number; blind?: boolean; kind?: HoleKind; purpose?: HolePurpose; size?: (typeof HOLE_SIZES)[number] },
  ) => void;
  setOffsetMode: (mode: (typeof OFFSET_MODES)[number]) => void;
  setOffset: (value: string, source: 'type' | 'drag') => void;
  setDrillPoint: (point: DrillPoint) => void;
  setTeardrop: (mode: HoleTeardropMode) => void;
  setTeardropPeak: (peak: number) => void;
  setPlacementMode: (mode: 'single' | 'multiple') => void;
  removeLastSpot: () => void;
  clearSpots: () => void;
  toggleReversed: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const compactInputStyle: CSSProperties = {
    ...adaptiveInputStyle(layout, 24, ''),
    width: 0,
    minWidth: 0,
    flex: 1,
  };

  const preset = holePreset(size, kind);
  const diaNum = Number(diameter.replace(/mm$/i, '')) || preset.diameter;
  const depthNum = Number(depth.replace(/mm$/i, '')) || 10;
  const tolNum = Number(printTol.trim()) || 0;
  const autoHeadDia = headDiameterForHole(preset, diaNum);
  const seatKind: HoleKind = kind === 'heatset' ? 'clearance' : kind;

  const tapOptions = useMemo(() => tapEntriesFor(tapStandard), [tapStandard]);
  const activeTap = useMemo(
    () => TAP_DRILL_TABLE.find((e) => e.id === tapEntryId) ?? tapOptions[0],
    [tapEntryId, tapOptions],
  );
  const activeInsert = useMemo(
    () => HEATSET_INSERTS.find((e) => e.id === insertId) ?? HEATSET_INSERTS[3],
    [insertId],
  );
  const activePress = useMemo(
    () => PRESSFIT_ITEMS.find((e) => e.id === pressItemId) ?? PRESSFIT_ITEMS[2],
    [pressItemId],
  );

  const stepDiameter = (dir: -1 | 1) => {
    const step = diaNum < 6 ? 0.1 : 0.25;
    const next = Math.max(0.2, Math.round((diaNum + dir * step) * 100) / 100);
    setDiameter(formatSketchMm(next), 'type');
  };
  const stepDepth = (dir: -1 | 1) => {
    const step = depthNum < 10 ? 0.5 : 1;
    const next = Math.max(0.2, Math.round((depthNum + dir * step) * 100) / 100);
    setDepth(formatSketchMm(next), 'type');
  };
  const stepTol = (dir: -1 | 1) => {
    const next = Math.round((tolNum + dir * 0.05) * 100) / 100;
    setPrintTol(next === 0 ? '0' : formatSketchMm(next));
  };
  const stepOffset = (dir: -1 | 1) => {
    const cur = Number(offset.replace(/mm$/i, '')) || 0;
    const next = Math.max(0, Math.round((cur + dir * 0.5) * 100) / 100);
    setOffset(formatSketchMm(next), 'type');
  };

  const statusText =
    placementMode === 'multiple' && spotCount > 0
      ? spotCount === 1
        ? t('hud.hole.statusHolesOne', { count: spotCount })
        : t('hud.hole.statusHolesMany', { count: spotCount })
      : placementKind === 'onSketch'
        ? t('hud.hole.statusSketchLine')
        : placementKind === 'sketchPoint'
          ? t('hud.hole.statusSketchPoint')
          : placed
            ? t('hud.common.face')
            : t('hud.hole.statusClickFace');

  const guidanceText = useMemo(() => {
    if (purpose === 'selftap') {
      return t('hud.hole.guidanceSelfTap', {
        size,
        fit: t(SELFTAP_KEYS[selfTapFit].labelKey).toLowerCase(),
        dia: formatMmShort(diaNum),
        boss: formatMmShort(preset.minBossOd ?? diaNum * 2.3),
      });
    }
    if (purpose === 'tap' && activeTap) {
      return t('hud.hole.guidanceTap', {
        label: activeTap.label,
        drill: activeTap.drillName,
        pct: activeTap.engagementPct,
      });
    }
    if (purpose === 'insert' && activeInsert) {
      return t('hud.hole.guidanceInsert', {
        pilot: formatMmShort(activeInsert.pilotMm),
        depth: formatMmShort(activeInsert.depthMm),
        boss: formatMmShort(activeInsert.minBossOdMm),
        note: activeInsert.note,
      });
    }
    if (purpose === 'pressfit' && activePress) {
      const off = PRESS_FIT_OFFSET_MM[pressFit];
      const sign = off >= 0 ? `+${off.toFixed(2)}` : off.toFixed(2);
      return t('hud.hole.guidancePress', {
        od: formatMmShort(activePress.nominalOdMm),
        sign,
        boss: formatMmShort(activePress.minBossOdMm),
      });
    }
    if (purpose === 'clearance') {
      return t('hud.hole.guidanceClearance', {
        fit: t(CLEARANCE_KEYS[clearanceFit].labelKey).toLowerCase(),
        boss: formatMmShort(preset.minBossOd ?? diaNum * 2.2),
      });
    }
    return t('hud.hole.guidanceCustom', { dia: formatMmShort(diaNum) });
  }, [purpose, size, selfTapFit, activeTap, activeInsert, activePress, pressFit, clearanceFit, preset.minBossOd, diaNum, t]);

  return (
    <>
      {/* Step badge + X-Ray toggle */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <HudSteps ariaLabel={t('hud.hole.selectionStepAria')}>
            <span
              data-step-state={placed ? 'done' : 'active'}
              style={hudStepSegmentStateStyle('solid', !placed, placed, false, true)}
            >
              <span
                aria-required={!placed ? true : undefined}
                style={{
                  ...hudStepHitStateBtnStyle('solid', !placed, placed),
                  cursor: 'default',
                }}
                title={
                  placed
                    ? t('hud.hole.stepDoneTip')
                    : t('hud.hole.stepReqTip')
                }
              >
                <HudStepBadge step={1} active={!placed} done={placed} />
                <HudStepLabelValue
                  label="Placement"
                  value={placed ? statusText : null}
                  emptyText={statusText}
                  isVertical={layout === 'vertical'}
                />
              </span>
            </span>
          </HudSteps>
        </div>
        <button
          type="button"
          aria-pressed={xray}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setXray(!xray)}
          title={t('hud.hole.xrayTitle')}
          style={{
            ...adaptiveModeBtnStyle('solid', xray, layout),
            flex: '0 0 auto',
            height: 30,
            fontSize: 10.5,
            padding: '0 8px',
            whiteSpace: 'nowrap',
          }}
        >
          {t('hud.common.xray')}
        </button>
      </div>

      {/* Purpose */}
      <HudSection title={t('hud.hole.purpose')} divided={false}>
        <HudSegmented connected ariaLabel={t('hud.hole.purposeAria')}>
          {PURPOSES.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={purpose === item.value}
              title={t(item.titleKey)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPurpose(item.value)}
              style={{
                ...adaptiveModeBtnStyle('solid', purpose === item.value, layout),
                height: 28,
                fontSize: 10.5,
                padding: '0 2px',
              }}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      {/* Purpose-specific selector */}
      {purpose === 'clearance' && (
        <div style={{ display: 'grid', gridTemplateColumns: '90px minmax(0, 1fr)', gap: 6, alignItems: 'end' }}>
          <HudSection title={t('hud.common.size')} divided={false}>
            <select
              aria-label={t('hud.hole.sizeAria')}
              value={size}
              onChange={(e) => setSize(e.target.value as (typeof HOLE_SIZES)[number])}
              style={selectStyle}
            >
              {HOLE_SIZES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </HudSection>
          <HudSection title={t('hud.hole.fit')} divided={false}>
            <HudSegmented connected ariaLabel={t('hud.hole.clearanceFitAria')}>
              {CLEARANCE_FITS.map((fit) => (
                <button
                  key={fit}
                  type="button"
                  aria-pressed={clearanceFit === fit}
                  title={t(CLEARANCE_KEYS[fit].titleKey)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setClearanceFit(fit)}
                  style={{
                    ...adaptiveModeBtnStyle('solid', clearanceFit === fit, layout),
                    height: 26,
                    fontSize: 10.5,
                    padding: '0 3px',
                  }}
                >
                  {t(CLEARANCE_KEYS[fit].labelKey)}
                </button>
              ))}
            </HudSegmented>
          </HudSection>
        </div>
      )}

      {purpose === 'selftap' && (
        <div style={{ display: 'grid', gridTemplateColumns: '90px minmax(0, 1fr)', gap: 6, alignItems: 'end' }}>
          <HudSection title={t('hud.hole.screwSize')} divided={false}>
            <select
              aria-label={t('hud.hole.selfTapSizeAria')}
              value={size}
              onChange={(e) => setSize(e.target.value as (typeof HOLE_SIZES)[number])}
              style={selectStyle}
            >
              {HOLE_SIZES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </HudSection>
          <HudSection title={t('hud.hole.plasticGrip')} divided={false}>
            <HudSegmented connected ariaLabel={t('hud.hole.selfTapFitAria')}>
              {SELFTAP_FITS.map((fit) => (
                <button
                  key={fit}
                  type="button"
                  aria-pressed={selfTapFit === fit}
                  title={t(SELFTAP_KEYS[fit].titleKey)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setSelfTapFit(fit)}
                  style={{
                    ...adaptiveModeBtnStyle('solid', selfTapFit === fit, layout),
                    height: 26,
                    fontSize: 10.5,
                    padding: '0 3px',
                  }}
                >
                  {t(SELFTAP_KEYS[fit].labelKey)}
                </button>
              ))}
            </HudSegmented>
          </HudSection>
        </div>
      )}

      {purpose === 'tap' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <HudSegmented connected ariaLabel={t('hud.hole.tapStdAria')}>
            {TAP_STANDARDS.map((std) => (
              <button
                key={std.value}
                type="button"
                aria-pressed={tapStandard === std.value}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setTapStandard(std.value)}
                style={{
                  ...adaptiveModeBtnStyle('solid', tapStandard === std.value, layout),
                  height: 26,
                  fontSize: 10,
                  padding: '0 2px',
                }}
              >
                {std.labelKey ? t(std.labelKey) : std.literal}
              </button>
            ))}
          </HudSegmented>
          <select
            aria-label={t('hud.hole.tapSizeAria')}
            value={tapEntryId}
            onChange={(e) => setTapEntryId(e.target.value)}
            style={selectStyle}
          >
            {tapOptions.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label} — Ø{entry.tapDrillMm} mm ({entry.drillName}, {entry.engagementPct}%)
              </option>
            ))}
          </select>
        </div>
      )}

      {purpose === 'insert' && (
        <HudSection title={t('hud.hole.heatsetInsert')} divided={false}>
          <select
            aria-label={t('hud.hole.heatsetAria')}
            value={insertId}
            onChange={(e) => setInsertId(e.target.value)}
            style={selectStyle}
          >
            {HEATSET_INSERTS.map((ins) => (
              <option key={ins.id} value={ins.id}>
                {ins.label} — Ø{ins.pilotMm} × {ins.depthMm} mm
              </option>
            ))}
          </select>
        </HudSection>
      )}

      {purpose === 'pressfit' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <select
            aria-label={t('hud.hole.pressHardwareAria')}
            value={pressItemId}
            onChange={(e) => setPressItemId(e.target.value)}
            style={selectStyle}
          >
            {PRESSFIT_ITEMS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} — OD {item.nominalOdMm} mm
              </option>
            ))}
          </select>
          <HudSegmented connected ariaLabel={t('hud.hole.pressClassAria')}>
            {PRESS_FITS.map((fit) => (
              <button
                key={fit}
                type="button"
                aria-pressed={pressFit === fit}
                title={t(PRESS_FIT_KEYS[fit].titleKey)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setPressFit(fit)}
                style={{
                  ...adaptiveModeBtnStyle('solid', pressFit === fit, layout),
                  height: 26,
                  fontSize: 9.5,
                  padding: '0 2px',
                }}
              >
                {t(PRESS_FIT_KEYS[fit].labelKey)}
              </button>
            ))}
          </HudSegmented>
        </div>
      )}

      {/* 3D-Print Compensation */}
      {purpose !== 'custom' && (
        <HudSection title={t('hud.hole.printTol')} divided={false}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 82px', gap: 5, alignItems: 'center' }}>
            <HudSegmented connected ariaLabel={t('hud.hole.printTolPresetAria')}>
              {PRINT_TOL_PRESETS.map((p) => {
                const activeTol = Math.abs(tolNum - p.mm) < 1e-4;
                const tolTitleKey = PRINT_TOL_TITLE_KEYS[p.id];
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={activeTol}
                    title={tolTitleKey ? t(tolTitleKey) : p.title}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setPrintTol(String(p.mm))}
                    style={{
                      ...adaptiveModeBtnStyle('solid', activeTol, layout),
                      height: 26,
                      fontSize: 10,
                      padding: '0 2px',
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}
            </HudSegmented>
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
              <input
                aria-label={t('hud.hole.printTolInputAria')}
                value={printTol}
                onChange={(e) => setPrintTol(e.target.value)}
                placeholder="0"
                style={compactInputStyle}
              />
              <InlineStepper
                upLabel={t('hud.hole.incTolAria')}
                downLabel={t('hud.hole.decTolAria')}
                onUp={() => stepTol(1)}
                onDown={() => stepTol(-1)}
              />
            </div>
          </div>
          {printProfile && (
            <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
              {(
                [
                  [
                    t('hud.hole.chipPrinter', { mm: printProfile.printer.xyToleranceMm }),
                    printProfile.printer.xyToleranceMm,
                    t('hud.hole.chipPrinterTitle', {
                      name: printProfile.printer.name,
                      mm: printProfile.printer.xyToleranceMm,
                    }),
                  ],
                  ...(profileMaterials(printProfile).length > 0
                    ? ([
                        [
                          t('hud.hole.chipSnug', { mm: printProfile.material.clearanceSnugMm }),
                          printProfile.material.clearanceSnugMm,
                          t('hud.hole.chipSnugTitle', {
                            name: printProfile.material.name,
                            mm: printProfile.material.clearanceSnugMm,
                          }),
                        ],
                        [
                          t('hud.hole.chipStd', { mm: printProfile.material.clearanceStandardMm }),
                          printProfile.material.clearanceStandardMm,
                          t('hud.hole.chipStdTitle', {
                            name: printProfile.material.name,
                            mm: printProfile.material.clearanceStandardMm,
                          }),
                        ],
                      ] as const)
                    : []),
                ] as const
              ).map(([label, mm, title]) => {
                const activeChip = Math.abs(tolNum - mm) < 1e-4;
                return (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={activeChip}
                    title={title}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setPrintTol(String(mm))}
                    style={{
                      ...adaptiveModeBtnStyle('solid', activeChip, layout),
                      flex: 1,
                      fontSize: 9.5,
                      padding: '3px 4px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </HudSection>
      )}

      {/* Diameter & Depth row */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6, alignItems: 'end' }}>
        <HudSection title={t('hud.common.diameter')} divided={false}>
          <label style={{ ...adaptiveFieldBoxStyle('solid', diameterHot, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
            <VariableOfferInput
              ref={diameterRef}
              value={diameter.replace(/mm$/i, '')}
              placeholder="0"
              aria-label={t('hud.hole.diaAria')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setDiameterHot(true)}
              onBlur={() => setDiameterHot(false)}
              onChange={(event) => setDiameter(event.target.value, 'type')}
              style={compactInputStyle}
            />
            <LengthUnitLabel style={hudUnitStyle} />
            <InlineStepper
              upLabel={t('hud.hole.incDiaAria')}
              downLabel={t('hud.hole.decDiaAria')}
              onUp={() => stepDiameter(1)}
              onDown={() => stepDiameter(-1)}
            />
          </label>
        </HudSection>

        <HudSection title={t('hud.hole.depthMode')} divided={false}>
          <HudSegmented connected ariaLabel={t('hud.hole.depthAria')}>
            <button
              type="button"
              aria-pressed={depthMode === 'through'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setDepthMode('through')}
              style={{ ...adaptiveModeBtnStyle('solid', depthMode === 'through', layout), height: 26, fontSize: 11, padding: '0 3px' }}
            >
              {t('hud.hole.through')}
            </button>
            <button
              type="button"
              aria-pressed={depthMode === 'blind'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setDepthMode('blind')}
              style={{ ...adaptiveModeBtnStyle('solid', depthMode === 'blind', layout), height: 26, fontSize: 11, padding: '0 3px' }}
            >
              {t('hud.hole.blind')}
            </button>
          </HudSegmented>
        </HudSection>
      </div>

      {/* Blind depth + Flip direction */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {depthMode === 'blind' ? (
          <label style={{ ...adaptiveFieldBoxStyle('solid', hot, layout), display: 'flex', alignItems: 'center', gap: 2, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 10.5, color: cssVar('text-faint'), paddingLeft: 4 }}>{t('hud.common.depth')}</span>
            <VariableOfferInput
              ref={depthRef}
              value={depth.replace(/mm$/i, '')}
              placeholder="0"
              aria-label={t('hud.hole.depthMmAria')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setHot(true)}
              onBlur={() => setHot(false)}
              onChange={(event) => setDepth(event.target.value, 'type')}
              style={compactInputStyle}
            />
            <LengthUnitLabel style={hudUnitStyle} />
            <InlineStepper
              upLabel={t('hud.hole.incDepthAria')}
              downLabel={t('hud.hole.decDepthAria')}
              onUp={() => stepDepth(1)}
              onDown={() => stepDepth(-1)}
            />
          </label>
        ) : (
          <div style={{ flex: 1, fontSize: 11, color: cssVar('text-faint') }}>{t('hud.hole.cutsThrough')}</div>
        )}
        <button
          type="button"
          aria-pressed={reversed}
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggleReversed}
          title={t('hud.hole.flipDrillTitle')}
          style={{ ...adaptiveModeBtnStyle('solid', reversed, layout), flexShrink: 0, fontSize: 11, padding: '4px 9px' }}
        >
          {t('hud.common.flip')}
        </button>
      </div>

      {/* Guidance / Spec summary */}
      <div style={specNoteStyle}>{guidanceText}</div>

      {/* Seat / Shape (Simple / Counterbore / Countersink) */}
      <HudSection title={t('hud.hole.seatShape')} divided={false}>
        <HudSegmented connected ariaLabel={t('hud.hole.seatShapeAria')}>
          {SEAT_OPTIONS.map((item) => {
            const activeSeat = seatKind === item.kind;
            const seatLabel = t(item.labelKey);
            return (
              <button
                key={item.kind}
                type="button"
                aria-label={seatLabel}
                aria-pressed={activeSeat}
                title={t(item.titleKey)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setKind(item.kind)}
                style={{
                  ...adaptiveModeBtnStyle('solid', activeSeat, layout),
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 2,
                  padding: '4px 4px',
                  height: 44,
                  minHeight: 44,
                  fontSize: 10.5,
                }}
              >
                <svg width="26" height="20" viewBox="0 0 26 22" aria-hidden="true">
                  <path d={item.path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
                </svg>
                <span>{seatLabel}</span>
              </button>
            );
          })}
        </HudSegmented>
      </HudSection>

      {/* 3D-Print Teardrop Roof (for support-free horizontal bores) */}
      {(printProfile || teardrop !== 'off') && (
        <HudSection title={t('hud.hole.printRoof')} divided={false}>
          <HudSegmented connected ariaLabel={t('hud.hole.printRoofAria')}>
            {(
              [
                ['off', t('hud.common.round'), t('hud.hole.roofRoundTitle')],
                ['peak', t('hud.hole.roofTeardrop'), t('hud.hole.roofTeardropTitle')],
              ] as const
            ).map(([mode, label, title]) => {
              const isSelected = mode === 'off' ? teardrop === 'off' : teardrop !== 'off';
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={isSelected}
                  title={title}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setTeardrop(mode)}
                  style={{
                    ...adaptiveModeBtnStyle('solid', isSelected, layout),
                    height: 26,
                    fontSize: 10.5,
                    padding: '0 4px',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </HudSegmented>
          {teardrop !== 'off' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
              <span style={{ fontSize: 10.5, color: cssVar('text-muted'), whiteSpace: 'nowrap' }}>{t('hud.hole.arch')}</span>
              <input
                type="range"
                aria-label={t('hud.hole.archAria')}
                min={0}
                max={100}
                step={1}
                value={Math.round(teardropPeak * 100)}
                onChange={(e) => setTeardropPeak(Number(e.target.value) / 100)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  accentColor: cssVar('palette-solid'),
                  cursor: 'pointer',
                  height: 16,
                }}
              />
              <span
                style={{
                  fontSize: 11,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  color: cssVar('text'),
                  width: 34,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {Math.round(teardropPeak * 100)}%
              </span>
            </div>
          )}
        </HudSection>
      )}

      {/* Editable Counterbore / Countersink dims */}
      {seatKind === 'counterbore' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6 }}>
          <HudSection title={t('hud.hole.headDia')} divided={false}>
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <VariableOfferInput
                aria-label={t('hud.hole.cboreHeadDiaAria')}
                value={headDiameter}
                onChange={(e) => setHeadDiameter(e.target.value)}
                placeholder={formatMmShort(autoHeadDia)}
                style={compactInputStyle}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </div>
          </HudSection>
          <HudSection title={t('hud.hole.headDepth')} divided={false}>
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <VariableOfferInput
                aria-label={t('hud.hole.cboreHeadDepthAria')}
                value={headDepth}
                onChange={(e) => setHeadDepth(e.target.value)}
                placeholder={formatMmShort(preset.headDepth ?? 3.5)}
                style={compactInputStyle}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </div>
          </HudSection>
        </div>
      )}

      {seatKind === 'countersink' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6 }}>
          <HudSection title={t('hud.hole.headDia')} divided={false}>
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <VariableOfferInput
                aria-label={t('hud.hole.csinkHeadDiaAria')}
                value={headDiameter}
                onChange={(e) => setHeadDiameter(e.target.value)}
                placeholder={formatMmShort(autoHeadDia)}
                style={compactInputStyle}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </div>
          </HudSection>
          <HudSection title={t('hud.common.angle')} divided={false}>
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <input
                aria-label={t('hud.hole.csinkAngleAria')}
                value={countersinkAngle}
                onChange={(e) => setCountersinkAngle(e.target.value)}
                placeholder={String(COUNTERSINK_ANGLE)}
                style={compactInputStyle}
              />
              <span style={hudUnitStyle}>°</span>
            </div>
          </HudSection>
        </div>
      )}

      {/* Placement mode */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <HudSegmented connected ariaLabel={t('hud.hole.placementAria')}>
            <button
              type="button"
              aria-pressed={placementMode === 'single'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPlacementMode('single')}
              style={{ ...adaptiveModeBtnStyle('solid', placementMode === 'single', layout), height: 26, fontSize: 11, padding: '0 6px' }}
            >
              {t('hud.hole.single')}
            </button>
            <button
              type="button"
              aria-pressed={placementMode === 'multiple'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPlacementMode('multiple')}
              style={{ ...adaptiveModeBtnStyle('solid', placementMode === 'multiple', layout), height: 26, fontSize: 11, padding: '0 6px' }}
            >
              {spotCount > 1 ? t('hud.hole.multipleCount', { count: spotCount }) : t('hud.hole.multiple')}
            </button>
          </HudSegmented>
        </div>
        {placementMode === 'multiple' && spotCount > 0 && (
          <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={removeLastSpot}
              title={t('hud.hole.popTitle')}
              style={{ ...adaptiveModeBtnStyle('solid', false, layout), fontSize: 10.5, padding: '4px 6px' }}
            >
              {t('hud.hole.pop')}
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearSpots}
              title={t('hud.hole.clearSpotsTitle')}
              style={{ ...adaptiveModeBtnStyle('solid', false, layout), fontSize: 10.5, padding: '4px 6px' }}
            >
              {t('hud.common.clear')}
            </button>
          </div>
        )}
      </div>

      {/* Collapsible toggles: Drill & Tap Table + Advanced */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <button
          type="button"
          aria-expanded={chartOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setChartOpen(!chartOpen)}
          style={{
            ...adaptiveModeBtnStyle('solid', chartOpen, layout),
            fontSize: 10.5,
            padding: '4px 6px',
          }}
        >
          {chartOpen ? t('hud.hole.chartOpen') : t('hud.hole.chartClosed')}
        </button>
        <button
          type="button"
          aria-expanded={advancedOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setAdvancedOpen(!advancedOpen)}
          style={{
            ...adaptiveModeBtnStyle('solid', advancedOpen, layout),
            fontSize: 10.5,
            padding: '4px 6px',
          }}
        >
          {advancedOpen ? t('hud.hole.advancedOpen') : t('hud.hole.advancedClosed')}
        </button>
      </div>

      {/* Reference Drill & Tap Table */}
      {chartOpen && (
        <div
          style={{
            border: `1px solid ${cssVar('border')}`,
            borderRadius: 6,
            background: cssVar('chrome'),
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          <HudSegmented connected ariaLabel={t('hud.hole.chartAria')}>
            {([
              ['metric', t('hud.hole.chartMetric')],
              ['imperial', t('hud.hole.chartImperial')],
              ['inserts', t('hud.hole.chartInserts')],
              ['press', t('hud.hole.chartPress')],
              ['drills', t('hud.hole.chartDrills')],
            ] as const).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                aria-pressed={chartTab === tab}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setChartTab(tab)}
                style={{
                  ...adaptiveModeBtnStyle('solid', chartTab === tab, layout),
                  height: 26,
                  fontSize: 9.5,
                  padding: '0 2px',
                }}
              >
                {label}
              </button>
            ))}
          </HudSegmented>
          <div className="gcad-tool-hud-scroll" style={{ maxHeight: 168, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
            {(chartTab === 'metric' || chartTab === 'imperial') &&
              TAP_DRILL_TABLE.filter((e) =>
                chartTab === 'metric'
                  ? e.standard === 'metric-coarse' || e.standard === 'metric-fine'
                  : e.standard === 'unc' || e.standard === 'unf',
              ).map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setTapEntryId(entry.id)}
                  title={t('hud.hole.chartTapTitle', { label: entry.label, mm: entry.tapDrillMm })}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto auto',
                    gap: 6,
                    padding: '3px 5px',
                    borderRadius: 4,
                    border: 'none',
                    background: tapEntryId === entry.id && purpose === 'tap' ? cssVar('accent') : 'transparent',
                    color: tapEntryId === entry.id && purpose === 'tap' ? cssVar('accent-text') : cssVar('text'),
                    fontSize: 10.5,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{entry.label}</span>
                  <span>Ø{entry.tapDrillMm} ({entry.drillName})</span>
                  <span style={{ opacity: 0.75 }}>{entry.engagementPct}%</span>
                </button>
              ))}
            {chartTab === 'inserts' &&
              HEATSET_INSERTS.map((ins) => (
                <button
                  key={ins.id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setInsertId(ins.id)}
                  title={t('hud.hole.chartInsertTitle', { label: ins.label, pilot: ins.pilotMm, depth: ins.depthMm })}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto auto',
                    gap: 6,
                    padding: '3px 5px',
                    borderRadius: 4,
                    border: 'none',
                    background: insertId === ins.id && purpose === 'insert' ? cssVar('accent') : 'transparent',
                    color: insertId === ins.id && purpose === 'insert' ? cssVar('accent-text') : cssVar('text'),
                    fontSize: 10.5,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{ins.label}</span>
                  <span>Ø{ins.pilotMm}×{ins.depthMm}</span>
                  <span style={{ opacity: 0.75 }}>{t('hud.hole.chartBoss', { mm: ins.minBossOdMm })}</span>
                </button>
              ))}
            {chartTab === 'press' &&
              PRESSFIT_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setPressItemId(item.id)}
                  title={t('hud.hole.chartPressTitle', { label: item.label })}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto auto',
                    gap: 6,
                    padding: '3px 5px',
                    borderRadius: 4,
                    border: 'none',
                    background: pressItemId === item.id && purpose === 'pressfit' ? cssVar('accent') : 'transparent',
                    color: pressItemId === item.id && purpose === 'pressfit' ? cssVar('accent-text') : cssVar('text'),
                    fontSize: 10.5,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{item.label}</span>
                  <span>OD {item.nominalOdMm}</span>
                  <span style={{ opacity: 0.75 }}>×{item.depthMm}</span>
                </button>
              ))}
            {chartTab === 'drills' &&
              STANDARD_DRILL_TABLE.map((drill) => (
                <button
                  key={`${drill.group}-${drill.name}`}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyChartEntry(drill.diameterMm, { purpose: 'custom' })}
                  title={t('hud.hole.chartDrillTitle', { mm: drill.diameterMm, name: drill.name })}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto auto',
                    gap: 6,
                    padding: '3px 5px',
                    borderRadius: 4,
                    border: 'none',
                    background: 'transparent',
                    color: cssVar('text'),
                    fontSize: 10.5,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{drill.name}</span>
                  <span>Ø{drill.diameterMm} mm</span>
                  <span style={{ opacity: 0.65, textTransform: 'capitalize' }}>{drill.group}</span>
                </button>
              ))}
          </div>
        </div>
      )}

      {/* Advanced: Drill Point & Start Offset */}
      {advancedOpen && (
        <div
          style={{
            border: `1px solid ${cssVar('border')}`,
            borderRadius: 6,
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <HudSection title={t('hud.hole.drillPoint')} divided={false}>
            <HudSegmented connected ariaLabel={t('hud.hole.drillPointAria')}>
              {DRILL_POINTS.map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={drillPoint === item}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setDrillPoint(item)}
                  style={{ ...adaptiveModeBtnStyle('solid', drillPoint === item, layout), height: 26, fontSize: 11, padding: '0 4px' }}
                >
                  {item === 'flat' ? t('hud.hole.flat') : `${item}°`}
                </button>
              ))}
            </HudSegmented>
          </HudSection>

          <HudSection title={t('hud.hole.startOffset')} divided={false}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <HudSegmented connected ariaLabel={t('hud.hole.startOffsetAria')}>
                {OFFSET_MODES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={offsetMode === item}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setOffsetMode(item)}
                    style={{ ...adaptiveModeBtnStyle('solid', offsetMode === item, layout), height: 26, fontSize: 11, padding: '0 4px' }}
                  >
                    {item === 'none' ? t('hud.hole.atFace') : t('hud.hole.belowFace')}
                  </button>
                ))}
              </HudSegmented>
              {offsetMode === 'offset' && (
                <>
                  <label style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 10.5, color: '#f5c451', paddingLeft: 4 }}>{t('hud.common.offset')}</span>
                    <VariableOfferInput
                      value={offset.replace(/mm$/i, '')}
                      placeholder="0"
                      aria-label={t('hud.hole.offsetAria')}
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => setOffset(event.target.value, 'type')}
                      style={compactInputStyle}
                    />
                    <LengthUnitLabel style={hudUnitStyle} />
                    <InlineStepper
                      upLabel={t('hud.hole.incOffsetAria')}
                      downLabel={t('hud.hole.decOffsetAria')}
                      onUp={() => stepOffset(1)}
                      onDown={() => stepOffset(-1)}
                    />
                  </label>
                  <div style={{ fontSize: 10.5, color: '#f5c451', lineHeight: 1.3 }}>
                    {t('hud.hole.offsetNote')}
                  </div>
                </>
              )}
            </div>
          </HudSection>
        </div>
      )}

      <HudActions>
        <button
          type="submit"
          disabled={!placed && spotCount === 0}
          style={{
            ...hudCommitBtnStyle('solid'),
            height: 26,
            padding: '0 11px',
            ...(!placed && spotCount === 0 ? { opacity: 0.5, cursor: 'not-allowed' } : {}),
          }}
          title={!placed && spotCount === 0 ? t('hud.hole.clickFirst') : t('hud.hole.applyEnter')}
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}
