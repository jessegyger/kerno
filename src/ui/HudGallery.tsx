/**
 * Interactive HUD Layout Gallery (`?hud-gallery`).
 *
 * Renders the **actual** `<ToolHudShell>` for every plugin tool (all 23+ declarative
 * plugins) AND every native tool HUD (`Extrude`, `Fillet`, `Chamfer`, `Hole`, `Thread`,
 * `Move`, `Text`, `Construction Plane`) — with real drag dots, real mobile Calculator
 * numpad button, real mobile header tab switcher, real Reset/Close, and real resize
 * handles — across Desktop Floating, Mobile Portrait 390px, and Bottom Landscape 760px.
 *
 * Use Left/Right arrow keys or the Search box to inspect any tool instantaneously.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  ArrowLeft,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Moon,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { useConstructionPlaneStore } from '../construction/constructionPlaneSession';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import { matchesPluginCondition } from '../plugins/condition';
import { compilePluginSource, defaultPluginInputValues } from '../plugins/loader';
import { PluginHudBody, pluginHudCategory } from '../plugins/PluginHud';
import { usePluginStore } from '../plugins/registry';
import type { PluginPickMode } from '../plugins/session';
import type {
  KernoPluginDef,
  PluginAlignPickValue,
  PluginAxisValue,
  PluginBodyValue,
  PluginEdgeValue,
  PluginFaceValue,
  PluginInputDef,
  PluginPathValue,
  PluginPlaneValue,
  PluginPointPairValue,
  PluginPointValue,
  PluginProfileValue,
} from '../plugins/types';
import { useMeasureStore } from '../measure/measureSession';
import { usePhysicsStore } from '../physics/physicsSession';
import { useOverhangStore } from '../print/overhangAnalysis';
import { usePrintOrientationStore } from '../print/printOrientationSession';
import { useAssetPlaceStore } from '../sketch/assetPlaceSession';
import type { CircleMode } from '../sketch/circle';
import { useSketchPatternPathStore } from '../sketch/patternPathSession';
import { useSketchStore } from '../sketch/store';
import { useTextSession } from '../sketch/textSession';
import { useCalibrateStore } from '../solid/calibrateSession';
import { useChamferStore } from '../solid/chamferSession';
import { useFilletStore } from '../solid/filletSession';
import { useHoleStore } from '../solid/holeSession';
import { useMoveStore } from '../solid/moveSession';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';
import { useExtrudeStore } from '../solid/session';
import { useThreadStore } from '../solid/threadSession';
import { AppearanceHud } from './AppearanceHud';
import { useAppearanceStore } from './appearanceSession';
import { AssetPlaceHud } from './AssetPlaceHud';
import { CalibrateHud } from './CalibrateHud';
import { ChamferHud } from './ChamferHud';
import { ConstructionPlaneHud } from './ConstructionPlaneHud';
import { ExtrudeHud } from './ExtrudeHud';
import { FilletHud } from './FilletHud';
import { HoleHud } from './HoleHud';
import { LineToolHud } from './LineToolHud';
import { MeasureHud } from './MeasureHud';
import { MoveHud } from './MoveHud';
import { OverhangHud } from './OverhangHud';
import { PhysicsHud } from './PhysicsHud';
import { PrintOrientationHud } from './PrintOrientationHud';
import { SectionAnalysisHud } from './SectionAnalysisHud';
import { SketchPatternPathHud } from './SketchPatternPathHud';
import { TextHud } from './TextHud';
import { ThreadHud } from './ThreadHud';
import {
  HudGalleryOverrideProvider,
  HudTabs,
  ToolHudShell,
  type HudGalleryOverride,
} from './ToolHudShell';
import { hudAccent, type HudCategory } from './hudStyles';
import { cssVar } from './theme';
import { useThemeStore } from './themeStore';

type GalleryLayoutFilter = 'all' | 'desktop' | 'phone' | 'landscape';
type GallerySourceFilter = 'all' | 'plugin' | 'native';

const GALLERY_STORAGE_KEY = 'kerno-hud-gallery-state';

interface PersistedGalleryState {
  sourceFilter?: GallerySourceFilter;
  categoryFilter?: string;
  layoutFilter?: GalleryLayoutFilter;
  searchQuery?: string;
  nativeFilled?: boolean;
  selectedToolId?: string;
  scrollTop?: number;
}

function loadGalleryState(): PersistedGalleryState {
  try {
    const raw = sessionStorage.getItem(GALLERY_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PersistedGalleryState) : {};
  } catch {
    return {};
  }
}

function saveGalleryState(patch: PersistedGalleryState): void {
  try {
    const prev = loadGalleryState();
    sessionStorage.setItem(GALLERY_STORAGE_KEY, JSON.stringify({ ...prev, ...patch }));
  } catch {
    /* ignore */
  }
}

interface HudMutation {
  id: string;
  label: string;
  subtitle: string;
  values: Record<string, unknown>;
  pickMode: PluginPickMode;
}

interface NativeMutation {
  id: string;
  label: string;
  subtitle: string;
  apply: () => void;
}

interface NativeToolSpec {
  id: string;
  name: string;
  category: 'Solid' | 'Sketch' | 'Construction' | 'Inspect';
  hudCategory: HudCategory;
  description: string;
  widthPx: number;
  mutations: NativeMutation[];
  deactivate: () => void;
  render: () => React.ReactNode;
}

type GalleryEntry =
  | { kind: 'plugin'; id: string; name: string; category: string; hudCategory: HudCategory; description: string; def: KernoPluginDef }
  | { kind: 'native'; id: string; name: string; category: string; hudCategory: HudCategory; description: string; native: NativeToolSpec };

const MOCK_PLANE: PluginPlaneValue = {
  kind: 'datum',
  datum: 'xy',
  origin: [0, 0, 0],
  x: [1, 0, 0],
  y: [0, 1, 0],
  normal: [0, 0, 1],
};

const MOCK_POINT_1: PluginPointValue = { uv: [12.5, -4.0], point: [12.5, -4.0, 0] };
const MOCK_POINT_2: PluginPointValue = { uv: [42.5, 11.0], point: [42.5, 11.0, 0] };

const MOCK_BODY_1: PluginBodyValue = {
  bodyId: 'body_demo_1',
  origin: [0, 0, 0],
  normal: [0, 0, 1],
  x: [1, 0, 0],
  y: [0, 1, 0],
};

const MOCK_BODY_2: PluginBodyValue = {
  bodyId: 'body_demo_2',
  origin: [20, 0, 0],
  normal: [0, 0, 1],
  x: [1, 0, 0],
  y: [0, 1, 0],
};

const MOCK_FACE_1: PluginFaceValue = {
  bodyId: 'body_demo_1',
  faceName: 'F1',
  origin: [0, 0, 20],
  normal: [0, 0, 1],
  x: [1, 0, 0],
  y: [0, 1, 0],
};

const MOCK_FACE_2: PluginFaceValue = {
  bodyId: 'body_demo_1',
  faceName: 'F2',
  origin: [10, 0, 10],
  normal: [1, 0, 0],
  x: [0, 1, 0],
  y: [0, 0, 1],
};

const MOCK_EDGE_1: PluginEdgeValue = { bodyId: 'body_demo_1', edgeName: 'E1' };

const MOCK_AXIS: PluginAxisValue = {
  kind: 'datum',
  datum: 'z',
  label: 'Z Axis',
  origin: [0, 0, 0],
  direction: [0, 0, 1],
};

const MOCK_PATH: PluginPathValue = {
  kind: 'sketch',
  points: [
    [0, 0, 0],
    [25, 0, 0],
    [40, 15, 0],
  ],
  segments: [
    { kind: 'line', a: [0, 0, 0], b: [25, 0, 0] },
    { kind: 'line', a: [25, 0, 0], b: [40, 15, 0] },
  ],
  closed: false,
};

const MOCK_PROFILE_1: PluginProfileValue = {
  kind: 'sketch',
  sketchId: 'sk_demo_1',
  loopKey: 'loop_1',
  uv: [
    [-10, -10],
    [10, -10],
    [10, 10],
    [-10, 10],
  ],
  frame: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
};

const MOCK_PROFILE_2: PluginProfileValue = {
  kind: 'sketch',
  sketchId: 'sk_demo_2',
  loopKey: 'loop_2',
  uv: [
    [-6, -6],
    [6, -6],
    [6, 6],
    [-6, 6],
  ],
  frame: { origin: [0, 0, 30], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
};

const MOCK_POINT_PAIR: PluginPointPairValue = { start: [0, 0, 0], end: [30, 0, 0] };

const MOCK_ALIGN_PICK: PluginAlignPickValue = {
  kind: 'face',
  bodyId: 'body_demo_1',
  origin: [0, 0, 10],
  axis: [0, 0, 1],
  refX: [1, 0, 0],
  label: 'Top Face',
};

const NATIVE_TOOLS: NativeToolSpec[] = [
  {
    id: 'native-extrude',
    name: 'Extrude',
    category: 'Solid',
    hudCategory: 'solid',
    description: 'Native Push / Pull / Extrude solid HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Select profile or face',
        apply: () =>
          useExtrudeStore.setState({
            active: true,
            editingId: null,
            pullMode: 'extrude',
            span: 'one',
            distance: '20',
            operation: 'new',
            face: null,
            faces: [],
            error: null,
          }),
      },
      {
        id: 'filled',
        label: '2. Filled (1-Side)',
        subtitle: 'Face picked · New Body',
        apply: () =>
          useExtrudeStore.setState({
            active: true,
            editingId: null,
            pullMode: 'extrude',
            span: 'one',
            distance: '20',
            operation: 'new',
            face: { body: 'body_demo_1', faceName: 'F1', origin: [0, 0, 20], normal: [0, 0, 1] } as never,
            faces: [],
            error: null,
          }),
      },
      {
        id: 'two-sides',
        label: '3. Two Sides',
        subtitle: 'Two-sided extrude distances',
        apply: () =>
          useExtrudeStore.setState({
            active: true,
            editingId: null,
            pullMode: 'extrude',
            span: 'two',
            distance: '20',
            distance2: '10',
            operation: 'join',
            face: { body: 'body_demo_1', faceName: 'F1', origin: [0, 0, 20], normal: [0, 0, 1] } as never,
            faces: [],
            error: null,
          }),
      },
      {
        id: 'push-pull',
        label: '4. Push / Pull',
        subtitle: 'Direct face offset mode',
        apply: () =>
          useExtrudeStore.setState({
            active: true,
            editingId: null,
            pullMode: 'push-pull',
            span: 'one',
            distance: '5',
            operation: 'join',
            face: { body: 'body_demo_1', faceName: 'F1', origin: [0, 0, 20], normal: [0, 0, 1] } as never,
            faces: [],
            error: null,
          }),
      },
    ],
    deactivate: () => useExtrudeStore.setState({ active: false }),
    render: () => <ExtrudeHud />,
  },
  {
    id: 'native-fillet',
    name: 'Fillet',
    category: 'Solid',
    hudCategory: 'solid',
    description: 'Native edge Fillet HUD (Constant / 2 Distance / Chord / Variable).',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Select edges or corners',
        apply: () =>
          useFilletStore.setState({
            active: true,
            edges: [],
            filletType: 'constant',
            radius: '2',
            error: null,
          }),
      },
      {
        id: 'filled',
        label: '2. Filled (Constant)',
        subtitle: '1 edge picked · R 2 mm',
        apply: () =>
          useFilletStore.setState({
            active: true,
            edges: [{ body: 'body_demo_1', edgeName: 'E1' }] as never,
            filletType: 'constant',
            radius: '2',
            error: null,
          }),
      },
      {
        id: 'chord',
        label: '3. Chord',
        subtitle: 'Constant chord width fillet',
        apply: () =>
          useFilletStore.setState({
            active: true,
            edges: [{ body: 'body_demo_1', edgeName: 'E1' }] as never,
            filletType: 'chordLength',
            radius: '2',
            error: null,
          }),
      },
      {
        id: 'variable',
        label: '4. Variable',
        subtitle: 'Variable radius along edge',
        apply: () =>
          useFilletStore.setState({
            active: true,
            edges: [{ body: 'body_demo_1', edgeName: 'E1' }] as never,
            filletType: 'variable',
            radius: '2',
            error: null,
          }),
      },
    ],
    deactivate: () => useFilletStore.setState({ active: false }),
    render: () => <FilletHud />,
  },
  {
    id: 'native-chamfer',
    name: 'Chamfer',
    category: 'Solid',
    hudCategory: 'solid',
    description: 'Native edge Chamfer HUD (Equal / Two Distances / Distance & Angle).',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Select edges or corners',
        apply: () =>
          useChamferStore.setState({
            active: true,
            edges: [],
            vertices: [],
            mode: 'equal',
            distance1: '2',
            distance2: '2',
            error: null,
          }),
      },
      {
        id: 'filled',
        label: '2. Filled (Equal)',
        subtitle: '1 edge picked · 2 mm',
        apply: () =>
          useChamferStore.setState({
            active: true,
            edges: [{ body: 'body_demo_1', edgeName: 'E1' }] as never,
            vertices: [],
            mode: 'equal',
            distance1: '2',
            distance2: '2',
            error: null,
          }),
      },
      {
        id: 'two-dist',
        label: '3. Two Distances',
        subtitle: 'Asymmetric chamfer (3 × 1.5 mm)',
        apply: () =>
          useChamferStore.setState({
            active: true,
            edges: [{ body: 'body_demo_1', edgeName: 'E1' }] as never,
            vertices: [],
            mode: 'twoDistance',
            distance1: '3',
            distance2: '1.5',
            error: null,
          }),
      },
    ],
    deactivate: () => useChamferStore.setState({ active: false }),
    render: () => <ChamferHud />,
  },
  {
    id: 'native-hole',
    name: 'Hole',
    category: 'Solid',
    hudCategory: 'solid',
    description: 'Native parametric Hole HUD (Clearance / Counterbore / Countersink / Threaded).',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Click a face or point',
        apply: () =>
          useHoleStore.setState({
            active: true,
            editingId: null,
            placement: null,
            spots: [],
            purpose: 'clearance',
            depthMode: 'through',
            error: null,
          }),
      },
      {
        id: 'clearance',
        label: '2. Filled (Clearance)',
        subtitle: 'Through clearance hole',
        apply: () =>
          useHoleStore.setState({
            active: true,
            editingId: null,
            placement: { bodyId: 'body_demo_1', faceName: 'F1', origin: [0, 0, 20], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] } as never,
            spots: [{ u: 0, v: 0, point: [0, 0, 20] }] as never,
            purpose: 'clearance',
            depthMode: 'through',
            error: null,
          }),
      },
      {
        id: 'counterbore',
        label: '3. Counterbore',
        subtitle: 'Blind counterbored bolt hole',
        apply: () =>
          useHoleStore.setState({
            active: true,
            editingId: null,
            placement: { bodyId: 'body_demo_1', faceName: 'F1', origin: [0, 0, 20], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] } as never,
            spots: [{ u: 0, v: 0, point: [0, 0, 20] }] as never,
            purpose: 'clearance',
            kind: 'counterbore',
            depthMode: 'blind',
            error: null,
          }),
      },
      {
        id: 'countersink',
        label: '4. Countersink',
        subtitle: 'Countersunk flat-head hole',
        apply: () =>
          useHoleStore.setState({
            active: true,
            editingId: null,
            placement: { bodyId: 'body_demo_1', faceName: 'F1', origin: [0, 0, 20], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] } as never,
            spots: [{ u: 0, v: 0, point: [0, 0, 20] }] as never,
            purpose: 'clearance',
            kind: 'countersink',
            depthMode: 'through',
            error: null,
          }),
      },
    ],
    deactivate: () => useHoleStore.setState({ active: false }),
    render: () => <HoleHud />,
  },
  {
    id: 'native-thread',
    name: 'Thread',
    category: 'Solid',
    hudCategory: 'solid',
    description: 'Native cylindrical Thread HUD (ISO Metric / UTS / Pipe).',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Pick a cylinder face',
        apply: () =>
          useThreadStore.setState({
            active: true,
            editingId: null,
            series: 'metric',
            size: 'M8',
            face: null,
            faces: [],
            mateFace: null,
            error: null,
          }),
      },
      {
        id: 'metric',
        label: '2. Filled (ISO Metric)',
        subtitle: 'Cylinder picked · M8',
        apply: () =>
          useThreadStore.setState({
            active: true,
            editingId: null,
            series: 'metric',
            size: 'M8',
            face: { body: 'body_demo_1', faceName: 'F1', radius: 4, axisOrigin: [0, 0, 0], axisDir: [0, 0, 1], height: 20, external: true } as never,
            faces: [],
            mateFace: null,
            error: null,
          }),
      },
      {
        id: 'unc',
        label: '3. Filled (UNC)',
        subtitle: 'Unified Coarse thread',
        apply: () =>
          useThreadStore.setState({
            active: true,
            editingId: null,
            series: 'unc',
            size: '1/4-20',
            face: { body: 'body_demo_1', faceName: 'F1', radius: 3.175, axisOrigin: [0, 0, 0], axisDir: [0, 0, 1], height: 20, external: true } as never,
            faces: [],
            mateFace: null,
            error: null,
          }),
      },
    ],
    deactivate: () => useThreadStore.setState({ active: false }),
    render: () => <ThreadHud />,
  },
  {
    id: 'native-move',
    name: 'Move / Copy',
    category: 'Solid',
    hudCategory: 'solid',
    description: 'Native Move / Copy solid transform HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Pick bodies to move',
        apply: () => useMoveStore.setState({ active: true, bodyIds: [], moveType: 'free', error: null }),
      },
      {
        id: 'free',
        label: '2. Filled (Free Move)',
        subtitle: 'Body1 picked · Free Move',
        apply: () => useMoveStore.setState({ active: true, bodyIds: ['body_demo_1'], moveType: 'free', error: null }),
      },
      {
        id: 'p2p',
        label: '3. Point to Point',
        subtitle: 'Body1 picked · Point-to-Point',
        apply: () => useMoveStore.setState({ active: true, bodyIds: ['body_demo_1'], moveType: 'pointToPoint', error: null }),
      },
    ],
    deactivate: () => useMoveStore.setState({ active: false }),
    render: () => <MoveHud />,
  },
  {
    id: 'native-calibrate',
    name: 'Calibrate',
    category: 'Solid',
    hudCategory: 'solid',
    description: 'Native 2-point scale calibration HUD for Images, SVGs, Sketches, and Bodies.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Pick target',
        apply: () =>
          useCalibrateStore.setState({
            active: true,
            target: null,
            point1: null,
            point2: null,
            distanceText: '',
            error: null,
          }),
      },
      {
        id: 'target',
        label: '2. Target Picked',
        subtitle: 'Image selected -> Click Point 1',
        apply: () =>
          useCalibrateStore.setState({
            active: true,
            target: { kind: 'canvas', sketchId: 'sk1', canvasId: 'cv1', label: 'Reference.png' },
            point1: null,
            point2: null,
            distanceText: '',
            error: null,
          }),
      },
      {
        id: 'points',
        label: '3. Points Picked',
        subtitle: 'Both points picked -> Enter distance',
        apply: () =>
          useCalibrateStore.setState({
            active: true,
            target: { kind: 'canvas', sketchId: 'sk1', canvasId: 'cv1', label: 'Reference.png' },
            point1: { world: [0, 0, 0], snapped: 'Corner' },
            point2: { world: [42.5, 0, 0], snapped: 'Corner' },
            distanceText: '50',
            error: null,
          }),
      },
    ],
    deactivate: () => useCalibrateStore.setState({ active: false }),
    render: () => <CalibrateHud />,
  },
  {
    id: 'native-text',
    name: 'Text (Solid)',
    category: 'Solid',
    hudCategory: 'solid',
    description: 'Native 3D emboss / deboss Text HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Pick face -> Drag box',
        apply: () =>
          useTextSession.setState({
            active: true,
            mode: 'solid',
            fontId: 'inter',
            solidTarget: null,
            solidText: null,
            liveText: null,
            error: null,
          }),
      },
      {
        id: 'target',
        label: '2. Face Picked',
        subtitle: 'Face picked · ready to drag box',
        apply: () =>
          useTextSession.setState({
            active: true,
            mode: 'solid',
            fontId: 'inter',
            solidTarget: { bodyId: 'body_demo_1', faceName: 'F1' } as never,
            solidText: null,
            liveText: null,
            error: null,
          }),
      },
    ],
    deactivate: () => useTextSession.setState({ active: false }),
    render: () => <TextHud />,
  },
  {
    id: 'native-construction-plane',
    name: 'Offset Plane',
    category: 'Construction',
    hudCategory: 'construction',
    description: 'Native Construction Plane HUD (Offset / Midplane / Angle / Path / Tangent).',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Pick base plane or face',
        apply: () =>
          useConstructionPlaneStore.setState({
            active: true,
            tool: 'offset',
            editingId: null,
            returnTo: null,
            offsetBase: null,
            offsetDistance: '15 mm',
            offsetFlipped: false,
            error: null,
          }),
      },
      {
        id: 'filled',
        label: '2. Filled (XY + 15 mm)',
        subtitle: 'XY Plane offset by 15 mm',
        apply: () =>
          useConstructionPlaneStore.setState({
            active: true,
            tool: 'offset',
            editingId: null,
            returnTo: null,
            offsetBase: { kind: 'datum', id: 'dat_plane_xy' },
            offsetDistance: '15 mm',
            offsetFlipped: false,
            error: null,
          }),
      },
    ],
    deactivate: () => useConstructionPlaneStore.setState({ active: false }),
    render: () => <ConstructionPlaneHud />,
  },
  {
    id: 'native-midplane',
    name: 'Midplane',
    category: 'Construction',
    hudCategory: 'construction',
    description: 'Native Construction Midplane HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Pick Plane 1',
        apply: () =>
          useConstructionPlaneStore.setState({
            active: true,
            tool: 'midplane',
            editingId: null,
            returnTo: null,
            midplane1: null,
            midplane2: null,
            midplanePick: 1,
            error: null,
          }),
      },
      {
        id: 'mid',
        label: '2. Mid-Pick',
        subtitle: 'Plane 1 picked -> picking Plane 2',
        apply: () =>
          useConstructionPlaneStore.setState({
            active: true,
            tool: 'midplane',
            editingId: null,
            returnTo: null,
            midplane1: { kind: 'datum', id: 'dat_plane_xy' },
            midplane2: null,
            midplanePick: 2,
            error: null,
          }),
      },
      {
        id: 'filled',
        label: '3. Filled',
        subtitle: 'Both planes picked',
        apply: () =>
          useConstructionPlaneStore.setState({
            active: true,
            tool: 'midplane',
            editingId: null,
            returnTo: null,
            midplane1: { kind: 'datum', id: 'dat_plane_xy' },
            midplane2: { kind: 'datum', id: 'dat_plane_xz' },
            midplanePick: 2,
            error: null,
          }),
      },
    ],
    deactivate: () => useConstructionPlaneStore.setState({ active: false }),
    render: () => <ConstructionPlaneHud />,
  },
  // 2D Sketch Draw & Modify HUDs (LineToolHud + SketchPatternPathHud + Text Sketch)
  ...(
    [
      ['line', 'Line (2D)', 'Native 2D Sketch Line draw HUD.'],
      ['rectangle', 'Rectangle (2D)', 'Native 2D Sketch Rectangle draw HUD.'],
      ['circle', 'Circle (2D)', 'Native 2D Sketch Circle draw HUD (5 modes).'],
      ['arc', 'Arc (2D)', 'Native 2D Sketch Arc draw HUD.'],
      ['ellipse', 'Ellipse (2D)', 'Native 2D Sketch Ellipse draw HUD.'],
      ['polygon', 'Polygon (2D)', 'Native 2D Sketch Polygon draw HUD.'],
      ['spline', 'Spline (2D)', 'Native 2D Sketch Fit-Point Spline HUD.'],
      ['offset', 'Offset (2D)', 'Native 2D Sketch Offset HUD.'],
      ['mirror', 'Mirror (2D)', 'Native 2D Sketch Mirror HUD.'],
      ['sketchFillet', 'Fillet (2D)', 'Native 2D Sketch Fillet HUD.'],
      ['chamfer', 'Chamfer (2D)', 'Native 2D Sketch Chamfer HUD.'],
      ['sketchMove', 'Move / Copy (2D)', 'Native 2D Sketch Move / Copy HUD.'],
      ['patternRect', 'Rect Pattern (2D)', 'Native 2D Sketch Rectangular Pattern HUD.'],
      ['patternCirc', 'Circ Pattern (2D)', 'Native 2D Sketch Circular Pattern HUD.'],
    ] as const
  ).map(
    ([toolKey, label, desc]): NativeToolSpec => ({
      id: `native-sketch-${toolKey}`,
      name: label,
      category: 'Sketch',
      hudCategory: 'sketch',
      description: desc,
      widthPx: 256,
      mutations: [
        {
          id: 'active',
          label: '1. Active',
          subtitle: `${label} draw mode`,
          apply: () =>
            useSketchStore.setState({
              mode: 'draw',
              tool: toolKey,
              sketchId: 'sk_gallery_1',
              plane: 'xy',
            }),
        },
      ],
      deactivate: () => useSketchStore.setState({ mode: 'idle', sketchId: null }),
      render: () => <LineToolHud />,
    }),
  ),
  {
    id: 'native-sketch-pattern-path',
    name: 'Path Pattern (2D)',
    category: 'Sketch',
    hudCategory: 'sketch',
    description: 'Native 2D Sketch Pattern Along Path HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Pick sketch entities & path',
        apply: () => {
          useSketchStore.setState({ mode: 'sketch', sketchId: 'sk_gallery_1', plane: 'xy' });
          useSketchPatternPathStore.setState({ active: true });
        },
      },
    ],
    deactivate: () => {
      useSketchPatternPathStore.setState({ active: false });
      useSketchStore.setState({ mode: 'idle', sketchId: null });
    },
    render: () => <SketchPatternPathHud />,
  },
  {
    id: 'native-text-sketch',
    name: 'Text (2D Sketch)',
    category: 'Sketch',
    hudCategory: 'sketch',
    description: 'Native 2D Sketch Text HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'active',
        label: '1. Active',
        subtitle: 'Drag box on sketch',
        apply: () => {
          useSketchStore.setState({ mode: 'sketch', sketchId: 'sk_gallery_1', plane: 'xy' });
          useTextSession.setState({
            active: true,
            mode: 'sketch',
            fontId: 'inter',
            activeTextId: null,
            liveText: null,
            error: null,
          });
        },
      },
    ],
    deactivate: () => {
      useTextSession.setState({ active: false });
      useSketchStore.setState({ mode: 'idle', sketchId: null });
    },
    render: () => <TextHud />,
  },
  // Inspect, Print & Utility HUDs
  {
    id: 'native-section-analysis',
    name: 'Section Analysis',
    category: 'Inspect',
    hudCategory: 'analysis',
    description: 'Native live 3D Section Analysis HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Default (XY)',
        subtitle: 'Offset 0 mm',
        apply: () =>
          useSectionAnalysisStore.setState({
            active: true,
            editingId: null,
            origin: [0, 0, 0],
            normal: [0, 0, 1],
            offset: '0',
            offsetTyped: false,
            flipped: false,
            error: null,
          }),
      },
      {
        id: 'offset',
        label: '2. Offset 10 mm',
        subtitle: 'XY Plane offset 10 mm',
        apply: () =>
          useSectionAnalysisStore.setState({
            active: true,
            editingId: null,
            origin: [0, 0, 0],
            normal: [0, 0, 1],
            offset: '10',
            offsetTyped: true,
            flipped: false,
            error: null,
          }),
      },
    ],
    deactivate: () => useSectionAnalysisStore.setState({ active: false }),
    render: () => <SectionAnalysisHud />,
  },
  {
    id: 'native-measure',
    name: 'Measure',
    category: 'Inspect',
    hudCategory: 'analysis',
    description: 'Native 3D Measure HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Empty',
        subtitle: 'Pick Entity 1 & Entity 2',
        apply: () =>
          useMeasureStore.setState({
            active: true,
            selections: [],
            result: null,
            copiedHint: null,
          }),
      },
    ],
    deactivate: () => useMeasureStore.setState({ active: false }),
    render: () => <MeasureHud />,
  },
  {
    id: 'native-overhang',
    name: 'Overhang Analysis',
    category: 'Inspect',
    hudCategory: 'analysis',
    description: 'Native 3D-Print Overhang Analysis HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'empty',
        label: '1. Clean (0 overhangs)',
        subtitle: 'No overhangs detected',
        apply: () =>
          useOverhangStore.setState({
            active: true,
            thresholdOverrideDeg: 45,
            stats: null,
          }),
      },
      {
        id: 'warnings',
        label: '2. Overhangs Found',
        subtitle: '16.7 mm² overhangs (62° max)',
        apply: () =>
          useOverhangStore.setState({
            active: true,
            thresholdOverrideDeg: 45,
            stats: {
              marginalAreaMm2: 12.5,
              criticalAreaMm2: 4.2,
              maxAngleDeg: 62,
              effectiveThresholdDeg: 45,
            },
          }),
      },
    ],
    deactivate: () => useOverhangStore.setState({ active: false }),
    render: () => <OverhangHud />,
  },
  {
    id: 'native-print-orientation',
    name: 'Print Orientation',
    category: 'Inspect',
    hudCategory: 'analysis',
    description: 'Native 3D-Print Orientation HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'active',
        label: '1. Active',
        subtitle: 'Pick bottom face on build plate',
        apply: () => usePrintOrientationStore.setState({ active: true }),
      },
    ],
    deactivate: () => usePrintOrientationStore.setState({ active: false }),
    render: () => <PrintOrientationHud />,
  },
  {
    id: 'native-appearance',
    name: 'Appearance',
    category: 'Inspect',
    hudCategory: 'analysis',
    description: 'Native 3D-Print Filament & Material Appearance panel.',
    widthPx: 286,
    mutations: [
      {
        id: 'empty',
        label: '1. No Body Picked',
        subtitle: 'Whole Body mode',
        apply: () => useAppearanceStore.setState({ active: true, activeBodyId: null, targetMode: 'body' }),
      },
      {
        id: 'body',
        label: '2. Body Selected',
        subtitle: 'Painting Body1',
        apply: () => useAppearanceStore.setState({ active: true, activeBodyId: 'body_demo_1', targetMode: 'body' }),
      },
      {
        id: 'face',
        label: '3. Faces Mode',
        subtitle: 'Per-face paint mode',
        apply: () => useAppearanceStore.setState({ active: true, activeBodyId: 'body_demo_1', targetMode: 'face' }),
      },
    ],
    deactivate: () => useAppearanceStore.setState({ active: false }),
    render: () => <AppearanceHud />,
  },
  {
    id: 'native-physics',
    name: 'Physics Simulation',
    category: 'Inspect',
    hudCategory: 'analysis',
    description: 'Native Rigid-Body Physics Simulation HUD.',
    widthPx: 268,
    mutations: [
      {
        id: 'idle',
        label: '1. Setup',
        subtitle: 'Ready to simulate',
        apply: () => usePhysicsStore.setState({ active: true, running: false }),
      },
      {
        id: 'running',
        label: '2. Running',
        subtitle: 'Simulation playing',
        apply: () => usePhysicsStore.setState({ active: true, running: true }),
      },
    ],
    deactivate: () => usePhysicsStore.setState({ active: false, running: false }),
    render: () => <PhysicsHud />,
  },
  {
    id: 'native-asset-place',
    name: 'Place Asset',
    category: 'Inspect',
    hudCategory: 'primitives',
    description: 'Native 3D Asset Placement HUD.',
    widthPx: 256,
    mutations: [
      {
        id: 'active',
        label: '1. Active',
        subtitle: 'Place 3D asset on plane',
        apply: () => useAssetPlaceStore.setState({ active: true }),
      },
    ],
    deactivate: () => useAssetPlaceStore.setState({ active: false }),
    render: () => <AssetPlaceHud />,
  },
];

function isPickInput(i: PluginInputDef): boolean {
  return (
    i.type === 'plane' ||
    i.type === 'point' ||
    i.type === 'pointPair' ||
    i.type === 'axis' ||
    i.type === 'path' ||
    i.type === 'profile' ||
    i.type === 'alignPick' ||
    i.type === 'face' ||
    i.type === 'faces' ||
    i.type === 'edges' ||
    i.type === 'body' ||
    i.type === 'bodies' ||
    i.type === 'features'
  );
}

function isVisible(def: KernoPluginDef, i: PluginInputDef, vals: Record<string, unknown>, depth = 0): boolean {
  if (depth > 4) return true;
  if ('visibleWhen' in i && i.visibleWhen) {
    if (!matchesPluginCondition(i.visibleWhen, vals)) return false;
    if (i.visibleWhen.inputId) {
      const parent = def.inputs.find((p) => p.id === i.visibleWhen!.inputId);
      if (parent && !isVisible(def, parent, vals, depth + 1)) return false;
    }
  }
  return true;
}

function mockValueForInput(inp: PluginInputDef, pointIndex: number): unknown {
  switch (inp.type) {
    case 'plane':
      return inp.multiple ? [MOCK_PLANE] : MOCK_PLANE;
    case 'point':
      return pointIndex === 0 ? MOCK_POINT_1 : MOCK_POINT_2;
    case 'pointPair':
      return MOCK_POINT_PAIR;
    case 'axis':
      return MOCK_AXIS;
    case 'path':
      return MOCK_PATH;
    case 'profile':
      return inp.multiple ? [MOCK_PROFILE_1, MOCK_PROFILE_2] : MOCK_PROFILE_1;
    case 'alignPick':
      return MOCK_ALIGN_PICK;
    case 'face':
      return MOCK_FACE_1;
    case 'faces':
      return [MOCK_FACE_1, MOCK_FACE_2];
    case 'edges':
      return [MOCK_EDGE_1];
    case 'body':
      return MOCK_BODY_1;
    case 'bodies':
      return [MOCK_BODY_1, MOCK_BODY_2];
    case 'features':
      return ['feat_demo_1'];
    default:
      return null;
  }
}

function pickModeForInput(inp: PluginInputDef): PluginPickMode {
  switch (inp.type) {
    case 'plane':
      return { kind: 'plane', inputId: inp.id };
    case 'point':
      return { kind: 'point', inputId: inp.id, planeInputId: inp.on };
    case 'pointPair':
      return { kind: 'pointPair', inputId: inp.id, stage: 'start' };
    case 'axis':
      return { kind: 'axis', inputId: inp.id };
    case 'path':
      return { kind: 'path', inputId: inp.id };
    case 'profile':
      return { kind: 'profile', inputId: inp.id };
    case 'alignPick':
      return { kind: 'alignPick', inputId: inp.id };
    case 'face':
      return { kind: 'face', inputId: inp.id };
    case 'faces':
      return { kind: 'faces', inputId: inp.id, sameBody: inp.sameBody };
    case 'edges':
      return { kind: 'edges', inputId: inp.id };
    case 'body':
      return { kind: 'body', inputId: inp.id };
    case 'bodies':
      return { kind: 'bodies', inputId: inp.id };
    case 'features':
      return { kind: 'features', inputId: inp.id };
    default:
      return null;
  }
}

function fillAllPicks(def: KernoPluginDef, base: Record<string, unknown>): Record<string, unknown> {
  const out = { ...base };
  let ptIdx = 0;
  for (const inp of def.inputs) {
    if (!isPickInput(inp) || !isVisible(def, inp, out)) continue;
    if ('optional' in inp && inp.optional) continue;
    out[inp.id] = mockValueForInput(inp, ptIdx);
    if (inp.type === 'point') ptIdx += 1;
  }
  return out;
}

function buildToolMutations(def: KernoPluginDef): HudMutation[] {
  const defaults = defaultPluginInputValues(def);
  const visiblePicks = def.inputs.filter((i) => isPickInput(i) && isVisible(def, i, defaults));
  const mutations: HudMutation[] = [];

  mutations.push({
    id: 'empty',
    label: '1. Empty',
    subtitle: visiblePicks[0] ? `Picking ${visiblePicks[0].label}` : 'Initial state',
    values: { ...defaults },
    pickMode: visiblePicks[0] ? pickModeForInput(visiblePicks[0]) : null,
  });

  if (visiblePicks.length >= 2) {
    const midValues = { ...defaults };
    midValues[visiblePicks[0]!.id] = mockValueForInput(visiblePicks[0]!, 0);
    mutations.push({
      id: 'mid',
      label: '2. Mid-Pick',
      subtitle: `${visiblePicks[0]!.label} picked → picking ${visiblePicks[1]!.label}`,
      values: midValues,
      pickMode: pickModeForInput(visiblePicks[1]!),
    });
  }

  const filled = fillAllPicks(def, defaults);
  mutations.push({
    id: 'filled',
    label: visiblePicks.length >= 2 ? '3. Filled' : '2. Filled',
    subtitle: 'All required steps selected',
    values: filled,
    pickMode: null,
  });

  const controllingSelects = def.inputs.filter((i) => {
    if (i.type !== 'select') return false;
    if (i.presentation === 'tabs') return true;
    return def.inputs.some(
      (other) => 'visibleWhen' in other && other.visibleWhen?.inputId === i.id,
    );
  });

  for (const sel of controllingSelects.slice(0, 2)) {
    if (sel.type !== 'select') continue;
    const defVal = String(defaults[sel.id] ?? sel.default ?? sel.options[0]?.value ?? '');
    for (const opt of sel.options) {
      if (opt.value === defVal) continue;
      const modeBase = { ...defaults, [sel.id]: opt.value };
      const modeFilled = fillAllPicks(def, modeBase);
      mutations.push({
        id: `mode-${sel.id}-${opt.value}`,
        label: `${sel.label}: ${opt.label}`,
        subtitle: `Filled in ${opt.label} mode`,
        values: modeFilled,
        pickMode: null,
      });
      if (mutations.length >= 6) break;
    }
    if (mutations.length >= 6) break;
  }

  return mutations;
}

/** Captures a DOM element with inlined computed styles to a crisp 2x PNG Blob with an ID stamp bar. */
async function captureElementToPngBlob(el: HTMLElement, stampText?: string): Promise<Blob | null> {
  const rect = el.getBoundingClientRect();
  const w = Math.ceil(rect.width);
  const h = Math.ceil(rect.height);
  if (w <= 0 || h <= 0) return null;

  const clone = el.cloneNode(true) as HTMLElement;
  const srcWalk: Element[] = [el];
  const dstWalk: Element[] = [clone];
  while (srcWalk.length > 0) {
    const s = srcWalk.shift()!;
    const d = dstWalk.shift()!;
    if (s instanceof HTMLElement && d instanceof HTMLElement) {
      const cs = window.getComputedStyle(s);
      let cssText = '';
      for (let i = 0; i < cs.length; i += 1) {
        const prop = cs[i]!;
        cssText += `${prop}:${cs.getPropertyValue(prop)};`;
      }
      d.setAttribute('style', cssText);
      if (s instanceof HTMLInputElement && d instanceof HTMLInputElement) {
        d.setAttribute('value', s.value);
        if (s.checked) d.setAttribute('checked', '');
      }
    }
    for (let i = 0; i < s.children.length; i += 1) {
      srcWalk.push(s.children[i]!);
      dstWalk.push(d.children[i]!);
    }
  }

  const serialized = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%">${serialized}</foreignObject></svg>`;
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const stampH = stampText ? 22 : 0;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = w * scale;
      canvas.height = (h + stampH) * scale;
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(null);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      if (stampText) {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, h, w, stampH);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '600 10px system-ui, -apple-system, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(stampText, 8, h + stampH / 2, w - 16);
      }
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function CardCaptionBar({
  label,
  subtitle,
  identifyText,
  fileSlug,
  captureRef,
}: {
  label: string;
  subtitle: string;
  identifyText: string;
  fileSlug: string;
  widthPx?: number;
  captureRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [copiedId, setCopiedId] = useState(false);
  const [shotStatus, setShotStatus] = useState<'idle' | 'copied' | 'saved'>('idle');

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(identifyText);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1400);
    } catch {
      /* ignore */
    }
  };

  const handleScreenshot = async () => {
    const el = captureRef.current;
    if (!el) return;
    const blob = await captureElementToPngBlob(el, identifyText);
    if (!blob) return;
    let copied = false;
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `hud-${fileSlug}.png`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
    setShotStatus(copied ? 'copied' : 'saved');
    window.setTimeout(() => setShotStatus('idle'), 1600);
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        width: '100%',
      }}
    >
      <span
        style={{ fontSize: 11, fontWeight: 700, color: cssVar('text'), whiteSpace: 'nowrap' }}
        title={subtitle}
      >
        {label}
      </span>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
        <button type="button" onClick={handleCopyId} title={`Copy: ${identifyText}`} style={galleryMicroBtnStyle}>
          {copiedId ? <Check size={11} /> : <Copy size={11} />}
          <span>{copiedId ? 'Copied' : 'Copy ID'}</span>
        </button>
        <button
          type="button"
          onClick={handleScreenshot}
          title="Copy 2x PNG screenshot to clipboard (or download PNG)"
          style={galleryMicroBtnStyle}
        >
          {shotStatus !== 'idle' ? <Check size={11} /> : <Camera size={11} />}
          <span>{shotStatus === 'copied' ? 'PNG Copied' : shotStatus === 'saved' ? 'Saved' : 'Shot'}</span>
        </button>
      </div>
    </div>
  );
}

/** Renders the 100% REAL `<ToolHudShell>` + `<PluginHudBody>` for a plugin mutation. */
function RealPluginHudCard({
  def,
  mutation,
  override,
  layoutLabel,
}: {
  def: KernoPluginDef;
  mutation: HudMutation;
  override: HudGalleryOverride;
  layoutLabel: string;
}) {
  const [values, setValues] = useState<Record<string, unknown>>(() => ({ ...mutation.values }));
  const [pickMode, setPickMode] = useState<PluginPickMode>(mutation.pickMode);
  const [circleMode, setCircleMode] = useState<CircleMode>('center');
  const captureRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setValues({ ...mutation.values });
    setPickMode(mutation.pickMode);
  }, [def.id, mutation]);

  const category = pluginHudCategory(def);
  const setVal = (id: string, val: unknown) => setValues((prev) => ({ ...prev, [id]: val }));
  const clearVal = (id: string, mode: PluginPickMode) => {
    setValues((prev) => ({ ...prev, [id]: null }));
    setPickMode(mode);
  };
  const resetCard = () => {
    setValues({ ...mutation.values });
    setPickMode(mutation.pickMode);
  };

  const isTopInputVisible = (i: PluginInputDef) =>
    !('visibleWhen' in i) || !i.visibleWhen || matchesPluginCondition(i.visibleWhen, values);
  const primaryTabInput =
    def.inputs.find((i) => i.type === 'select' && i.presentation === 'tabs' && isTopInputVisible(i)) ??
    def.inputs.find(
      (i) =>
        i.type === 'select' &&
        (i.id === 'operation' || i.id === 'mode' || i.id === 'type' || i.id === 'shape') &&
        i.options.length >= 2 &&
        i.options.length <= 4 &&
        isTopInputVisible(i),
    ) ??
    def.inputs.find(
      (i) => i.type === 'select' && i.options.length >= 2 && i.options.length <= 4 && isTopInputVisible(i),
    );
  const phoneHeaderSlot =
    primaryTabInput && primaryTabInput.type === 'select' ? (
      <HudTabs
        ariaLabel={primaryTabInput.label}
        activeId={String(
          values[primaryTabInput.id] ?? primaryTabInput.default ?? primaryTabInput.options[0]?.value ?? '',
        )}
        onChange={(id) => setVal(primaryTabInput.id, id)}
        tabs={primaryTabInput.options.map((o) => ({ id: o.value, label: o.label }))}
      />
    ) : undefined;

  const hasNumericInputs = def.inputs.some(
    (i) => i.type === 'length' || i.type === 'angle' || i.type === 'number',
  );
  const identifyText = `[HUD Gallery] ${def.name} (${def.id}) | ${layoutLabel} | ${mutation.label} (${mutation.subtitle})`;
  const slug = `${def.id}-${layoutLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${mutation.id}`;

  const shellEl = (
    <ToolHudShell
      category={category}
      toolId={`gallery-plugin-${def.id}-${mutation.id}-${override.layout}-${override.isPhoneHorizontal}`}
      title={def.name}
      verticalWidth={override.widthPx}
      autoHeight
      hideNumpad={!hasNumericInputs}
      phoneHeaderSlot={phoneHeaderSlot}
      onSubmit={() => {}}
      onClose={resetCard}
      onReset={resetCard}
      closeLabel="Cancel"
    >
      <PluginHudBody
        def={def}
        values={values}
        pickMode={pickMode}
        circleMode={circleMode}
        helperLineCount={0}
        phoneHeaderInputId={primaryTabInput?.id ?? null}
        previewBusy={false}
        setValue={setVal}
        setCircleMode={setCircleMode}
        startPickingPlane={(id) => setPickMode({ kind: 'plane', inputId: id })}
        clearPlane={(id) => clearVal(id, { kind: 'plane', inputId: id })}
        startPickingPoint={(id, planeId) => setPickMode({ kind: 'point', inputId: id, planeInputId: planeId })}
        clearPoint={(id) => clearVal(id, { kind: 'point', inputId: id })}
        startPickingFace={(id) => setPickMode({ kind: 'face', inputId: id })}
        clearFace={(id) => clearVal(id, { kind: 'face', inputId: id })}
        startPickingFaces={(id, sameBody) => setPickMode({ kind: 'faces', inputId: id, sameBody })}
        clearFaces={(id) => clearVal(id, { kind: 'faces', inputId: id })}
        startPickingEdges={(id) => setPickMode({ kind: 'edges', inputId: id })}
        clearEdges={(id) => clearVal(id, { kind: 'edges', inputId: id })}
        startPickingBody={(id) => setPickMode({ kind: 'body', inputId: id })}
        clearBody={(id) => clearVal(id, { kind: 'body', inputId: id })}
        startPickingBodies={(id) => setPickMode({ kind: 'bodies', inputId: id })}
        clearBodies={(id) => clearVal(id, { kind: 'bodies', inputId: id })}
        startPickingFeatures={(id) => setPickMode({ kind: 'features', inputId: id })}
        clearFeatures={(id) => clearVal(id, { kind: 'features', inputId: id })}
        startPickingPath={(id) => setPickMode({ kind: 'path', inputId: id })}
        clearPath={(id) => clearVal(id, { kind: 'path', inputId: id })}
        startHelperLine={() => {}}
      />
    </ToolHudShell>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flexShrink: 0, width: 'fit-content' }}>
      <CardCaptionBar
        label={mutation.label}
        subtitle={mutation.subtitle}
        identifyText={identifyText}
        fileSlug={slug}
        widthPx={override.widthPx}
        captureRef={captureRef}
      />
      <div
        ref={captureRef}
        style={def.color ? ({ ['--gcad-palette-plugins' as string]: def.color } as React.CSSProperties) : undefined}
      >
        <HudGalleryOverrideProvider value={override}>{shellEl}</HudGalleryOverrideProvider>
      </div>
    </div>
  );
}

/** Renders a 100% REAL Native HUD mutation side-by-side using browser-native createRoot + flushSync. */
function RealNativeHudCard({
  spec,
  mutation,
  override,
  layoutLabel,
}: {
  spec: NativeToolSpec;
  mutation: NativeMutation;
  override: HudGalleryOverride;
  layoutLabel: string;
}) {
  const captureRef = useRef<HTMLDivElement | null>(null);
  const [html, setHtml] = useState<string>('');
  const identifyText = `[HUD Gallery] ${spec.name} (${spec.id}) | ${layoutLabel} | ${mutation.label} (${mutation.subtitle})`;
  const slug = `${spec.id}-${layoutLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${mutation.id}`;

  useEffect(() => {
    let cancelled = false;
    // Run outside React 19's commit lifecycle so `flushSync` flushes synchronously into
    // the detached host and each card gets its own atomic store snapshot turn.
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const host = document.createElement('div');
      const root = createRoot(host);
      try {
        mutation.apply();
        flushSync(() => {
          root.render(
            <HudGalleryOverrideProvider value={override}>{spec.render()}</HudGalleryOverrideProvider>,
          );
        });
        if (!cancelled) setHtml(host.innerHTML);
      } catch (err) {
        console.error('[HudGallery] failed to snapshot native HUD:', spec.id, mutation.id, err);
        if (!cancelled) setHtml('');
      } finally {
        root.unmount();
        spec.deactivate();
      }
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [spec, mutation, override.layout, override.deviceKind, override.isPhoneHorizontal, override.widthPx]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flexShrink: 0, width: 'fit-content' }}>
      <CardCaptionBar
        label={mutation.label}
        subtitle={mutation.subtitle}
        identifyText={identifyText}
        fileSlug={slug}
        widthPx={override.widthPx}
        captureRef={captureRef}
      />
      <div ref={captureRef} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

export function HudGallery() {
  const records = usePluginStore((s) => s.records);
  const initialized = usePluginStore((s) => s.initialized);
  const themeMode = useThemeStore((s) => s.mode);
  const setThemeMode = useThemeStore((s) => s.setMode);

  const initialSaved = useMemo(() => loadGalleryState(), []);
  const [sourceFilter, setSourceFilter] = useState<GallerySourceFilter>(initialSaved.sourceFilter ?? 'all');
  const [categoryFilter, setCategoryFilter] = useState<string>(initialSaved.categoryFilter ?? 'All');
  const [layoutFilter, setLayoutFilter] = useState<GalleryLayoutFilter>(initialSaved.layoutFilter ?? 'all');
  const [searchQuery, setSearchQuery] = useState<string>(initialSaved.searchQuery ?? '');
  const [selectedToolId, setSelectedToolId] = useState<string>(initialSaved.selectedToolId ?? '');
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const restoredScrollRef = useRef<boolean>(false);
  const lastScrollTopRef = useRef<number>(initialSaved.scrollTop ?? 0);

  useEffect(() => {
    const doc = createNewDocument('HUD Gallery');
    doc.bodies.body_demo_1 = { id: 'body_demo_1', name: 'Body1', visible: true, color: '#94a3b8', opacity: 1 };
    doc.bodies.body_demo_2 = { id: 'body_demo_2', name: 'Body2', visible: true, color: '#94a3b8', opacity: 1 };
    useDocumentStore.setState({ document: doc });
    void usePluginStore.getState().initPlugins();
  }, []);

  const allEntries = useMemo<GalleryEntry[]>(() => {
    const list: GalleryEntry[] = [];
    for (const n of NATIVE_TOOLS) {
      list.push({
        kind: 'native',
        id: n.id,
        name: n.name,
        category: n.category,
        hudCategory: n.hudCategory,
        description: n.description,
        native: n,
      });
    }
    for (const rec of records) {
      try {
        const def = compilePluginSource(rec.source);
        list.push({
          kind: 'plugin',
          id: def.id,
          name: def.name,
          category: def.category ?? 'Custom',
          hudCategory: pluginHudCategory(def),
          description: def.description ?? '',
          def,
        });
      } catch {
        // skip broken user plugins
      }
    }
    return list;
  }, [records]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allEntries.filter((entry) => {
      if (sourceFilter === 'plugin' && entry.kind !== 'plugin') return false;
      if (sourceFilter === 'native' && entry.kind !== 'native') return false;
      if (categoryFilter !== 'All') {
        if (categoryFilter === 'Custom') {
          if (entry.category !== 'Plugins' && entry.category !== 'Custom') return false;
        } else if (entry.category !== categoryFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${entry.name} ${entry.id} ${entry.category} ${entry.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allEntries, sourceFilter, categoryFilter, searchQuery]);

  const foundIdx = selectedToolId ? filteredEntries.findIndex((e) => e.id === selectedToolId) : -1;
  const safeIdx = foundIdx >= 0 ? foundIdx : 0;
  const activeEntry = filteredEntries[safeIdx] ?? null;

  const selectByIndex = (nextIdx: number) => {
    if (filteredEntries.length === 0) return;
    const wrapped = ((nextIdx % filteredEntries.length) + filteredEntries.length) % filteredEntries.length;
    const next = filteredEntries[wrapped];
    if (next) setSelectedToolId(next.id);
  };

  // Persist current tool & filter state across reloads
  useEffect(() => {
    saveGalleryState({
      sourceFilter,
      categoryFilter,
      layoutFilter,
      searchQuery,
      ...(activeEntry ? { selectedToolId: activeEntry.id } : {}),
    });
  }, [sourceFilter, categoryFilter, layoutFilter, searchQuery, activeEntry]);

  // Preserve scroll position when switching between tools in the switcher
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !restoredScrollRef.current) return;
    const target = lastScrollTopRef.current;
    if (target > 0) {
      window.requestAnimationFrame(() => {
        el.scrollTop = target;
      });
    }
  }, [activeEntry?.id]);
  useEffect(() => {
    if (!initialized || restoredScrollRef.current) return;
    const el = scrollContainerRef.current;
    const savedScroll = initialSaved.scrollTop ?? 0;
    if (el && savedScroll > 0) {
      restoredScrollRef.current = true;
      window.requestAnimationFrame(() => {
        el.scrollTop = savedScroll;
      });
    } else if (el) {
      restoredScrollRef.current = true;
    }
  }, [initialized, initialSaved.scrollTop]);

  // Ensure all native stores stay clean on unmount
  useEffect(() => {
    return () => {
      for (const n of NATIVE_TOOLS) n.deactivate();
    };
  }, []);

  const pluginMutations = useMemo(
    () => (activeEntry?.kind === 'plugin' ? buildToolMutations(activeEntry.def) : []),
    [activeEntry],
  );

  const desktopWidthPx = useMemo(() => {
    if (!activeEntry) return 256;
    if (activeEntry.kind === 'native') return activeEntry.native.widthPx;
    const def = activeEntry.def;
    const needsWider =
      def.inputs.filter((i) => isPickInput(i)).length >= 2 ||
      def.inputs.some((i) => i.type === 'select' && i.options.length >= 3 && i.options.length <= 4);
    return needsWider ? 256 : 216;
  }, [activeEntry]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        selectByIndex(safeIdx + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        selectByIndex(safeIdx - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filteredEntries, safeIdx]);

  const backToApp = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('hud-gallery');
    window.location.href = url.toString();
  };

  const categories = ['All', 'Primitives', 'Solid', 'Sketch', 'Construction', 'Inspect', 'Custom'];

  const desktopOverride: HudGalleryOverride = {
    layout: 'vertical',
    deviceKind: 'desktop',
    isPhoneHorizontal: false,
    widthPx: desktopWidthPx,
  };
  const phoneOverride: HudGalleryOverride = {
    layout: 'horizontal',
    deviceKind: 'phone',
    isPhoneHorizontal: true,
    widthPx: 390,
  };
  const landscapeOverride: HudGalleryOverride = {
    layout: 'horizontal',
    deviceKind: 'tablet',
    isPhoneHorizontal: false,
    widthPx: 960,
  };

  return (
    <div
      style={{
        height: '100vh',
        width: '100vw',
        display: 'flex',
        flexDirection: 'column',
        background: cssVar('bg'),
        color: cssVar('text'),
        fontFamily: 'system-ui, -apple-system, sans-serif',
        overflow: 'hidden',
      }}
    >
      {/* Top Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '10px 16px',
          borderBottom: `1px solid ${cssVar('border')}`,
          background: cssVar('surface'),
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            onClick={backToApp}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 10px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('surface-subtle'),
              color: cssVar('text'),
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            <ArrowLeft size={14} />
            Back to Kerno
          </button>
          <span style={{ fontSize: 14, fontWeight: 700 }}>HUD Layout Gallery</span>
          <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
            100% live &lt;ToolHudShell&gt; · ← / → keys
          </span>
        </div>

        {/* Search + Tool Switcher */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            <Search
              size={13}
              style={{ position: 'absolute', left: 8, color: cssVar('text-muted'), pointerEvents: 'none' }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && searchQuery) {
                  setSearchQuery('');
                }
              }}
              placeholder="Search all tools…"
              aria-label="Search tools"
              style={{
                height: 30,
                width: 165,
                padding: searchQuery ? '0 24px 0 26px' : '0 10px 0 26px',
                borderRadius: 6,
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('surface-elevated'),
                color: cssVar('text'),
                fontSize: 12,
                outline: 'none',
                boxSizing: 'border-box',
              }}
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
                style={{
                  position: 'absolute',
                  right: 5,
                  border: 'none',
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                  padding: 2,
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                <X size={13} />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Previous tool"
            onClick={() => selectByIndex(safeIdx - 1)}
            style={navBtnStyle}
          >
            <ChevronLeft size={16} />
          </button>
          <select
            value={activeEntry?.id ?? ''}
            onChange={(e) => setSelectedToolId(e.target.value)}
            style={{
              height: 30,
              padding: '0 10px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('surface-elevated'),
              color: cssVar('text'),
              fontSize: 12,
              fontWeight: 600,
              minWidth: 185,
            }}
          >
            {filteredEntries.map((d, idx) => (
              <option key={d.id} value={d.id}>
                {idx + 1}. {d.name} ({d.kind === 'native' ? 'Native' : d.category})
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label="Next tool"
            onClick={() => selectByIndex(safeIdx + 1)}
            style={navBtnStyle}
          >
            <ChevronRight size={16} />
          </button>
          <span style={{ fontSize: 11, color: cssVar('text-muted'), minWidth: 48, textAlign: 'center' }}>
            {filteredEntries.length > 0 ? `${safeIdx + 1} / ${filteredEntries.length}` : '0 / 0'}
          </span>
        </div>

        {/* System + Category + Layout + Theme Filters */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', gap: 3 }}>
            {(
              [
                ['all', 'All Systems'],
                ['plugin', 'Plugin System'],
                ['native', 'Native Only'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSourceFilter(id)}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: `1px solid ${sourceFilter === id ? cssVar('palette-plugins') : cssVar('border')}`,
                  background:
                    sourceFilter === id
                      ? `color-mix(in srgb, ${cssVar('palette-plugins')} 18%, transparent)`
                      : cssVar('surface-subtle'),
                  color: sourceFilter === id ? cssVar('text') : cssVar('text-muted'),
                  fontSize: 11,
                  fontWeight: sourceFilter === id ? 650 : 500,
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ display: 'inline-flex', gap: 3, flexWrap: 'wrap' }}>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: `1px solid ${categoryFilter === cat ? cssVar('accent') : cssVar('border')}`,
                  background:
                    categoryFilter === cat
                      ? `color-mix(in srgb, ${cssVar('accent')} 18%, transparent)`
                      : cssVar('surface-subtle'),
                  color: categoryFilter === cat ? cssVar('text') : cssVar('text-muted'),
                  fontSize: 11,
                  fontWeight: categoryFilter === cat ? 650 : 500,
                  cursor: 'pointer',
                }}
              >
                {cat}
              </button>
            ))}
          </div>

          <div style={{ display: 'inline-flex', gap: 3 }}>
            {(
              [
                ['all', 'All Layouts'],
                ['desktop', `Desktop ${desktopWidthPx}`],
                ['phone', 'Phone 390'],
                ['landscape', 'Bottom ≤960'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setLayoutFilter(id)}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: `1px solid ${layoutFilter === id ? cssVar('accent') : cssVar('border')}`,
                  background:
                    layoutFilter === id
                      ? `color-mix(in srgb, ${cssVar('accent')} 18%, transparent)`
                      : cssVar('surface-subtle'),
                  color: layoutFilter === id ? cssVar('text') : cssVar('text-muted'),
                  fontSize: 11,
                  fontWeight: layoutFilter === id ? 650 : 500,
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-label="Toggle theme"
            onClick={() => setThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
            style={navBtnStyle}
          >
            {themeMode === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </div>

      {/* Main Scrollable Showcase */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop;
          lastScrollTopRef.current = top;
          saveGalleryState({ scrollTop: top });
        }}
        style={{
          flex: 1,
          overflowY: 'auto',
          overflowX: 'auto',
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 28,
          scrollbarWidth: 'thin',
          scrollbarColor: `${cssVar('border-strong')} transparent`,
        }}
      >
        {!initialized ? (
          <div style={{ color: cssVar('text-muted'), fontSize: 13 }}>Loading tools…</div>
        ) : !activeEntry ? (
          <div style={{ color: cssVar('text-muted'), fontSize: 13 }}>
            No tools match “{searchQuery}”.
          </div>
        ) : (
          <>
            {/* Active Tool Banner */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span
                style={{
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 650,
                  background: `color-mix(in srgb, ${hudAccent(activeEntry.hudCategory)} 18%, transparent)`,
                  color: hudAccent(activeEntry.hudCategory),
                  border: `1px solid color-mix(in srgb, ${hudAccent(activeEntry.hudCategory)} 45%, transparent)`,
                }}
              >
                {activeEntry.kind === 'native' ? `Native · ${activeEntry.category}` : `Plugin · ${activeEntry.category}`}
              </span>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{activeEntry.name}</h2>
              <span style={{ fontSize: 12, color: cssVar('text-muted') }}>{activeEntry.description}</span>
            </div>

            {activeEntry.kind === 'plugin' ? (
              <>
                {(layoutFilter === 'all' || layoutFilter === 'desktop') && (
                  <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={sectionTitleStyle}>
                      Desktop Floating Panel ({desktopWidthPx}px vertical) — {pluginMutations.length} mutations side-by-side
                    </div>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
                      {pluginMutations.map((m) => (
                        <RealPluginHudCard
                          key={m.id}
                          def={activeEntry.def}
                          mutation={m}
                          override={desktopOverride}
                          layoutLabel={`Desktop ${desktopWidthPx}px`}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {(layoutFilter === 'all' || layoutFilter === 'phone') && (
                  <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={sectionTitleStyle}>
                      Mobile Portrait Bottom Bar (390px) — real ToolHudShell with Calculator &amp; Header Tabs
                    </div>
                    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
                      {pluginMutations.map((m) => (
                        <RealPluginHudCard
                          key={m.id}
                          def={activeEntry.def}
                          mutation={m}
                          override={phoneOverride}
                          layoutLabel="Mobile Portrait 390px"
                        />
                      ))}
                    </div>
                  </section>
                )}

                {(layoutFilter === 'all' || layoutFilter === 'landscape') && (
                  <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={sectionTitleStyle}>
                      Long Across the Bottom (natural width, max 960px)
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {pluginMutations.map((m) => (
                        <RealPluginHudCard
                          key={m.id}
                          def={activeEntry.def}
                          mutation={m}
                          override={landscapeOverride}
                          layoutLabel="Bottom Landscape ≤960px"
                        />
                      ))}
                    </div>
                  </section>
                )}
              </>
            ) : (
              /* Native HUD: all mutations side-by-side across all 3 orientations */
              <>
                {(layoutFilter === 'all' || layoutFilter === 'desktop') && (
                  <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={sectionTitleStyle}>
                      Desktop Floating Panel ({desktopWidthPx}px vertical) — {activeEntry.native.mutations.length} mutations side-by-side
                    </div>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
                      {activeEntry.native.mutations.map((m) => (
                        <RealNativeHudCard
                          key={m.id}
                          spec={activeEntry.native}
                          mutation={m}
                          override={desktopOverride}
                          layoutLabel={`Desktop ${desktopWidthPx}px`}
                        />
                      ))}
                    </div>
                  </section>
                )}
                {(layoutFilter === 'all' || layoutFilter === 'phone') && (
                  <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={sectionTitleStyle}>
                      Mobile Portrait Bottom Bar (390px) — {activeEntry.native.mutations.length} mutations side-by-side
                    </div>
                    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
                      {activeEntry.native.mutations.map((m) => (
                        <RealNativeHudCard
                          key={m.id}
                          spec={activeEntry.native}
                          mutation={m}
                          override={phoneOverride}
                          layoutLabel="Mobile Portrait 390px"
                        />
                      ))}
                    </div>
                  </section>
                )}
                {(layoutFilter === 'all' || layoutFilter === 'landscape') && (
                  <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={sectionTitleStyle}>
                      Long Across the Bottom (natural width, max 960px)
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {activeEntry.native.mutations.map((m) => (
                        <RealNativeHudCard
                          key={m.id}
                          spec={activeEntry.native}
                          mutation={m}
                          override={landscapeOverride}
                          layoutLabel="Bottom Landscape ≤960px"
                        />
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const navBtnStyle: React.CSSProperties = {
  width: 30,
  height: 30,
  padding: 0,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface-subtle'),
  color: cssVar('text'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const galleryMicroBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  padding: '2px 6px',
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface-subtle'),
  color: cssVar('text-muted'),
  fontSize: 10,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const sectionTitleStyle: React.CSSProperties = {
  fontSize: 11.5,
  fontWeight: 700,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: cssVar('text-muted'),
};
