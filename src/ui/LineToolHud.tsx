import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { angleDeg, parameterContext, userLengthMm } from '../core/expressions/parameters';
import { evaluateExpression } from '../core/expressions/evaluator';
import { parseSketchLength, previewActiveCornerTool } from '../sketch/cornerToolShared';
import { withVirtualSolidEdges } from '../sketch/hostEdgePick';
import { isParametricExpr, sketchById } from '../sketch/model';
import { computePatternCircAngles } from '../sketch/patternCirc';
import { activePatternDistanceDirs, computePatternAxisOffsets } from '../sketch/patternRect';
import { sketchTangentCurve, useSketchStore } from '../sketch/store';
import { sketchTools } from '../sketch/registry';
import {
  armTouchInput,
  autoFocusSelect,
  bindDraggedInput,
  clearArmedTouchInput,
  getArmedTouchInput,
  handleSelectAllFocus,
  handleSelectAllMouseDown,
  handleSelectAllMouseUp,
  shouldAutoFocusInput,
} from './dragInput';
import { VariableOfferInput } from './VariableOfferInput';
import { formatUserLength } from '../core/expressions/units';
import { formatSketchMm } from '../sketch/snaps';
import { rectangleSize, RectMode, threePointRectangleSize } from '../sketch/rectangle';
import { circleLiveDiameter, CircleMode, fitTwoTangentCircle } from '../sketch/circle';
import { arcLiveHeight } from '../sketch/arc';
import { ellipseMinorAt } from '../sketch/ellipse';
import { clampPolygonSides, polygonLiveDiameter, PolygonMode } from '../sketch/polygon';
import { toPlaneUv } from '../viewport/planes';
import * as THREE from 'three';
import {
  QuickConstructionLineButton,
  launchQuickConstructionLine,
  resolveSketchLineEndpoints,
} from './QuickConstructionLineButton';
import {
  hudAccent,
  hudCommitBtnStyle,
  hudInputStyle,
  hudModeBtnStyle,
  hudStatusPillStyle,
  hudUnitStyle,
} from './hudStyles';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  HudStatusPill,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';

function heldLength(value: string): number | null {
  if (!value.trim()) return null;
  try {
    const mm = userLengthMm(value, parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(mm) && mm > 0 ? mm : null;
  } catch {
    return null;
  }
}

function heldAngle(value: string): number | null {
  const typed = Number(value);
  if (value.trim() !== '' && Number.isFinite(typed)) return typed;
  try {
    const deg = angleDeg(value, parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(deg) ? deg : null;
  } catch {
    return null;
  }
}

function heldCount(value: string): number | null {
  const typed = Number(value);
  if (value.trim() !== '' && Number.isFinite(typed)) return typed;
  try {
    const quantity = evaluateExpression(value, parameterContext(useDocumentStore.getState().document));
    if (quantity.dim.length !== 0 || quantity.dim.angle !== 0 || !Number.isFinite(quantity.value)) return null;
    return quantity.value;
  } catch {
    return null;
  }
}

/**
 * Line tool HUD bar.
 * The number you see while dragging is the field's text, and it stays selected
 * when the mouse stops. A typed length or angle replaces that text and holds.
 */
export function LineToolHud() {
  const mode = useSketchStore((s) => s.mode);
  const tool = useSketchStore((s) => s.tool);
  const showOrigin = useSketchStore((s) => s.showOrigin);
  const cancelDraw = useSketchStore((s) => s.cancel);
  const sketchId = useSketchStore((s) => s.sketchId);
  const lineMode = useSketchStore((s) => s.lineMode);
  const setLineMode = useSketchStore((s) => s.setLineMode);
  const drawConstruction = useSketchStore((s) => s.drawConstruction);
  const setDrawConstruction = useSketchStore((s) => s.setDrawConstruction);
  const rectMode = useSketchStore((s) => s.rectMode);
  const setRectMode = useSketchStore((s) => s.setRectMode);
  const circleMode = useSketchStore((s) => s.circleMode);
  const setCircleMode = useSketchStore((s) => s.setCircleMode);
  const circleTangentPicks = useSketchStore((s) => s.circleTangentPicks);
  const clearCircleTangentPicks = useSketchStore((s) => s.clearCircleTangentPicks);
  const polygonMode = useSketchStore((s) => s.polygonMode);
  const setPolygonMode = useSketchStore((s) => s.setPolygonMode);
  const polygonSides = useSketchStore((s) => s.polygonSides);
  const setPolygonSides = useSketchStore((s) => s.setPolygonSides);
  const plane = useSketchStore((s) => s.plane);
  const placement = useSketchStore((s) => s.placement);
  const draft = useSketchStore((s) => s.draft);
  const cursor = useSketchStore((s) => s.cursor);
  const lockLength = useSketchStore((s) => s.lockLength);
  const lockAngle = useSketchStore((s) => s.lockAngle);
  const setLockLength = useSketchStore((s) => s.setLockLength);
  const setLockAngle = useSketchStore((s) => s.setLockAngle);
  const setTypedLengthExpr = useSketchStore((s) => s.setTypedLengthExpr);
  const setTypedAngleExpr = useSketchStore((s) => s.setTypedAngleExpr);
  const parameters = useDocumentStore((s) => s.document.parameters);
  const commitLockedPoint = useSketchStore((s) => s.commitLockedPoint);
  const mirrorPick = useSketchStore((s) => s.mirrorPick);
  const mirrorObjectIds = useSketchStore((s) => s.mirrorObjectIds);
  const mirrorSolidEdges = useSketchStore((s) => s.mirrorSolidEdges);
  const mirrorAxisLineId = useSketchStore((s) => s.mirrorAxisLineId);
  const mirrorSolidAxis = useSketchStore((s) => s.mirrorSolidAxis);
  const setMirrorPick = useSketchStore((s) => s.setMirrorPick);
  const clearMirrorObjects = useSketchStore((s) => s.clearMirrorObjects);
  const clearMirrorAxis = useSketchStore((s) => s.clearMirrorAxis);
  const confirmMirror = useSketchStore((s) => s.confirmMirror);
  const quickLineReturn = useSketchStore((s) => s.quickLineReturn);
  const offsetTarget = useSketchStore((s) => s.offsetTarget);
  const offsetMode = useSketchStore((s) => s.offsetMode);
  const setOffsetMode = useSketchStore((s) => s.setOffsetMode);
  const offsetDistance = useSketchStore((s) => s.offsetDistance);
  const offsetDistanceTyped = useSketchStore((s) => s.offsetDistanceTyped);
  const setOffsetDistance = useSketchStore((s) => s.setOffsetDistance);
  const offsetDistance2 = useSketchStore((s) => s.offsetDistance2);
  const setOffsetDistance2 = useSketchStore((s) => s.setOffsetDistance2);
  const flipOffset = useSketchStore((s) => s.flipOffset);
  const confirmOffset = useSketchStore((s) => s.confirmOffset);
  const cornerPicks = useSketchStore((s) => s.cornerPicks);
  const editingCornerId = useSketchStore((s) => s.editingCornerId);
  const cornerActiveLineId = useSketchStore((s) => s.cornerActiveLineId);
  const clearCornerPicks = useSketchStore((s) => s.clearCornerPicks);
  const switchCornerTool = useSketchStore((s) => s.switchCornerTool);
  const sketchFilletRadius = useSketchStore((s) => s.sketchFilletRadius);
  const sketchFilletRadiusTyped = useSketchStore((s) => s.sketchFilletRadiusTyped);
  const setSketchFilletRadius = useSketchStore((s) => s.setSketchFilletRadius);
  const sketchFilletType = useSketchStore((s) => s.sketchFilletType);
  const setSketchFilletType = useSketchStore((s) => s.setSketchFilletType);
  const sketchFilletDist2 = useSketchStore((s) => s.sketchFilletDist2);
  const setSketchFilletDist2 = useSketchStore((s) => s.setSketchFilletDist2);
  const swapSketchFilletDistances = useSketchStore((s) => s.swapSketchFilletDistances);
  const sketchFilletContinuity = useSketchStore((s) => s.sketchFilletContinuity);
  const setSketchFilletContinuity = useSketchStore((s) => s.setSketchFilletContinuity);
  const sketchFilletFullness = useSketchStore((s) => s.sketchFilletFullness);
  const setSketchFilletFullness = useSketchStore((s) => s.setSketchFilletFullness);
  const sketchFilletSkew = useSketchStore((s) => s.sketchFilletSkew);
  const setSketchFilletSkew = useSketchStore((s) => s.setSketchFilletSkew);
  const sketchFilletPrintFlip = useSketchStore((s) => s.sketchFilletPrintFlip);
  const toggleSketchFilletPrintFlip = useSketchStore((s) => s.toggleSketchFilletPrintFlip);
  const sketchFilletPrintAngle = useSketchStore((s) => s.sketchFilletPrintAngle);
  const setSketchFilletPrintAngle = useSketchStore((s) => s.setSketchFilletPrintAngle);
  const confirmSketchFillet = useSketchStore((s) => s.confirmSketchFillet);
  const chamferMode = useSketchStore((s) => s.chamferMode);
  const setChamferMode = useSketchStore((s) => s.setChamferMode);
  const chamferDist1 = useSketchStore((s) => s.chamferDist1);
  const chamferDist2 = useSketchStore((s) => s.chamferDist2);
  const chamferDistTyped = useSketchStore((s) => s.chamferDistTyped);
  const setChamferDist1 = useSketchStore((s) => s.setChamferDist1);
  const setChamferDist2 = useSketchStore((s) => s.setChamferDist2);
  const swapChamferDistances = useSketchStore((s) => s.swapChamferDistances);
  const confirmChamfer = useSketchStore((s) => s.confirmChamfer);
  const sketchMoveIds = useSketchStore((s) => s.sketchMoveIds);
  const sketchMovePickPivot = useSketchStore((s) => s.sketchMovePickPivot);
  const sketchMoveTx = useSketchStore((s) => s.sketchMoveTx);
  const sketchMoveTy = useSketchStore((s) => s.sketchMoveTy);
  const sketchMoveAngle = useSketchStore((s) => s.sketchMoveAngle);
  const sketchMoveCopy = useSketchStore((s) => s.sketchMoveCopy);
  const sketchMoveActiveEdit = useSketchStore((s) => s.sketchMoveActiveEdit);
  const sketchMoveEditText = useSketchStore((s) => s.sketchMoveEditText);
  const sketchMoveDragSeq = useSketchStore((s) => s.sketchMoveDragSeq);
  const clearSketchMoveIds = useSketchStore((s) => s.clearSketchMoveIds);
  const setSketchMovePickPivot = useSketchStore((s) => s.setSketchMovePickPivot);
  const setSketchMoveCopy = useSketchStore((s) => s.setSketchMoveCopy);
  const setSketchMoveEditText = useSketchStore((s) => s.setSketchMoveEditText);
  const confirmSketchMove = useSketchStore((s) => s.confirmSketchMove);
  const patternObjectIds = useSketchStore((s) => s.patternObjectIds);
  const patternSolidEdges = useSketchStore((s) => s.patternSolidEdges);
  const patternMode = useSketchStore((s) => s.patternMode);
  const patternAxisSwap = useSketchStore((s) => s.patternAxisSwap);
  const patternEditDirs = useSketchStore((s) => s.patternEditDirs);
  const patternStepType = useSketchStore((s) => s.patternStepType);
  const patternPick = useSketchStore((s) => s.patternPick);
  const patternCount1 = useSketchStore((s) => s.patternCount1);
  const patternDist1 = useSketchStore((s) => s.patternDist1);
  const patternCount2 = useSketchStore((s) => s.patternCount2);
  const patternDist2 = useSketchStore((s) => s.patternDist2);
  const patternAxis1Start = useSketchStore((s) => s.patternAxis1Start);
  const patternAxis1End = useSketchStore((s) => s.patternAxis1End);
  const patternAxis2Start = useSketchStore((s) => s.patternAxis2Start);
  const patternAxis2End = useSketchStore((s) => s.patternAxis2End);
  const clearPatternObjects = useSketchStore((s) => s.clearPatternObjects);
  const setPatternMode = useSketchStore((s) => s.setPatternMode);
  const setPatternStepType = useSketchStore((s) => s.setPatternStepType);
  const setPatternPick = useSketchStore((s) => s.setPatternPick);
  const setPatternCount1 = useSketchStore((s) => s.setPatternCount1);
  const setPatternDist1 = useSketchStore((s) => s.setPatternDist1);
  const setPatternCount2 = useSketchStore((s) => s.setPatternCount2);
  const setPatternDist2 = useSketchStore((s) => s.setPatternDist2);
  const clearPatternAxis1 = useSketchStore((s) => s.clearPatternAxis1);
  const clearPatternAxis2 = useSketchStore((s) => s.clearPatternAxis2);
  const confirmPatternRect = useSketchStore((s) => s.confirmPatternRect);
  const patternCircObjectIds = useSketchStore((s) => s.patternCircObjectIds);
  const patternCircSolidEdges = useSketchStore((s) => s.patternCircSolidEdges);
  const patternCircCenter = useSketchStore((s) => s.patternCircCenter);
  const patternCircCount = useSketchStore((s) => s.patternCircCount);
  const patternCircType = useSketchStore((s) => s.patternCircType);
  const patternCircAngle = useSketchStore((s) => s.patternCircAngle);
  const patternCircFlip = useSketchStore((s) => s.patternCircFlip);
  const patternCircPick = useSketchStore((s) => s.patternCircPick);
  const clearPatternCircObjects = useSketchStore((s) => s.clearPatternCircObjects);
  const setPatternCircPick = useSketchStore((s) => s.setPatternCircPick);
  const setPatternCircCenter = useSketchStore((s) => s.setPatternCircCenter);
  const setPatternCircCount = useSketchStore((s) => s.setPatternCircCount);
  const setPatternCircType = useSketchStore((s) => s.setPatternCircType);
  const setPatternCircAngle = useSketchStore((s) => s.setPatternCircAngle);
  const flipPatternCirc = useSketchStore((s) => s.flipPatternCirc);
  const confirmPatternCirc = useSketchStore((s) => s.confirmPatternCirc);
  const cancelSketch = useSketchStore((s) => s.cancel);
  const documentState = useDocumentStore((s) => s.document);

  const lengthRef = useRef<HTMLInputElement>(null);
  const angleRef = useRef<HTMLInputElement>(null);
  const offsetInputRef = useRef<HTMLInputElement>(null);
  const offsetInput2Ref = useRef<HTMLInputElement>(null);
  const filletRadiusRef = useRef<HTMLInputElement>(null);
  const filletDist2Ref = useRef<HTMLInputElement>(null);
  const chamferD1Ref = useRef<HTMLInputElement>(null);
  const chamferD2Ref = useRef<HTMLInputElement>(null);
  const sketchMoveInputRef = useRef<HTMLInputElement>(null);
  const patternD1Ref = useRef<HTMLInputElement>(null);
  const patternD2Ref = useRef<HTMLInputElement>(null);
  const patternCircAngleRef = useRef<HTMLInputElement>(null);
  const editingLength = useRef(false);
  const editingAngle = useRef(false);
  const [length, setLength] = useState('0');
  const [angle, setAngle] = useState('0');
  const [focused, setFocused] = useState<'length' | 'angle' | null>('length');
  const [offsetHot, setOffsetHot] = useState(false);
  const [offset2Hot, setOffset2Hot] = useState(false);
  const [filletHot, setFilletHot] = useState(false);
  const [filletDist2Hot, setFilletDist2Hot] = useState(false);
  const [chamferHot, setChamferHot] = useState<'d1' | 'd2' | null>(null);
  const [sketchMoveHot, setSketchMoveHot] = useState(false);
  const [patternHot, setPatternHot] = useState<'d1' | 'd2' | null>(null);
  const [patternCircAngleHot, setPatternCircAngleHot] = useState(false);

  const from = draft.length ? draft[draft.length - 1] : null;
  const rectangle = tool === 'rectangle';
  const circle = tool === 'circle';
  const arc = tool === 'arc';
  const ellipse = tool === 'ellipse';
  const polygon = tool === 'polygon';
  let liveLength = '0';
  let liveAngle = polygon ? String(polygonSides) : '0';
  if (from && cursor && plane) {
    const a = toPlaneUv(new THREE.Vector3(...from), plane, placement);
    const b = toPlaneUv(new THREE.Vector3(...cursor), plane, placement);
    if (arc) {
      if (draft.length >= 2) {
        const uvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
        const h = Math.abs(arcLiveHeight(uvs[0], uvs[1], b));
        liveLength = formatUserLength(h);
      } else {
        const du = b[0] - a[0];
        const dv = b[1] - a[1];
        liveLength = formatUserLength(Math.hypot(du, dv));
        liveAngle = ((Math.atan2(dv, du) * 180) / Math.PI).toFixed(1);
      }
    } else if (ellipse) {
      if (draft.length >= 2) {
        const uvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
        liveLength = formatUserLength(ellipseMinorAt(uvs[0], uvs[1], b));
      } else {
        const du = b[0] - a[0];
        const dv = b[1] - a[1];
        liveLength = formatUserLength(Math.hypot(du, dv));
        liveAngle = ((Math.atan2(dv, du) * 180) / Math.PI).toFixed(1);
      }
    } else if (circle) {
      if (circleMode === 'twoTangent') {
        if (circleTangentPicks.length >= 2 && sketchId) {
          const sk = sketchById(documentState, sketchId);
          if (sk) {
            const ctx = parameterContext(documentState);
            const c1 = sketchTangentCurve(sk, circleTangentPicks[0].curveId, ctx);
            const c2 = sketchTangentCurve(sk, circleTangentPicks[1].curveId, ctx);
            if (c1 && c2) {
              const fitted = fitTwoTangentCircle(c1, c2, [b[0], b[1]], lockLength != null ? lockLength / 2 : null);
              if (fitted) liveLength = formatUserLength(fitted.diameter);
            }
          }
        }
      } else {
        const uvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
        const dia = circleLiveDiameter(circleMode, uvs, b);
        liveLength = formatUserLength(dia);
      }
    } else if (polygon) {
      liveLength = formatUserLength(polygonLiveDiameter([a[0], a[1]], [b[0], b[1]]));
    } else if (rectangle) {
      if (rectMode === 'threePoint') {
        if (draft.length >= 2) {
          const uvs = draft.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
          const size = threePointRectangleSize(uvs[0], uvs[1], b);
          liveLength = formatUserLength(size.height);
        } else {
          const du = b[0] - a[0];
          const dv = b[1] - a[1];
          liveLength = formatUserLength(Math.hypot(du, dv));
          liveAngle = ((Math.atan2(dv, du) * 180) / Math.PI).toFixed(1);
        }
      } else {
        const size = rectangleSize(rectMode, a, b);
        liveLength = formatUserLength(size.width);
        liveAngle = formatUserLength(size.height);
      }
    } else {
      const du = b[0] - a[0];
      const dv = b[1] - a[1];
      const dist = Math.hypot(du, dv);
      liveLength = formatUserLength(lineMode === 'symmetric' ? dist * 2 : dist);
      liveAngle = ((Math.atan2(dv, du) * 180) / Math.PI).toFixed(1);
    }
  }

  const chain = `${mode}:${tool}:${lineMode}:${rectMode}:${circleMode}:${polygonMode}:${draft.length}`;
  const chainRef = useRef(chain);
  if (chainRef.current !== chain) {
    chainRef.current = chain;
    editingLength.current = false;
    editingAngle.current = false;
    if (!shouldAutoFocusInput()) clearArmedTouchInput();
  }

  const trimOrExtend = tool === 'trim' || tool === 'extend';
  const noNumericHud =
    trimOrExtend ||
    tool === 'point' ||
    tool === 'spline' ||
    tool === 'mirror' ||
    tool === 'offset' ||
    tool === 'sketchFillet' ||
    tool === 'chamfer' ||
    tool === 'sketchMove' ||
    tool === 'patternRect' ||
    tool === 'patternCirc';

  useEffect(() => {
    if (mode !== 'draw' || tool !== 'offset') return;
    const u1 = bindDraggedInput('sketch-offset', () => offsetInputRef.current);
    const u2 = bindDraggedInput('sketch-offset-2', () => offsetInput2Ref.current);
    return () => {
      u1();
      u2();
    };
  }, [mode, tool]);

  useEffect(() => {
    if (mode !== 'draw' || tool !== 'sketchFillet') return;
    const unbindR = bindDraggedInput('sketch-fillet-radius', () => filletRadiusRef.current);
    const unbindD2 = bindDraggedInput('sketch-fillet-d2', () => filletDist2Ref.current);
    return () => {
      unbindR();
      unbindD2();
    };
  }, [mode, tool]);

  useEffect(() => {
    if (mode !== 'draw' || tool !== 'chamfer') return;
    const u1 = bindDraggedInput('sketch-chamfer-d1', () => chamferD1Ref.current);
    const u2 = bindDraggedInput('sketch-chamfer-d2', () => chamferD2Ref.current);
    return () => {
      u1();
      u2();
    };
  }, [mode, tool]);

  useEffect(() => {
    if (mode !== 'draw' || tool !== 'patternRect') return;
    if (patternMode !== 'distance' && patternMode !== 'first') return;
    const u1 = bindDraggedInput('sketch-pattern-d1', () => patternD1Ref.current);
    const u2 = bindDraggedInput('sketch-pattern-d2', () => patternD2Ref.current);
    return () => {
      u1();
      u2();
    };
  }, [mode, tool, patternMode]);

  useEffect(() => {
    if (mode !== 'draw' || tool !== 'sketchMove' || !sketchMoveActiveEdit) return;
    return bindDraggedInput('move-active', () => sketchMoveInputRef.current);
  }, [mode, tool, !!sketchMoveActiveEdit]);

  useEffect(() => {
    if (mode !== 'draw' || tool !== 'patternCirc' || patternCircType === 'full') return;
    return bindDraggedInput('sketch-pattern-circ-angle', () => patternCircAngleRef.current);
  }, [mode, tool, patternCircType]);

  useLayoutEffect(() => {
    if (mode !== 'draw' || tool !== 'sketchMove' || !sketchMoveActiveEdit) return;
    autoFocusSelect(sketchMoveInputRef.current);
  }, [
    mode,
    tool,
    sketchMoveActiveEdit?.kind,
    sketchMoveActiveEdit?.axis,
    sketchMoveActiveEdit?.dragging,
    sketchMoveDragSeq,
  ]);

  useLayoutEffect(() => {
    if (mode !== 'draw' || tool !== 'offset' || !offsetTarget || offsetDistanceTyped) return;
    autoFocusSelect(offsetInputRef.current);
  }, [mode, tool, offsetTarget, offsetDistance, offsetDistanceTyped]);

  useLayoutEffect(() => {
    if (mode !== 'draw' || tool !== 'sketchFillet' || cornerPicks.length === 0 || sketchFilletRadiusTyped) return;
    autoFocusSelect(filletRadiusRef.current);
  }, [mode, tool, cornerPicks.length, sketchFilletRadius, sketchFilletRadiusTyped]);

  useLayoutEffect(() => {
    if (mode !== 'draw' || tool !== 'chamfer' || cornerPicks.length === 0 || chamferDistTyped) return;
    autoFocusSelect(chamferD1Ref.current);
  }, [mode, tool, cornerPicks.length, chamferDist1, chamferDistTyped]);

  const hasFirstPoint = draft.length > 0;

  useLayoutEffect(() => {
    if (mode !== 'draw' || noNumericHud || !hasFirstPoint || editingLength.current || lockLength != null) return;
    if (length !== liveLength) {
      setLength(liveLength);
      return;
    }
    const field = lengthRef.current;
    if (!field || document.activeElement === angleRef.current) return;
    if (!shouldAutoFocusInput()) {
      if (getArmedTouchInput() !== angleRef.current) {
        armTouchInput(field, 'select');
      }
      return;
    }
    if (document.activeElement !== field) field.focus();
    if (field.selectionStart === field.selectionEnd) field.select();
  }, [mode, noNumericHud, hasFirstPoint, lockLength, length, liveLength]);

  useLayoutEffect(() => {
    if (mode !== 'draw' || noNumericHud || !hasFirstPoint || editingAngle.current || lockAngle != null) return;
    if (angle !== liveAngle) {
      setAngle(liveAngle);
      return;
    }
    const field = angleRef.current;
    if (!field || !shouldAutoFocusInput() || document.activeElement !== field) return;
    if (field.selectionStart === field.selectionEnd) field.select();
  }, [mode, noNumericHud, hasFirstPoint, lockAngle, angle, liveAngle]);

  useEffect(() => {
    if (mode !== 'draw' || !editingLength.current) return;
    const next = heldLength(length);
    if (next != null) setLockLength(next);
  }, [parameters, length, mode, setLockLength]);

  useEffect(() => {
    if (mode !== 'draw' || !editingAngle.current) return;
    if (polygon) {
      const sides = heldCount(angle);
      if (sides != null) setPolygonSides(clampPolygonSides(sides));
      return;
    }
    const next = rectangle ? heldLength(angle) : heldAngle(angle);
    if (next != null) setLockAngle(next);
  }, [parameters, angle, mode, polygon, rectangle, setLockAngle, setPolygonSides]);

  const pickMode = mode === 'pick-plane' || mode === 'pick-sketch';
  const hasVisibleSketch = documentState.features.some(
    (feature) => feature.type === 'sketch' && !feature.suppressed,
  );
  if (pickMode) {
    const toolLabel: Record<string, string> = {
      line: 'Line',
      rectangle: 'Rectangle',
      circle: 'Circle',
      arc: 'Arc',
      ellipse: 'Ellipse',
      spline: 'Spline',
      polygon: 'Polygon',
      trim: 'Trim',
      extend: 'Extend',
      mirror: 'Mirror',
      offset: 'Offset',
      sketchFillet: 'Fillet',
      chamfer: 'Chamfer',
      sketchMove: 'Move',
      patternRect: 'Rectangular Pattern',
      patternCirc: 'Circular Pattern',
    };
    const label = toolLabel[tool] ?? 'Sketch';
    const prompt =
      mode === 'pick-sketch'
        ? hasVisibleSketch
          ? 'Pick an existing sketch or closed profile to edit'
          : 'No sketches found — create a sketch first'
        : showOrigin
          ? 'Pick an origin plane, closed sketch, or ViewCube face'
          : 'Pick a solid face, closed sketch, or ViewCube face';
    return (
      <ToolHudShell
        as="div"
        category="sketch"
        toolId={tool}
        title={label}
        onClose={cancelDraw}
        closeLabel={`Cancel ${label}`}
      >
        <HudStatusPill category="sketch" active>
          <span style={{ color: cssVar('text-muted'), fontSize: 12 }}>{prompt}</span>
        </HudStatusPill>
      </ToolHudShell>
    );
  }

  if (mode !== 'draw') return null;

  if (tool === 'patternRect') {
    const sk = sketchId ? sketchById(documentState, sketchId) : null;
    const ctx = parameterContext(documentState);
    const d1Val = parseSketchLength(patternDist1, 0);
    const d2Val = parseSketchLength(patternDist2, 0);
    const showAxis2Qty =
      patternMode === 'distance'
        ? Math.abs(d2Val) > 1e-6
        : Boolean(patternAxis2Start && patternAxis2End);
    const patternDirs = activePatternDistanceDirs(patternEditDirs, patternAxisSwap);
    const virtualPattern = sk ? withVirtualSolidEdges(sk, patternSolidEdges) : null;
    const totalPatternObjectCount = patternObjectIds.length + patternSolidEdges.length;
    const offsetsResult = virtualPattern
      ? computePatternAxisOffsets(
          virtualPattern.sketch,
          [...patternObjectIds, ...virtualPattern.solidIds],
          {
            mode: patternMode,
            count1: patternCount1,
            distance1: d1Val,
            dir1: patternDirs.dir1,
            count2: patternCount2,
            distance2: d2Val,
            dir2: patternDirs.dir2,
            stepType: patternStepType,
            axis1Start: patternAxis1Start?.uv ?? null,
            axis1End: patternAxis1End?.uv ?? null,
            axis2Start: patternAxis2Start?.uv ?? null,
            axis2End: patternAxis2End?.uv ?? null,
          },
          ctx,
        )
      : null;
    const canOk = Boolean(offsetsResult && offsetsResult.offsets.length > 0);
    const axis1Label =
      patternPick === 'axis1Start'
        ? 'Axis 1: Pick Start'
        : patternPick === 'axis1End'
          ? 'Axis 1: Pick End'
          : patternAxis1Start && patternAxis1End
            ? 'Axis 1 ✓'
            : 'Axis 1';
    const axis2Label =
      patternPick === 'axis2Start'
        ? 'Axis 2: Pick Start'
        : patternPick === 'axis2End'
          ? 'Axis 2: Pick End'
          : patternAxis2Start && patternAxis2End
            ? 'Axis 2 ✓'
            : 'Axis 2';
    const first1Label =
      patternPick === 'axis1Start'
        ? 'Axis 1: Pick start'
        : patternPick === 'axis1End'
          ? 'Axis 1: Pick copy 2'
          : patternAxis1Start && patternAxis1End
            ? 'Axis 1 ✓'
            : 'Axis 1';
    const first2Label =
      patternPick === 'axis2Start'
        ? 'Axis 2: Pick start'
        : patternPick === 'axis2End'
          ? 'Axis 2: Pick copy 2'
          : patternAxis2Start && patternAxis2End
            ? 'Axis 2 ✓'
            : 'Axis 2';

    const launchQuickPatternAxisLine = (axis: 1 | 2) => {
      const snap = useSketchStore.getState();
      const saved = {
        sketchId: snap.sketchId,
        editingPatternId: snap.editingPatternId,
        patternObjectIds: [...snap.patternObjectIds],
        patternSolidEdges: [...snap.patternSolidEdges],
        patternMode: snap.patternMode,
        patternStepType: snap.patternStepType,
        patternCount1: snap.patternCount1,
        patternCount2: snap.patternCount2,
        patternDist1: snap.patternDist1,
        patternDist2: snap.patternDist2,
        patternAxis1Start: snap.patternAxis1Start,
        patternAxis1End: snap.patternAxis1End,
        patternAxis1Dir: snap.patternAxis1Dir,
        patternAxis2Start: snap.patternAxis2Start,
        patternAxis2End: snap.patternAxis2End,
        patternAxis2Dir: snap.patternAxis2Dir,
        patternAxisSwap: snap.patternAxisSwap,
        patternPick: snap.patternPick,
        patternEditDirs: snap.patternEditDirs,
      };
      launchQuickConstructionLine('Rectangular Pattern', (lineId) => {
        const ends = resolveSketchLineEndpoints(saved.sketchId, lineId);
        let nextAxis1Start = saved.patternAxis1Start;
        let nextAxis1End = saved.patternAxis1End;
        let nextAxis1Dir = saved.patternAxis1Dir;
        let nextDist1 = saved.patternDist1;
        let nextAxis2Start = saved.patternAxis2Start;
        let nextAxis2End = saved.patternAxis2End;
        let nextAxis2Dir = saved.patternAxis2Dir;
        let nextDist2 = saved.patternDist2;
        let nextPick = saved.patternPick;

        if (ends && lineId) {
          const dx = ends.end[0] - ends.start[0];
          const dy = ends.end[1] - ends.start[1];
          const len = Math.hypot(dx, dy);
          const dir: [number, number] | null = len > 1e-9 ? [dx / len, dy / len] : null;
          const startPick = { uv: ends.start, lineId, anchor: { kind: 'line' as const, lineId } };
          const endPick = { uv: ends.end, lineId, anchor: { kind: 'line' as const, lineId } };
          if (axis === 1) {
            nextAxis1Start = startPick;
            nextAxis1End = endPick;
            nextAxis1Dir = dir;
            if (saved.patternMode === 'first') nextDist1 = formatSketchMm(len);
            nextPick = 'axis2Start';
          } else {
            nextAxis2Start = startPick;
            nextAxis2End = endPick;
            nextAxis2Dir = dir;
            if (saved.patternMode === 'first') nextDist2 = formatSketchMm(len);
            nextPick = 'objects';
          }
        }

        useSketchStore.setState({
          mode: 'draw',
          tool: 'patternRect',
          editingPatternId: saved.editingPatternId,
          patternObjectIds: saved.patternObjectIds,
          patternSolidEdges: saved.patternSolidEdges,
          patternMode: saved.patternMode,
          patternStepType: saved.patternStepType,
          patternCount1: saved.patternCount1,
          patternCount2: saved.patternCount2,
          patternDist1: nextDist1,
          patternDist2: nextDist2,
          patternAxis1Start: nextAxis1Start,
          patternAxis1End: nextAxis1End,
          patternAxis1Dir: nextAxis1Dir,
          patternAxis2Start: nextAxis2Start,
          patternAxis2End: nextAxis2End,
          patternAxis2Dir: nextAxis2Dir,
          patternAxisSwap: saved.patternAxisSwap,
          patternPick: nextPick,
          patternEditDirs: saved.patternEditDirs,
        });
      });
    };

    const axisLabelStyle: React.CSSProperties = {
      fontSize: 11,
      color: cssVar('text-muted'),
      whiteSpace: 'nowrap',
      minWidth: 42,
    };
    const axisStackStyle: React.CSSProperties = {
      display: 'grid',
      gridTemplateColumns: patternMode === 'distance' ? 'auto auto auto' : 'minmax(0, max-content) auto auto',
      columnGap: 8,
      rowGap: 6,
      alignItems: 'center',
    };

    return (
      <ToolHudShell
        category="sketch"
        toolId="patternRect"
        title="Rect Pattern"
        onSubmit={confirmPatternRect}
        onClose={cancelSketch}
        closeLabel="Cancel rectangular pattern"
      >
        <HudSegmented ariaLabel="Pattern mode">
          <AdaptiveSketchBtn
            on={patternMode === 'distance'}
            ariaPressed={patternMode === 'distance'}
            onClick={() => setPatternMode('distance')}
          >
            Distance
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={patternMode === 'points'}
            ariaPressed={patternMode === 'points'}
            onClick={() => setPatternMode('points')}
          >
            Between Points
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={patternMode === 'first'}
            ariaPressed={patternMode === 'first'}
            onClick={() => setPatternMode('first')}
          >
            First Point
          </AdaptiveSketchBtn>
        </HudSegmented>

        <AdaptivePill on={patternPick === 'objects' || (patternMode === 'distance' && totalPatternObjectCount > 0)}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setPatternPick('objects')}
            style={mirrorPillHit(patternPick === 'objects' || (patternMode === 'distance' && totalPatternObjectCount > 0))}
          >
            {totalPatternObjectCount > 0 ? `Objects (${totalPatternObjectCount})` : 'Objects'}
          </button>
          {totalPatternObjectCount > 0 ? (
            <button
              type="button"
              aria-label="Clear objects"
              title="Clear selected objects"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearPatternObjects();
              }}
              style={mirrorClearBtn}
            >
              ×
            </button>
          ) : null}
        </AdaptivePill>

        {patternMode === 'distance' ? (
          <>
            <AdaptiveRectAxes gridStyle={axisStackStyle}>
              <AdaptiveRectAxisRow title="Axis 1">
                <HorizontalOnlyAxisLabel style={axisLabelStyle}>Axis 1</HorizontalOnlyAxisLabel>
                <QtyNumberField
                  title="Axis 1 quantity"
                  ariaLabel="Axis 1 quantity"
                  value={patternCount1}
                  onChange={setPatternCount1}
                />
                <SketchBoxLabel hot={patternHot === 'd1'}>
                  <SketchOfferInput
                    ref={patternD1Ref}
                    horizontalWidth={56}
                    value={patternDist1.replace(/mm$/i, '')}
                    placeholder="0"
                    aria-label="Axis 1 distance in millimeters"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    onFocus={() => setPatternHot('d1')}
                    onBlur={() => setPatternHot(null)}
                    onChange={(event) => setPatternDist1(event.target.value, 'type')}
                  />
                  <LengthUnitLabel style={{ paddingRight: 7, color: cssVar('text-muted'), fontSize: 11 }} />
                </SketchBoxLabel>
              </AdaptiveRectAxisRow>

              <AdaptiveRectAxisRow title="Axis 2">
                <HorizontalOnlyAxisLabel style={axisLabelStyle}>Axis 2</HorizontalOnlyAxisLabel>
                {showAxis2Qty ? (
                  <QtyNumberField
                    title="Axis 2 quantity"
                    ariaLabel="Axis 2 quantity"
                    value={patternCount2}
                    onChange={setPatternCount2}
                  />
                ) : null}
                <SketchBoxLabel hot={patternHot === 'd2'}>
                  <SketchOfferInput
                    ref={patternD2Ref}
                    horizontalWidth={56}
                    value={patternDist2.replace(/mm$/i, '')}
                    placeholder="0"
                    aria-label="Axis 2 distance in millimeters"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    onFocus={() => setPatternHot('d2')}
                    onBlur={() => setPatternHot(null)}
                    onChange={(event) => setPatternDist2(event.target.value, 'type')}
                  />
                  <LengthUnitLabel style={{ paddingRight: 7, color: cssVar('text-muted'), fontSize: 11 }} />
                </SketchBoxLabel>
              </AdaptiveRectAxisRow>
            </AdaptiveRectAxes>

            <HudSegmented ariaLabel="Distance step type">
              <AdaptiveSketchBtn
                on={patternStepType === 'total'}
                ariaPressed={patternStepType === 'total'}
                onClick={() => setPatternStepType('total')}
              >
                Total
              </AdaptiveSketchBtn>
              <AdaptiveSketchBtn
                on={patternStepType === 'spacing'}
                ariaPressed={patternStepType === 'spacing'}
                onClick={() => setPatternStepType('spacing')}
              >
                Spacing
              </AdaptiveSketchBtn>
            </HudSegmented>
          </>
        ) : patternMode === 'first' ? (
          <AdaptiveRectAxes gridStyle={axisStackStyle}>
            <AdaptiveRectAxisRow title="Axis 1">
              <AdaptivePill on={patternPick === 'axis1Start' || patternPick === 'axis1End'} stretch={false}>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() =>
                    setPatternPick(patternAxis1Start && !patternAxis1End ? 'axis1End' : 'axis1Start')
                  }
                  style={mirrorPillHit(patternPick === 'axis1Start' || patternPick === 'axis1End')}
                >
                  {first1Label}
                </button>
                {patternAxis1Start || patternAxis1End ? (
                  <button
                    type="button"
                    aria-label="Clear Axis 1"
                    title="Clear Axis 1 points"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      clearPatternAxis1();
                    }}
                    style={mirrorClearBtn}
                  >
                    ×
                  </button>
                ) : null}
              </AdaptivePill>
              <QuickConstructionLineButton
                toolLabel="Rectangular Pattern"
                title="Draw quick construction line for Axis 1 (returns here with it selected)"
                onLaunch={() => launchQuickPatternAxisLine(1)}
              />
              <QtyNumberField
                title="Axis 1 quantity"
                ariaLabel="Axis 1 quantity"
                value={patternCount1}
                onChange={setPatternCount1}
              />
              <SketchBoxLabel hot={patternHot === 'd1'} title="Spacing between the first and second copy">
                <SketchOfferInput
                  ref={patternD1Ref}
                  horizontalWidth={56}
                  value={patternDist1.replace(/mm$/i, '')}
                  placeholder="0"
                  aria-label="Axis 1 spacing in millimeters"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!patternAxis1Start || !patternAxis1End}
                  onFocus={() => setPatternHot('d1')}
                  onBlur={() => setPatternHot(null)}
                  onChange={(event) => setPatternDist1(event.target.value, 'type')}
                  style={{
                    opacity: patternAxis1Start && patternAxis1End ? 1 : 0.45,
                  }}
                />
                <LengthUnitLabel style={{ paddingRight: 7, color: cssVar('text-muted'), fontSize: 11 }} />
              </SketchBoxLabel>
            </AdaptiveRectAxisRow>

            <AdaptiveRectAxisRow title="Axis 2">
              <AdaptivePill on={patternPick === 'axis2Start' || patternPick === 'axis2End'} stretch={false}>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() =>
                    setPatternPick(patternAxis2Start && !patternAxis2End ? 'axis2End' : 'axis2Start')
                  }
                  style={mirrorPillHit(patternPick === 'axis2Start' || patternPick === 'axis2End')}
                >
                  {first2Label}
                </button>
                {patternAxis2Start || patternAxis2End ? (
                  <button
                    type="button"
                    aria-label="Clear Axis 2"
                    title="Clear Axis 2 points"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      clearPatternAxis2();
                    }}
                    style={mirrorClearBtn}
                  >
                    ×
                  </button>
                ) : null}
              </AdaptivePill>
              <QuickConstructionLineButton
                toolLabel="Rectangular Pattern"
                title="Draw quick construction line for Axis 2 (returns here with it selected)"
                onLaunch={() => launchQuickPatternAxisLine(2)}
              />
              {showAxis2Qty ? (
                <QtyNumberField
                  title="Axis 2 quantity"
                  ariaLabel="Axis 2 quantity"
                  value={patternCount2}
                  onChange={setPatternCount2}
                />
              ) : null}
              <SketchBoxLabel hot={patternHot === 'd2'} title="Spacing between the first and second copy">
                <SketchOfferInput
                  ref={patternD2Ref}
                  horizontalWidth={56}
                  value={patternDist2.replace(/mm$/i, '')}
                  placeholder="0"
                  aria-label="Axis 2 spacing in millimeters"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!patternAxis2Start || !patternAxis2End}
                  onFocus={() => setPatternHot('d2')}
                  onBlur={() => setPatternHot(null)}
                  onChange={(event) => setPatternDist2(event.target.value, 'type')}
                  style={{
                    opacity: patternAxis2Start && patternAxis2End ? 1 : 0.45,
                  }}
                />
                <LengthUnitLabel style={{ paddingRight: 7, color: cssVar('text-muted'), fontSize: 11 }} />
              </SketchBoxLabel>
            </AdaptiveRectAxisRow>
          </AdaptiveRectAxes>
        ) : (
          <AdaptiveRectAxes gridStyle={axisStackStyle}>
            <AdaptiveRectAxisRow title="Axis 1">
              <AdaptivePill on={patternPick === 'axis1Start' || patternPick === 'axis1End'} stretch={false}>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() =>
                    setPatternPick(patternAxis1Start && !patternAxis1End ? 'axis1End' : 'axis1Start')
                  }
                  style={mirrorPillHit(patternPick === 'axis1Start' || patternPick === 'axis1End')}
                >
                  {axis1Label}
                </button>
                {patternAxis1Start || patternAxis1End ? (
                  <button
                    type="button"
                    aria-label="Clear Axis 1"
                    title="Clear Axis 1 points"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      clearPatternAxis1();
                    }}
                    style={mirrorClearBtn}
                  >
                    ×
                  </button>
                ) : null}
              </AdaptivePill>
              <QuickConstructionLineButton
                toolLabel="Rectangular Pattern"
                title="Draw quick construction line for Axis 1 (returns here with it selected)"
                onLaunch={() => launchQuickPatternAxisLine(1)}
              />
              <QtyNumberField
                title="Axis 1 quantity"
                ariaLabel="Axis 1 quantity"
                value={patternCount1}
                onChange={setPatternCount1}
              />
              <span
                style={{
                  fontSize: 11,
                  color: cssVar('text-muted'),
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  whiteSpace: 'nowrap',
                  minWidth: 72,
                }}
                title="Equal end margin and gap between copies"
              >
                {offsetsResult?.axis1Info ? `m ${formatSketchMm(offsetsResult.axis1Info.margin)}` : ''}
              </span>
            </AdaptiveRectAxisRow>

            <AdaptiveRectAxisRow title="Axis 2">
              <AdaptivePill on={patternPick === 'axis2Start' || patternPick === 'axis2End'} stretch={false}>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() =>
                    setPatternPick(patternAxis2Start && !patternAxis2End ? 'axis2End' : 'axis2Start')
                  }
                  style={mirrorPillHit(patternPick === 'axis2Start' || patternPick === 'axis2End')}
                >
                  {axis2Label}
                </button>
                {patternAxis2Start || patternAxis2End ? (
                  <button
                    type="button"
                    aria-label="Clear Axis 2"
                    title="Clear Axis 2 points"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      clearPatternAxis2();
                    }}
                    style={mirrorClearBtn}
                  >
                    ×
                  </button>
                ) : null}
              </AdaptivePill>
              <QuickConstructionLineButton
                toolLabel="Rectangular Pattern"
                title="Draw quick construction line for Axis 2 (returns here with it selected)"
                onLaunch={() => launchQuickPatternAxisLine(2)}
              />
              {showAxis2Qty ? (
                <QtyNumberField
                  title="Axis 2 quantity"
                  ariaLabel="Axis 2 quantity"
                  value={patternCount2}
                  onChange={setPatternCount2}
                />
              ) : null}
              <span
                style={{
                  fontSize: 11,
                  color: cssVar('text-muted'),
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  whiteSpace: 'nowrap',
                  minWidth: 72,
                }}
                title="Equal end margin and gap between copies"
              >
                {offsetsResult?.axis2Info ? `m ${formatSketchMm(offsetsResult.axis2Info.margin)}` : ''}
              </span>
            </AdaptiveRectAxisRow>
          </AdaptiveRectAxes>
        )}

        <HudActions>
          <button type="submit" disabled={!canOk} style={{ ...hudCommitBtnStyle('sketch', !canOk), padding: '4px 12px', height: 'auto' }}>
            OK
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (tool === 'patternCirc') {
    const angleNum = Number(patternCircAngle);
    const angleDeg = Number.isFinite(angleNum) ? angleNum : 180;
    const angles = computePatternCircAngles(
      patternCircCount,
      patternCircType,
      angleDeg,
      patternCircFlip,
    );
    const totalCircObjectCount = patternCircObjectIds.length + patternCircSolidEdges.length;
    const canOk =
      totalCircObjectCount > 0 &&
      patternCircCenter !== null &&
      angles.length > 0;
    const centerLabel =
      patternCircPick === 'center'
        ? 'Pick Center…'
        : patternCircCenter
          ? 'Center ✓'
          : 'Center Point';

    return (
      <ToolHudShell
        category="sketch"
        toolId="patternCirc"
        title="Circular Pattern"
        onSubmit={confirmPatternCirc}
        onClose={cancelSketch}
        closeLabel="Cancel circular pattern"
      >
        <HudSteps>
          <AdaptivePill on={patternCircPick === 'objects'}>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPatternCircPick('objects')}
              style={mirrorPillHit(patternCircPick === 'objects')}
            >
              {totalCircObjectCount > 0 ? `Objects (${totalCircObjectCount})` : 'Objects'}
            </button>
            {totalCircObjectCount > 0 ? (
              <button
                type="button"
                aria-label="Clear objects"
                title="Clear selected objects"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  clearPatternCircObjects();
                }}
                style={mirrorClearBtn}
              >
                ×
              </button>
            ) : null}
          </AdaptivePill>

          <AdaptivePill on={patternCircPick === 'center'}>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPatternCircPick('center')}
              style={mirrorPillHit(patternCircPick === 'center')}
            >
              {centerLabel}
            </button>
            {patternCircCenter ? (
              <button
                type="button"
                aria-label="Clear center point"
                title="Clear center point"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setPatternCircCenter(null);
                }}
                style={mirrorClearBtn}
              >
                ×
              </button>
            ) : null}
          </AdaptivePill>
        </HudSteps>

        <HudSegmented ariaLabel="Circular pattern type">
          {(
            [
              { id: 'full', label: 'Full' },
              { id: 'partial', label: 'Angle' },
              { id: 'symmetric', label: 'Symmetric' },
            ] as const
          ).map((item) => (
            <AdaptiveSketchBtn
              key={item.id}
              on={patternCircType === item.id}
              ariaPressed={patternCircType === item.id}
              onClick={() => setPatternCircType(item.id)}
            >
              {item.label}
            </AdaptiveSketchBtn>
          ))}
        </HudSegmented>

        <HudField label="Qty">
          <QtyNumberField
            title="Quantity"
            ariaLabel="Circular pattern quantity"
            value={patternCircCount}
            onChange={setPatternCircCount}
          />
        </HudField>

        {patternCircType !== 'full' ? (
          <HudField label="Angle" hideLabelInHorizontal>
            <HudPair>
              <SketchBoxLabel hot={patternCircAngleHot} title="Angle in degrees">
                <SketchOfferInput
                  ref={patternCircAngleRef}
                  horizontalWidth={52}
                  value={patternCircAngle.replace(/deg|°$/i, '')}
                  placeholder="180"
                  aria-label="Circular pattern angle in degrees"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setPatternCircAngleHot(true)}
                  onBlur={() => setPatternCircAngleHot(false)}
                  onChange={(event) => setPatternCircAngle(event.target.value)}
                />
                <span style={{ paddingRight: 7, color: cssVar('text-muted'), fontSize: 11 }}>°</span>
              </SketchBoxLabel>
              {patternCircType === 'partial' ? (
                <button
                  type="button"
                  aria-label="Flip circular pattern direction"
                  title={patternCircFlip ? 'Clockwise (click to flip)' : 'Counter-clockwise (click to flip)'}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => flipPatternCirc()}
                  style={{ ...hudModeBtnStyle('sketch', patternCircFlip), flexShrink: 0 }}
                >
                  {patternCircFlip ? 'CW ↻' : 'CCW ↺'}
                </button>
              ) : null}
            </HudPair>
          </HudField>
        ) : null}

        <HudActions>
          <button
            type="submit"
            disabled={!canOk}
            style={hudCommitBtnStyle('sketch', !canOk)}
          >
            OK
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (tool === 'sketchMove') {
    const hasDelta =
      Math.abs(sketchMoveTx) > 1e-6 ||
      Math.abs(sketchMoveTy) > 1e-6 ||
      Math.abs(sketchMoveAngle) > 1e-4;
    const canOk = sketchMoveIds.length > 0 && hasDelta;
    return (
      <ToolHudShell
        category="sketch"
        toolId="sketchMove"
        title="Move"
        onSubmit={confirmSketchMove}
        onClose={cancelSketch}
        closeLabel="Cancel sketch move"
      >
        <AdaptivePill on={sketchMoveIds.length > 0}>
          <span
            style={{
              ...mirrorPillHit(sketchMoveIds.length > 0),
              display: 'inline-flex',
              alignItems: 'center',
              cursor: 'default',
            }}
          >
            {sketchMoveIds.length > 0 ? `Curves (${sketchMoveIds.length})` : 'Select curves'}
          </span>
          {sketchMoveIds.length > 0 ? (
            <button
              type="button"
              aria-label="Clear selected curves"
              title="Clear selected curves"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearSketchMoveIds();
              }}
              style={mirrorClearBtn}
            >
              ×
            </button>
          ) : null}
        </AdaptivePill>

        {sketchMoveIds.length > 0 ? (
          <button
            type="button"
            onClick={() => setSketchMovePickPivot(!sketchMovePickPivot)}
            aria-pressed={sketchMovePickPivot}
            title="Click a point on the sketch plane to relocate the pivot"
            style={{ ...hudModeBtnStyle('sketch', sketchMovePickPivot), height: 26, fontWeight: 600 }}
          >
            {sketchMovePickPivot ? 'Pick Pivot…' : 'Set Pivot'}
          </button>
        ) : null}

        {sketchMoveActiveEdit ? (
          <HudField
            label={sketchMoveActiveEdit.kind === 'rotate' ? 'Angle' : 'Distance'}
            hideLabelInHorizontal
          >
            <SketchBoxLabel hot={sketchMoveHot}>
              <SketchOfferInput
                ref={sketchMoveInputRef}
                horizontalWidth={68}
                value={sketchMoveEditText}
                readOnly={sketchMoveActiveEdit.dragging}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                aria-label={
                  sketchMoveActiveEdit.kind === 'rotate'
                    ? 'Sketch move rotation degrees'
                    : 'Sketch move distance millimeters'
                }
                onFocus={() => setSketchMoveHot(true)}
                onBlur={() => setSketchMoveHot(false)}
                onChange={(event) => setSketchMoveEditText(event.target.value)}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              />
              <span style={{ paddingRight: 7, fontSize: 11, color: cssVar('text-muted'), userSelect: 'none' }}>
                {sketchMoveActiveEdit.kind === 'rotate' ? '°' : 'mm'}
              </span>
            </SketchBoxLabel>
          </HudField>
        ) : null}

        <HudCheckbox
          checked={sketchMoveCopy}
          onChange={setSketchMoveCopy}
          label="Copy"
          title="Keep original curves and create a moved/rotated copy"
        />

        <HudActions>
          <button
            type="submit"
            disabled={!canOk}
            style={{ ...hudCommitBtnStyle('sketch', !canOk), height: 26 }}
          >
            OK
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (tool === 'mirror') {
    const totalMirrorObjects = mirrorObjectIds.length + mirrorSolidEdges.length;
    const hasMirrorAxis = Boolean(mirrorAxisLineId || mirrorSolidAxis);
    const hasMirrorableObject =
      mirrorObjectIds.some((id) => id !== mirrorAxisLineId) ||
      mirrorSolidEdges.some(
        (e) =>
          !mirrorSolidAxis ||
          e.bodyId !== mirrorSolidAxis.bodyId ||
          e.edgeName !== mirrorSolidAxis.edgeName,
      );
    const canOk = hasMirrorAxis && hasMirrorableObject;
    const handleQuickMirrorLine = () => {
      const snap = useSketchStore.getState();
      const saved = {
        editingMirrorId: snap.editingMirrorId,
        mirrorObjectIds: [...snap.mirrorObjectIds],
        mirrorSolidEdges: [...snap.mirrorSolidEdges],
        mirrorAxisLineId: snap.mirrorAxisLineId,
        mirrorSolidAxis: snap.mirrorSolidAxis,
      };
      launchQuickConstructionLine('Mirror', (lineId) => {
        useSketchStore.setState({
          mode: 'draw',
          tool: 'mirror',
          editingMirrorId: saved.editingMirrorId,
          mirrorObjectIds: saved.mirrorObjectIds,
          mirrorSolidEdges: saved.mirrorSolidEdges,
          mirrorAxisLineId: lineId ?? saved.mirrorAxisLineId,
          mirrorSolidAxis: lineId ? null : saved.mirrorSolidAxis,
          mirrorPick: 'line',
        });
      });
    };
    return (
      <ToolHudShell
        category="sketch"
        toolId="mirror"
        title="Mirror"
        onSubmit={confirmMirror}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel="Cancel mirror"
      >
        <HudSteps ariaLabel="Mirror">
          <AdaptivePill on={mirrorPick === 'objects'}>
            <button
              type="button"
              onClick={() => setMirrorPick('objects')}
              style={mirrorPillHit(mirrorPick === 'objects')}
            >
              {totalMirrorObjects > 0 ? `Objects (${totalMirrorObjects})` : 'Objects'}
            </button>
            {totalMirrorObjects > 0 ? (
              <button
                type="button"
                aria-label="Clear objects"
                title="Clear selected objects"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  clearMirrorObjects();
                }}
                style={mirrorClearBtn}
              >
                ×
              </button>
            ) : null}
          </AdaptivePill>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <AdaptivePill on={mirrorPick === 'line'}>
              <button
                type="button"
                onClick={() => setMirrorPick('line')}
                style={mirrorPillHit(mirrorPick === 'line')}
              >
                {hasMirrorAxis ? 'Mirror line (1)' : 'Mirror line'}
              </button>
              {hasMirrorAxis ? (
                <button
                  type="button"
                  aria-label="Clear mirror line"
                  title="Clear mirror line"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    clearMirrorAxis();
                  }}
                  style={mirrorClearBtn}
                >
                  ×
                </button>
              ) : null}
            </AdaptivePill>
            <QuickConstructionLineButton
              toolLabel="Mirror"
              onLaunch={handleQuickMirrorLine}
            />
          </div>
        </HudSteps>
        <HudActions>
          <button
            type="submit"
            disabled={!canOk}
            style={hudCommitBtnStyle('sketch', !canOk)}
          >
            OK
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (tool === 'offset') {
    const canOk = Boolean(offsetTarget);
    const targetLabel = !offsetTarget
      ? 'Click curve, loop, or face outline'
      : offsetTarget.kind === 'outline'
        ? 'Face outline'
        : `${offsetTarget.ids.length} curve${offsetTarget.ids.length === 1 ? '' : 's'}`;
    return (
      <ToolHudShell
        category="sketch"
        toolId="offset"
        title="Offset"
        onSubmit={confirmOffset}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel="Cancel offset"
      >
        <div role="group" aria-label="Offset mode" style={{ display: 'inline-flex', gap: 4 }}>
          <OffsetModeIcon mode="oneSide" on={offsetMode === 'oneSide'} onPick={() => setOffsetMode('oneSide')} />
          <OffsetModeIcon mode="symmetric" on={offsetMode === 'symmetric'} onPick={() => setOffsetMode('symmetric')} />
          <OffsetModeIcon mode="twoSides" on={offsetMode === 'twoSides'} onPick={() => setOffsetMode('twoSides')} />
        </div>

        <HudStatusPill category="sketch" filled={Boolean(offsetTarget)}>
          <span style={{ fontSize: 12, color: offsetTarget ? cssVar('text') : cssVar('text-muted'), padding: '0 4px' }}>
            {targetLabel}
          </span>
        </HudStatusPill>

        <HudField label={offsetMode === 'twoSides' ? 'Side 1' : 'Distance'} hideLabelInHorizontal>
          <HudPair>
            <SketchBoxLabel hot={offsetHot}>
              <SketchOfferInput
                ref={offsetInputRef}
                horizontalWidth={64}
                value={offsetDistance.replace(/mm$/i, '')}
                placeholder="0"
                aria-label={offsetMode === 'twoSides' ? 'Side 1 offset distance in millimeters' : 'Offset distance in millimeters'}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setOffsetHot(true)}
                onBlur={() => setOffsetHot(false)}
                onChange={(event) => setOffsetDistance(event.target.value, 'type')}
                onKeyDown={(event) => {
                  if (event.key === 'Tab' && !event.shiftKey && offsetMode === 'twoSides') {
                    event.preventDefault();
                    offsetInput2Ref.current?.focus();
                    offsetInput2Ref.current?.select();
                    return;
                  }
                }}
              />
              <LengthUnitLabel style={{ paddingRight: 8, color: cssVar('text-muted'), fontSize: 11 }} />
            </SketchBoxLabel>
            {offsetMode === 'oneSide' ? (
              <button
                type="button"
                onClick={flipOffset}
                disabled={!offsetTarget}
                title="Flip offset direction"
                style={{
                  ...hudModeBtnStyle('sketch', false),
                  flexShrink: 0,
                  opacity: offsetTarget ? 1 : 0.45,
                  cursor: offsetTarget ? 'pointer' : 'default',
                }}
              >
                Flip
              </button>
            ) : null}
          </HudPair>
        </HudField>

        {offsetMode === 'twoSides' ? (
          <HudField label="Side 2" hideLabelInHorizontal>
            <SketchBoxLabel hot={offset2Hot}>
              <SketchOfferInput
                ref={offsetInput2Ref}
                horizontalWidth={64}
                value={offsetDistance2.replace(/mm$/i, '')}
                placeholder="0"
                aria-label="Side 2 offset distance in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setOffset2Hot(true)}
                onBlur={() => setOffset2Hot(false)}
                onChange={(event) => setOffsetDistance2(event.target.value, 'type')}
                onKeyDown={(event) => {
                  if (event.key === 'Tab' && event.shiftKey) {
                    event.preventDefault();
                    offsetInputRef.current?.focus();
                    offsetInputRef.current?.select();
                    return;
                  }
                }}
              />
              <LengthUnitLabel style={{ paddingRight: 8, color: cssVar('text-muted'), fontSize: 11 }} />
            </SketchBoxLabel>
          </HudField>
        ) : null}

        <HudActions>
          <button
            type="submit"
            disabled={!canOk}
            style={hudCommitBtnStyle('sketch', !canOk)}
          >
            OK
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (tool === 'sketchFillet') {
    const sk = sketchId ? sketchById(documentState, sketchId) : null;
    const ctx = parameterContext(documentState);
    const radiusVal = parseSketchLength(sketchFilletRadius, 0);
    const d2Val = parseSketchLength(sketchFilletDist2, 0);
    const filletOpts = {
      filletType: sketchFilletType,
      distance2: d2Val,
      continuity: sketchFilletContinuity,
      fullness: sketchFilletFullness,
      skew: sketchFilletSkew,
      printFlip: sketchFilletPrintFlip,
      printAngle: sketchFilletPrintAngle,
    };
    const preview = sk
      ? previewActiveCornerTool(sk, editingCornerId, 'sketchFillet', cornerPicks, radiusVal, 'equal', 0, 0, ctx, filletOpts)
      : null;
    const canOk = Boolean(cornerPicks.length > 0 && preview?.valid);
    const hintText =
      cornerPicks.length > 0
        ? `Corners (${cornerPicks.length})`
        : cornerActiveLineId
          ? 'Click intersecting curve'
          : 'Click or swipe corners';
    const filletError =
      cornerPicks.length > 0 && preview && !preview.valid && preview.error ? preview.error : null;
    const maxLimit =
      preview?.maxAllowed && Number.isFinite(preview.maxAllowed) && preview.maxAllowed > 0.05
        ? Math.floor(preview.maxAllowed * 100) / 100
        : null;
    const unitSuffix =
      sketchFilletType === 'chordLength' ? 'mm C' : sketchFilletType === 'twoDistances' ? 'mm D1' : 'mm R';

    return (
      <ToolHudShell
        category="sketch"
        toolId="sketchFillet"
        title="Fillet"
        onSubmit={confirmSketchFillet}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel="Cancel sketch fillet"
        error={filletError}
      >
        <HudSegmented ariaLabel="Corner type">
          <AdaptiveSketchBtn
            on={true}
            ariaPressed={true}
            onClick={() => switchCornerTool('sketchFillet')}
          >
            Fillet
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={false}
            ariaPressed={false}
            onClick={() => switchCornerTool('chamfer')}
          >
            Chamfer
          </AdaptiveSketchBtn>
        </HudSegmented>

        <AdaptivePill on={cornerPicks.length > 0}>
          <span style={{ ...mirrorPillHit(cornerPicks.length > 0), display: 'inline-flex', alignItems: 'center', cursor: 'default' }}>
            {hintText}
          </span>
          {cornerPicks.length > 0 || cornerActiveLineId ? (
            <button
              type="button"
              aria-label="Clear corners"
              title="Clear selected corners"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearCornerPicks();
              }}
              style={mirrorClearBtn}
            >
              ×
            </button>
          ) : null}
        </AdaptivePill>

        <HudSegmented ariaLabel="Fillet type">
          {(
            [
              ['constant', 'Constant', 'Constant radius arc or smooth profile'],
              ['twoDistances', '2 Distance', 'Independent setback along each leg'],
              ['chordLength', 'Chord', 'Constant chord width across the corner'],
            ] as const
          ).map(([id, label, tooltip]) => (
            <AdaptiveSketchBtn
              key={id}
              on={sketchFilletType === id}
              ariaPressed={sketchFilletType === id}
              title={tooltip}
              onClick={() => setSketchFilletType(id)}
            >
              {label}
            </AdaptiveSketchBtn>
          ))}
        </HudSegmented>

        <HudField
          label={sketchFilletType === 'twoDistances' ? 'Dist 1' : sketchFilletType === 'chordLength' ? 'Chord' : 'Radius'}
          hideLabelInHorizontal
        >
          <HudPair>
            <SketchBoxLabel hot={filletHot}>
              <SketchOfferInput
                ref={filletRadiusRef}
                horizontalWidth={52}
                value={sketchFilletRadius.replace(/mm$/i, '')}
                placeholder="2"
                aria-label={
                  sketchFilletType === 'twoDistances'
                    ? 'Fillet distance 1 in millimeters'
                    : sketchFilletType === 'chordLength'
                      ? 'Fillet chord length in millimeters'
                      : 'Fillet radius in millimeters'
                }
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setFilletHot(true)}
                onBlur={() => setFilletHot(false)}
                onChange={(event) => setSketchFilletRadius(event.target.value, 'type')}
              />
              <span style={{ paddingRight: 8, color: cssVar('text-muted'), fontSize: 11 }}>{unitSuffix}</span>
            </SketchBoxLabel>

            {maxLimit !== null ? (
              <button
                type="button"
                title={`Set to max allowed (${maxLimit} mm)`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setSketchFilletRadius(String(maxLimit), 'type')}
                style={{
                  display: 'inline-flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: 28,
                  padding: '0 6px',
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: cssVar('section-bg'),
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                  flexShrink: 0,
                  lineHeight: 1.05,
                }}
              >
                <span style={{ fontSize: 9.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                  {Number(maxLimit.toFixed(2))}
                </span>
                <span style={{ fontSize: 7.5, fontWeight: 700, letterSpacing: '0.06em' }}>MAX</span>
              </button>
            ) : null}

            {sketchFilletType === 'twoDistances' ? (
              <button
                type="button"
                aria-label="Swap fillet distances"
                title="Swap D1 and D2 distances"
                onPointerDown={(event) => event.preventDefault()}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.currentTarget.blur();
                  swapSketchFilletDistances();
                }}
                style={{
                  width: 28,
                  height: 28,
                  padding: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('section-bg'),
                  color: cssVar('text'),
                  cursor: 'pointer',
                  outline: 'none',
                }}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M2.5 5.2h10.2M10 2.5l2.8 2.7L10 7.9M13.5 10.8H3.3M6 8.1 3.2 10.8 6 13.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            ) : null}
          </HudPair>
        </HudField>

        {sketchFilletType === 'twoDistances' ? (
          <HudField label="Dist 2" hideLabelInHorizontal>
            <SketchBoxLabel hot={filletDist2Hot}>
              <SketchOfferInput
                ref={filletDist2Ref}
                horizontalWidth={52}
                value={sketchFilletDist2.replace(/mm$/i, '')}
                placeholder="4"
                aria-label="Fillet distance 2 in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setFilletDist2Hot(true)}
                onBlur={() => setFilletDist2Hot(false)}
                onChange={(event) => setSketchFilletDist2(event.target.value, 'type')}
              />
              <span style={{ paddingRight: 8, color: cssVar('text-muted'), fontSize: 11 }}>mm D2</span>
            </SketchBoxLabel>
          </HudField>
        ) : null}

        <HudSegmented ariaLabel="Fillet profile">
          {(
            [
              ['circular', 'Circ', 'Circular arc (or smooth ellipse for 2-Distance)'],
              ['G2', 'G2', 'Curvature-continuous squircle spline blend'],
              ['G3', 'G3', 'Ultra-smooth Class-A G3 spline blend'],
              ['print', 'Printable', '3D-Print hybrid: angled chamfer into tangent circular arc'],
              ['custom', 'Custom', 'Custom tangency fullness & skew spline blend'],
            ] as const
          ).map(([id, label, tooltip]) => (
            <AdaptiveSketchBtn
              key={id}
              on={sketchFilletContinuity === id}
              ariaPressed={sketchFilletContinuity === id}
              title={tooltip}
              onClick={() => setSketchFilletContinuity(id)}
            >
              {label}
            </AdaptiveSketchBtn>
          ))}
        </HudSegmented>

        {sketchFilletContinuity === 'print' ? (
          <HudPair>
            <AdaptiveSketchBtn
              on={sketchFilletPrintFlip}
              ariaPressed={sketchFilletPrintFlip}
              title="Flip which leg gets the angled chamfer"
              onClick={() => toggleSketchFilletPrintFlip()}
            >
              Flip
            </AdaptiveSketchBtn>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                height: 28,
                padding: '0 4px 0 7px',
                borderRadius: 6,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('section-bg'),
              }}
              title="Chamfer angle (15°–75°, Shift+click arrows for 5°)"
            >
              <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>Angle</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Printable chamfer angle in degrees"
                value={String(sketchFilletPrintAngle)}
                onChange={(event) => {
                  const n = Number.parseFloat(event.target.value);
                  if (Number.isFinite(n)) setSketchFilletPrintAngle(n);
                }}
                style={{
                  width: 30,
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: cssVar('text'),
                  fontSize: 12,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                }}
              />
              <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>°</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <button
                  type="button"
                  aria-label="Increase printable angle"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => setSketchFilletPrintAngle(sketchFilletPrintAngle + (event.shiftKey ? 5 : 1))}
                  style={{
                    width: 14,
                    height: 11,
                    padding: 0,
                    border: 'none',
                    borderRadius: 2,
                    background: 'transparent',
                    color: cssVar('text-muted'),
                    fontSize: 8,
                    lineHeight: 1,
                    cursor: 'pointer',
                  }}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label="Decrease printable angle"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => setSketchFilletPrintAngle(sketchFilletPrintAngle - (event.shiftKey ? 5 : 1))}
                  style={{
                    width: 14,
                    height: 11,
                    padding: 0,
                    border: 'none',
                    borderRadius: 2,
                    background: 'transparent',
                    color: cssVar('text-muted'),
                    fontSize: 8,
                    lineHeight: 1,
                    cursor: 'pointer',
                  }}
                >
                  ▼
                </button>
              </div>
            </div>
          </HudPair>
        ) : null}

        {sketchFilletContinuity === 'custom' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: cssVar('text-muted') }}>
              <span>Full</span>
              <input
                type="range"
                min={0.25}
                max={1.65}
                step={0.05}
                aria-label="Custom fillet fullness"
                value={sketchFilletFullness}
                onChange={(event) => setSketchFilletFullness(Number(event.target.value))}
                style={{ width: 68 }}
              />
              <span style={{ minWidth: 28, fontVariantNumeric: 'tabular-nums', color: cssVar('text') }}>
                {sketchFilletFullness.toFixed(2)}
              </span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: cssVar('text-muted') }}>
              <span>Skew</span>
              <input
                type="range"
                min={-0.75}
                max={0.75}
                step={0.05}
                aria-label="Custom fillet skew"
                value={sketchFilletSkew}
                onChange={(event) => setSketchFilletSkew(Number(event.target.value))}
                style={{ width: 60 }}
              />
              <span style={{ minWidth: 32, fontVariantNumeric: 'tabular-nums', color: cssVar('text') }}>
                {sketchFilletSkew.toFixed(2)}
              </span>
            </label>
          </div>
        ) : null}

        <HudActions>
          <button
            type="submit"
            disabled={!canOk}
            style={hudCommitBtnStyle('sketch', !canOk)}
          >
            OK
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (tool === 'chamfer') {
    const sk = sketchId ? sketchById(documentState, sketchId) : null;
    const ctx = parameterContext(documentState);
    const d1Val = parseSketchLength(chamferDist1, 0);
    const d2Val = parseSketchLength(chamferDist2, 0);
    const preview = sk
      ? previewActiveCornerTool(sk, editingCornerId, 'chamfer', cornerPicks, 0, chamferMode, d1Val, d2Val, ctx)
      : null;
    const canOk = Boolean(cornerPicks.length > 0 && preview?.valid);
    const hintText =
      cornerPicks.length > 0
        ? `Corners (${cornerPicks.length})`
        : cornerActiveLineId
          ? 'Click intersecting curve'
          : 'Click or swipe corners';
    const chamferError =
      cornerPicks.length > 0 && preview && !preview.valid && preview.error ? preview.error : null;

    return (
      <ToolHudShell
        category="sketch"
        toolId="chamfer"
        title="Chamfer"
        onSubmit={confirmChamfer}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel="Cancel sketch chamfer"
        error={chamferError}
      >
        <HudSegmented ariaLabel="Corner type">
          <AdaptiveSketchBtn
            on={false}
            ariaPressed={false}
            onClick={() => switchCornerTool('sketchFillet')}
          >
            Fillet
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={true}
            ariaPressed={true}
            onClick={() => switchCornerTool('chamfer')}
          >
            Chamfer
          </AdaptiveSketchBtn>
        </HudSegmented>

        <AdaptivePill on={cornerPicks.length > 0}>
          <span style={{ ...mirrorPillHit(cornerPicks.length > 0), display: 'inline-flex', alignItems: 'center', cursor: 'default' }}>
            {hintText}
          </span>
          {cornerPicks.length > 0 || cornerActiveLineId ? (
            <button
              type="button"
              aria-label="Clear corners"
              title="Clear selected corners"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearCornerPicks();
              }}
              style={mirrorClearBtn}
            >
              ×
            </button>
          ) : null}
        </AdaptivePill>

        <HudSegmented ariaLabel="Chamfer mode">
          <AdaptiveSketchBtn
            on={chamferMode === 'equal'}
            ariaPressed={chamferMode === 'equal'}
            onClick={() => setChamferMode('equal')}
          >
            Equal
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={chamferMode === 'twoDistance'}
            ariaPressed={chamferMode === 'twoDistance'}
            onClick={() => setChamferMode('twoDistance')}
          >
            Two Distances
          </AdaptiveSketchBtn>
        </HudSegmented>

        <HudField label={chamferMode === 'equal' ? 'Distance' : 'Dist 1'} hideLabelInHorizontal>
          <HudPair>
            <SketchBoxLabel hot={chamferHot === 'd1'}>
              <SketchOfferInput
                ref={chamferD1Ref}
                horizontalWidth={52}
                value={chamferDist1.replace(/mm$/i, '')}
                placeholder="2"
                aria-label={chamferMode === 'equal' ? 'Chamfer distance in millimeters' : 'Chamfer distance 1 in millimeters'}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setChamferHot('d1')}
                onBlur={() => setChamferHot(null)}
                onChange={(event) => setChamferDist1(event.target.value, 'type')}
              />
              <LengthUnitLabel style={{ paddingRight: 8, color: cssVar('text-muted'), fontSize: 11 }} />
            </SketchBoxLabel>

            {chamferMode === 'twoDistance' ? (
              <button
                type="button"
                aria-label="Swap distances"
                title="Swap all D1 and D2 distances"
                onPointerDown={(event) => event.preventDefault()}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.currentTarget.blur();
                  swapChamferDistances();
                }}
                style={{
                  width: 28,
                  height: 28,
                  padding: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('section-bg'),
                  color: cssVar('text'),
                  cursor: 'pointer',
                  outline: 'none',
                }}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M2.5 5.2h10.2M10 2.5l2.8 2.7L10 7.9M13.5 10.8H3.3M6 8.1 3.2 10.8 6 13.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            ) : null}
          </HudPair>
        </HudField>

        {chamferMode === 'twoDistance' ? (
          <HudField label="Distance 2" hideLabelInHorizontal>
            <SketchBoxLabel hot={chamferHot === 'd2'}>
              <SketchOfferInput
                ref={chamferD2Ref}
                horizontalWidth={52}
                value={chamferDist2.replace(/mm$/i, '')}
                placeholder="4"
                aria-label="Chamfer distance 2 in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setChamferHot('d2')}
                onBlur={() => setChamferHot(null)}
                onChange={(event) => setChamferDist2(event.target.value, 'type')}
              />
              <LengthUnitLabel style={{ paddingRight: 8, color: cssVar('text-muted'), fontSize: 11 }} />
            </SketchBoxLabel>
          </HudField>
        ) : null}

        <HudActions>
          <button
            type="submit"
            disabled={!canOk}
            style={hudCommitBtnStyle('sketch', !canOk)}
          >
            OK
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (tool === 'point') {
    return (
      <ToolHudShell
        as="div"
        category="sketch"
        toolId="point"
        title="Point"
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel="Cancel point tool"
        closeTitle="Done / Close (Esc)"
      >
        <LineTypeToggle construction={drawConstruction} onChange={setDrawConstruction} />
        <HudStatusPill category="sketch" active>
          <span style={{ fontSize: 12, color: cssVar('text-faint') }}>
            Click on sketch plane to place point
          </span>
        </HudStatusPill>
      </ToolHudShell>
    );
  }

  if (tool === 'spline') {
    const canFinish = draft.length >= 2;
    const hint =
      draft.length === 0
        ? 'Click first point'
        : draft.length < 3
          ? 'Click next point'
          : 'Click next, start to close, or OK';
    return (
      <ToolHudShell
        as="div"
        category="sketch"
        toolId="spline"
        title="Spline"
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel="Cancel spline"
      >
        <LineTypeToggle construction={drawConstruction} onChange={setDrawConstruction} />
        <AdaptivePill on={draft.length > 0}>
          <span
            style={{
              ...mirrorPillHit(draft.length > 0),
              display: 'inline-flex',
              alignItems: 'center',
              cursor: 'default',
            }}
          >
            {draft.length} pt{draft.length === 1 ? '' : 's'}
          </span>
        </AdaptivePill>
        <HudStatusPill category="sketch">
          <span style={{ fontSize: 12, color: cssVar('text-faint') }}>{hint}</span>
        </HudStatusPill>
        <HudActions>
          <button
            type="button"
            disabled={!canFinish}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => useSketchStore.getState().finishSpline()}
            style={hudCommitBtnStyle('sketch', !canFinish)}
          >
            OK
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (trimOrExtend) {
    return (
      <ToolHudShell
        as="div"
        category="sketch"
        toolId={tool}
        title={tool === 'trim' ? 'Trim' : 'Extend'}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel={`Close ${tool}`}
        closeTitle="Done / Close (Esc)"
      >
        <HudStatusPill category="sketch" active>
          <span style={{ fontSize: 12, color: cssVar('text-faint') }}>
            {tool === 'trim' ? 'Click a curve segment to trim' : 'Click near a curve end to extend'}
          </span>
        </HudStatusPill>
      </ToolHudShell>
    );
  }

  const commit = () => {
    editingLength.current = false;
    editingAngle.current = false;
    if (polygon) {
      setAngle(String(useSketchStore.getState().polygonSides));
    }
    commitLockedPoint();
  };

  const primaryFieldLabel =
    (arc || ellipse) && draft.length >= 2
      ? arc
        ? 'Height'
        : 'Minor'
      : rectangle && rectMode === 'threePoint' && draft.length >= 2
        ? 'Height'
        : circle || polygon
          ? 'Diameter'
          : rectangle
            ? 'Width'
            : 'Distance';

  const secondaryFieldLabel = polygon
    ? 'Sides'
    : rectangle && rectMode !== 'threePoint'
      ? 'Height'
      : 'Angle';

  const firstPointPrompt = circle
    ? circleMode === 'twoTangent'
      ? circleTangentPicks.length === 0
        ? 'Click 1st tangent curve'
        : 'Click 2nd tangent curve'
      : circleMode === 'threeTangent'
        ? circleTangentPicks.length === 0
          ? 'Click 1st tangent curve'
          : circleTangentPicks.length === 1
            ? 'Click 2nd tangent curve'
            : 'Click 3rd tangent curve'
        : circleMode === 'center'
          ? 'Click center'
          : 'Click first point'
    : polygon
      ? 'Click center'
      : rectangle
        ? rectMode === 'center'
          ? 'Click center'
          : rectMode === 'threePoint'
            ? 'Click first corner'
            : 'Click first corner'
        : 'Click start point';

  const effectiveHasFirstPoint =
    circle && (circleMode === 'twoTangent' || circleMode === 'threeTangent')
      ? circleMode === 'twoTangent' && circleTangentPicks.length >= 2
      : hasFirstPoint;

  const isQuickLine = tool === 'line' && Boolean(quickLineReturn);
  const showQuickDrawSwitcher = !isQuickLine && (tool === 'line' || rectangle || circle || arc);

  return (
    <ToolHudShell
      category="sketch"
      toolId={tool}
      title={
        isQuickLine
          ? 'Quick Construction Line'
          : arc
            ? 'Arc'
            : ellipse
              ? 'Ellipse'
              : circle
                ? 'Circle'
                : polygon
                  ? 'Polygon'
                  : rectangle
                    ? 'Rectangle'
                    : 'Line'
      }
      onSubmit={commit}
      onClose={() => useSketchStore.getState().cancel()}
      closeLabel={isQuickLine ? `Cancel quick construction line and return to ${quickLineReturn!.label}` : 'Cancel sketch drawing tool'}
      phoneHeaderSlot={showQuickDrawSwitcher ? <DrawToolSwitcher activeTool={tool} compactHeader /> : undefined}
    >
      {isQuickLine && quickLineReturn ? (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => useSketchStore.getState().cancel()}
          title={`Cancel quick construction line and return to ${quickLineReturn.label} (Esc)`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 24,
            padding: '0 8px',
            borderRadius: 6,
            border: `1px solid color-mix(in srgb, ${hudAccent('sketch')} 45%, transparent)`,
            background: `color-mix(in srgb, ${hudAccent('sketch')} 14%, transparent)`,
            color: hudAccent('sketch'),
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          <span aria-hidden="true">←</span>
          <span>Back to {quickLineReturn.label}</span>
        </button>
      ) : null}
      {showQuickDrawSwitcher ? <DrawToolSwitcher activeTool={tool} /> : null}
      {tool === 'line' ? (
        <LabeledGroup label="Mode">
          <div role="group" aria-label="Line mode" style={{ display: 'inline-flex', gap: 4 }}>
            <LineModeIcon mode="normal" on={lineMode === 'normal'} onPick={() => setLineMode('normal')} />
            <LineModeIcon mode="symmetric" on={lineMode === 'symmetric'} onPick={() => setLineMode('symmetric')} />
          </div>
        </LabeledGroup>
      ) : circle ? (
        <LabeledGroup label="Mode">
          <div role="group" aria-label="Circle mode" style={{ display: 'inline-flex', gap: 4 }}>
            <CircleModeIcon mode="center" on={circleMode === 'center'} onPick={() => setCircleMode('center')} />
            <CircleModeIcon mode="twoPoint" on={circleMode === 'twoPoint'} onPick={() => setCircleMode('twoPoint')} />
            <CircleModeIcon mode="threePoint" on={circleMode === 'threePoint'} onPick={() => setCircleMode('threePoint')} />
            <CircleModeIcon mode="twoTangent" on={circleMode === 'twoTangent'} onPick={() => setCircleMode('twoTangent')} />
            <CircleModeIcon mode="threeTangent" on={circleMode === 'threeTangent'} onPick={() => setCircleMode('threeTangent')} />
          </div>
        </LabeledGroup>
      ) : polygon ? (
        <LabeledGroup label="Mode">
          <div role="group" aria-label="Polygon mode" style={{ display: 'inline-flex', gap: 4 }}>
            <PolygonModeIcon mode="inscribed" on={polygonMode === 'inscribed'} onPick={() => setPolygonMode('inscribed')} />
            <PolygonModeIcon mode="circumscribed" on={polygonMode === 'circumscribed'} onPick={() => setPolygonMode('circumscribed')} />
          </div>
        </LabeledGroup>
      ) : rectangle ? (
        <LabeledGroup label="Mode">
          <div role="group" aria-label="Rectangle mode" style={{ display: 'inline-flex', gap: 4 }}>
            <ModeIcon mode="corner" on={rectMode === 'corner'} onPick={() => setRectMode('corner')} />
            <ModeIcon mode="center" on={rectMode === 'center'} onPick={() => setRectMode('center')} />
            <ModeIcon mode="threePoint" on={rectMode === 'threePoint'} onPick={() => setRectMode('threePoint')} />
          </div>
        </LabeledGroup>
      ) : null}

      <LineTypeToggle construction={drawConstruction} onChange={setDrawConstruction} />

      {circle && (circleMode === 'twoTangent' || circleMode === 'threeTangent') ? (
        <AdaptivePill on={circleTangentPicks.length > 0}>
          <span
            style={{
              ...mirrorPillHit(circleTangentPicks.length > 0),
              display: 'inline-flex',
              alignItems: 'center',
              cursor: 'default',
            }}
          >
            {circleTangentPicks.length} / {circleMode === 'twoTangent' ? 2 : 3} selected
          </span>
          {circleTangentPicks.length > 0 ? (
            <button
              type="button"
              aria-label="Clear selected tangent curves"
              title="Clear selected curves"
              onMouseDown={(event) => event.preventDefault()}
              onClick={clearCircleTangentPicks}
              style={mirrorClearBtn}
            >
              ×
            </button>
          ) : null}
        </AdaptivePill>
      ) : null}

      {!effectiveHasFirstPoint ? (
        <span style={{ fontSize: 12, color: cssVar('text-muted'), padding: '0 4px', whiteSpace: 'nowrap' }}>
          {firstPointPrompt}
        </span>
      ) : (
        <HudField label={primaryFieldLabel} hideLabelInHorizontal>
          <div style={lockFieldRowStyle}>
            <SketchBoxLabel hot={focused === 'length'}>
              <SketchOfferInput
                ref={lengthRef}
                horizontalWidth={66}
                value={length}
                aria-label={primaryFieldLabel}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setFocused('length')}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value.trim() === '') {
                    editingLength.current = false;
                    setLength('');
                    setTypedLengthExpr(null);
                    setLockLength(null);
                    return;
                  }
                  editingLength.current = true;
                  setLength(value);
                  setTypedLengthExpr(isParametricExpr(value) ? value.trim() : null);
                  setLockLength(heldLength(value));
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commit();
                    return;
                  }
                  if (event.key === 'Tab' && !event.shiftKey && !circle && !((arc || ellipse) && draft.length >= 2)) {
                    event.preventDefault();
                    angleRef.current?.focus();
                    angleRef.current?.select();
                    return;
                  }
                }}
              />
              <span style={unitStyle}>{circle || polygon ? 'mm Ø' : 'mm'}</span>
            </SketchBoxLabel>
            <button
              type="button"
              aria-label={`Reset ${primaryFieldLabel.toLowerCase()}`}
              title={`Reset ${primaryFieldLabel.toLowerCase()} (follow mouse)`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                editingLength.current = false;
                setTypedLengthExpr(null);
                setLockLength(null);
                setLength(liveLength);
              }}
              style={lockClearBtnStyle(lockLength != null)}
            >
              ×
            </button>
          </div>
        </HudField>
      )}

      {(hasFirstPoint || polygon) && !circle && !((arc || ellipse || (rectangle && rectMode === 'threePoint')) && draft.length >= 2) ? (
        <HudField label={secondaryFieldLabel} hideLabelInHorizontal>
          <div style={lockFieldRowStyle}>
            <SketchBoxLabel hot={focused === 'angle'}>
              <SketchOfferInput
                ref={angleRef}
                horizontalWidth={66}
                value={angle}
                aria-label={secondaryFieldLabel}
                inputMode={polygon ? 'numeric' : 'decimal'}
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setFocused('angle')}
                onBlur={() => {
                  if (polygon) {
                    editingAngle.current = false;
                    setAngle(String(useSketchStore.getState().polygonSides));
                  }
                }}
                onChange={(event) => {
                  const value = event.target.value;
                  if (polygon) {
                    editingAngle.current = true;
                    setAngle(value);
                    setTypedAngleExpr(null);
                    const sides = heldCount(value);
                    if (sides != null) setPolygonSides(clampPolygonSides(sides));
                    return;
                  }
                  if (value.trim() === '') {
                    editingAngle.current = false;
                    setAngle('');
                    setTypedAngleExpr(null);
                    setLockAngle(null);
                    return;
                  }
                  editingAngle.current = true;
                  setAngle(value);
                  setTypedAngleExpr(isParametricExpr(value) ? value.trim() : null);
                  setLockAngle(rectangle && rectMode !== 'threePoint' ? heldLength(value) : heldAngle(value));
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commit();
                    return;
                  }
                  if (event.key === 'Tab' && hasFirstPoint) {
                    event.preventDefault();
                    lengthRef.current?.focus();
                    lengthRef.current?.select();
                    return;
                  }
                }}
              />
              <span style={unitStyle}>{polygon ? 'sides' : rectangle && rectMode !== 'threePoint' ? 'mm' : '°'}</span>
            </SketchBoxLabel>
            {!polygon ? (
              <button
                type="button"
                aria-label={`Reset ${secondaryFieldLabel.toLowerCase()}`}
                title={`Reset ${secondaryFieldLabel.toLowerCase()} (follow mouse)`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  editingAngle.current = false;
                  setTypedAngleExpr(null);
                  setLockAngle(null);
                  setAngle(liveAngle);
                }}
                style={lockClearBtnStyle(lockAngle != null)}
              >
                ×
              </button>
            ) : null}
          </div>
        </HudField>
      ) : null}

      {effectiveHasFirstPoint ? (
        <HudActions>
          <button
            type="button"
            aria-label={tool === 'line' && draft.length >= 2 ? 'End line chain' : 'Restart stroke'}
            title={
              tool === 'line' && draft.length >= 2
                ? 'End current line chain and stay in Line tool (Right-Click)'
                : 'Cancel current stroke and stay in tool'
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              editingLength.current = false;
              editingAngle.current = false;
              setTypedLengthExpr(null);
              setTypedAngleExpr(null);
              setLockLength(null);
              setLockAngle(null);
              useSketchStore.getState().finishStroke();
            }}
            style={{
              height: 28,
              padding: '0 8px',
              borderRadius: 6,
              border: `1px solid ${
                tool === 'line' && draft.length >= 2
                  ? 'rgba(34, 197, 94, 0.55)'
                  : cssVar('border')
              }`,
              background:
                tool === 'line' && draft.length >= 2
                  ? 'rgba(34, 197, 94, 0.16)'
                  : cssVar('section-bg'),
              color:
                tool === 'line' && draft.length >= 2
                  ? '#22c55e'
                  : cssVar('text-muted'),
              fontSize: 11.5,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {tool === 'line' && draft.length >= 2 ? '✓ End' : '↺'}
          </button>
          <button
            type="submit"
            disabled={!cursor && lockLength == null && lockAngle == null}
            onMouseDown={(event) => event.preventDefault()}
            title="Confirm (Enter)"
            style={hudCommitBtnStyle('sketch', Boolean(cursor || lockLength != null || lockAngle != null))}
          >
            OK
          </button>
        </HudActions>
      ) : null}
    </ToolHudShell>
  );
}

const unitStyle: React.CSSProperties = hudUnitStyle;

const lockFieldRowStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  minWidth: 0,
};

function lockClearBtnStyle(locked: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 18,
    height: 18,
    padding: 0,
    border: 'none',
    borderRadius: 4,
    background: 'transparent',
    color: locked ? cssVar('text') : cssVar('text-muted'),
    opacity: locked ? 1 : 0.45,
    font: 'inherit',
    fontSize: 14,
    lineHeight: 1,
    cursor: 'pointer',
    flexShrink: 0,
  };
}

function PolygonModeIcon({ mode, on, onPick }: { mode: PolygonMode; on: boolean; onPick: () => void }) {
  const label =
    mode === 'inscribed'
      ? 'Inscribed polygon (across corners)'
      : 'Circumscribed polygon (across flats)';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        onPick();
      }}
      style={{
        ...hudModeBtnStyle('sketch', on),
        width: 28,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {mode === 'inscribed' ? <InscribedPolygonGlyph /> : <CircumscribedPolygonGlyph />}
    </button>
  );
}

function InscribedPolygonGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1" strokeDasharray="1.8 1.4" />
      <polygon
        points="13.6,8 10.8,12.85 5.2,12.85 2.4,8 5.2,3.15 10.8,3.15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" />
    </svg>
  );
}

function CircumscribedPolygonGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1" strokeDasharray="1.8 1.4" />
      <polygon
        points="12.6,10.66 8,13.31 3.4,10.66 3.4,5.34 8,2.69 12.6,5.34"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" />
    </svg>
  );
}

function CircleModeIcon({ mode, on, onPick }: { mode: CircleMode; on: boolean; onPick: () => void }) {
  const label =
    mode === 'center'
      ? 'Center (default)'
      : mode === 'twoPoint'
        ? '2-point circle'
        : mode === 'threePoint'
          ? '3-point circle'
          : mode === 'twoTangent'
            ? '2-tangent circle'
            : '3-tangent circle';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        onPick();
      }}
      style={{
        ...hudModeBtnStyle('sketch', on),
        width: 28,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {mode === 'center' ? (
        <CenterCircleGlyph />
      ) : mode === 'twoPoint' ? (
        <TwoPointCircleGlyph />
      ) : mode === 'threePoint' ? (
        <ThreePointCircleGlyph />
      ) : mode === 'twoTangent' ? (
        <TwoTangentCircleGlyph />
      ) : (
        <ThreeTangentCircleGlyph />
      )}
    </button>
  );
}

function TwoTangentCircleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 13.5 L14 13.5 M2.5 2 L2.5 14" fill="none" stroke="currentColor" strokeOpacity="0.65" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="8.2" cy="7.8" r="5" fill="none" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="3.2" cy="7.8" r="1.2" fill="currentColor" />
      <circle cx="8.2" cy="12.8" r="1.2" fill="currentColor" />
    </svg>
  );
}

function ThreeTangentCircleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <polygon points="8,1.8 14.2,13.5 1.8,13.5" fill="none" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.15" strokeLinejoin="round" />
      <circle cx="8" cy="9.8" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

function CenterCircleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
      <circle cx="13.5" cy="8" r="1.2" fill="currentColor" />
    </svg>
  );
}

function TwoPointCircleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="2.5" cy="8" r="1.35" fill="currentColor" />
      <circle cx="13.5" cy="8" r="1.35" fill="currentColor" />
    </svg>
  );
}

function ThreePointCircleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="2.5" r="1.3" fill="currentColor" />
      <circle cx="3.2" cy="11.5" r="1.3" fill="currentColor" />
      <circle cx="12.8" cy="11.5" r="1.3" fill="currentColor" />
    </svg>
  );
}

function ModeIcon({ mode, on, onPick }: { mode: RectMode; on: boolean; onPick: () => void }) {
  const label = mode === 'corner' ? '2-Point Corner' : mode === 'center' ? 'Center' : '3-Point Rectangle';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        onPick();
      }}
      style={{
        ...hudModeBtnStyle('sketch', on),
        width: 28,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {mode === 'corner' ? <CornerGlyph /> : mode === 'center' ? <CenterGlyph /> : <ThreePointRectGlyph />}
    </button>
  );
}

function ThreePointRectGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <polygon
        points="2.5,10.5 9.8,13.5 13.5,5.5 6.2,2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <circle cx="2.5" cy="10.5" r="1.3" fill="currentColor" />
      <circle cx="9.8" cy="13.5" r="1.3" fill="currentColor" />
      <circle cx="13.5" cy="5.5" r="1.3" fill="currentColor" />
    </svg>
  );
}

function CornerGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.4" y="2.4" width="11.2" height="11.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1.8" y="10.2" width="3.6" height="3.6" fill="currentColor" />
      <circle cx="13.4" cy="2.6" r="1.35" fill="currentColor" />
    </svg>
  );
}

function CenterGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.4" y="2.4" width="11.2" height="11.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="1.45" fill="currentColor" />
      <circle cx="13.4" cy="2.6" r="1.2" fill="currentColor" />
    </svg>
  );
}

const QUICK_DRAW_TOOLS = [
  { id: 'line', label: 'Line (L)' },
  { id: 'rectangle', label: 'Rectangle (R)' },
  { id: 'circle', label: 'Circle (C)' },
  { id: 'arc', label: 'Arc (A)' },
] as const;

export function DrawToolSwitcher({
  activeTool,
  compactHeader = false,
}: {
  activeTool: string;
  compactHeader?: boolean;
}) {
  const isVertical = useHudLayout() === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  if (!compactHeader && isPhoneHorizontal) return null;

  const byId = new Map(sketchTools().map((t) => [t.id, t]));
  const accent = hudAccent('sketch');

  const switchTo = (id: (typeof QUICK_DRAW_TOOLS)[number]['id']) => {
    if (id === activeTool) return;
    const st = useSketchStore.getState();
    if (id === 'line') st.startLine();
    else if (id === 'rectangle') st.startRectangle();
    else if (id === 'circle') st.startCircle();
    else st.startArc();
  };

  return (
    <div
      role="group"
      aria-label="Sketch draw tools"
      data-testid={compactHeader ? 'draw-tool-switcher-header' : 'draw-tool-switcher'}
      style={
        compactHeader
          ? {
              display: 'inline-grid',
              gridTemplateColumns: 'repeat(4, 26px)',
              gap: 3,
              alignItems: 'center',
              flexShrink: 0,
            }
          : isVertical
            ? {
                width: '100%',
                display: 'grid',
                gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                gap: 4,
                paddingBottom: 8,
                marginBottom: 2,
                borderBottom: `1px solid ${cssVar('border')}`,
              }
            : {
                display: 'inline-grid',
                gridTemplateColumns: 'repeat(4, 30px)',
                gap: 3,
                paddingRight: 8,
                marginRight: 2,
                borderRight: `1px solid ${cssVar('border')}`,
                alignItems: 'center',
                flexShrink: 0,
              }
      }
    >
      {QUICK_DRAW_TOOLS.map((entry) => {
        const def = byId.get(entry.id);
        const on = activeTool === entry.id;
        return (
          <button
            key={entry.id}
            type="button"
            aria-label={entry.label}
            aria-pressed={on}
            title={entry.label}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.preventDefault();
              switchTo(entry.id);
            }}
            style={{
              height: compactHeader ? 24 : isVertical ? 32 : 28,
              padding: 0,
              borderRadius: 6,
              border: `1px solid ${on ? accent : cssVar('border')}`,
              background: on
                ? `color-mix(in srgb, ${accent} 24%, transparent)`
                : cssVar('section-bg'),
              color: on ? accent : cssVar('text-muted'),
              boxShadow: on ? `inset 0 0 0 1px color-mix(in srgb, ${accent} 40%, transparent)` : 'none',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              transition: 'background 120ms ease, border-color 120ms ease, color 120ms ease',
            }}
          >
            {def?.icon ?? entry.label[0]}
          </button>
        );
      })}
    </div>
  );
}

function LabeledGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 2, alignItems: 'flex-start' }}>
      <span
        style={{
          fontSize: 9.5,
          fontWeight: 600,
          letterSpacing: '0.04em',
          textTransform: 'uppercase',
          color: cssVar('text-muted'),
          lineHeight: 1,
          paddingLeft: 1,
          userSelect: 'none',
        }}
      >
        {label}
      </span>
      {children}
    </div>
  );
}

function LineTypeToggle({
  construction,
  onChange,
}: {
  construction: boolean;
  onChange: (construction: boolean) => void;
}) {
  return (
    <LabeledGroup label="Line Type">
      <div role="group" aria-label="Line type" style={{ display: 'inline-flex', gap: 4 }}>
        <button
          type="button"
          aria-label="Normal line (X)"
          aria-pressed={!construction}
          title="Normal geometry (X)"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault();
            onChange(false);
          }}
          style={{
            ...hudModeBtnStyle('sketch', !construction),
            width: 28,
            padding: 0,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 13.5 L13.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <button
          type="button"
          aria-label="Construction line (X)"
          aria-pressed={construction}
          title="Construction geometry (X)"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault();
            onChange(true);
          }}
          style={{
            ...hudModeBtnStyle('sketch', construction),
            width: 28,
            padding: 0,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M2.5 13.5 L13.5 2.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeDasharray="2.8 2.4"
            />
          </svg>
        </button>
      </div>
    </LabeledGroup>
  );
}

function LineModeIcon({ mode, on, onPick }: { mode: 'normal' | 'symmetric'; on: boolean; onPick: () => void }) {
  const label = mode === 'normal' ? 'Normal line' : 'Symmetric line';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        onPick();
      }}
      style={{
        ...hudModeBtnStyle('sketch', on),
        width: 28,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {mode === 'normal' ? (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.2 12.8 L12.8 3.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="3.2" cy="12.8" r="1.45" fill="currentColor" />
          <circle cx="12.8" cy="3.2" r="1.45" fill="currentColor" />
        </svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.6 13.4 L13.4 2.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="8" cy="8" r="1.65" fill="currentColor" />
          <circle cx="2.6" cy="13.4" r="1.15" fill="currentColor" />
          <circle cx="13.4" cy="2.6" r="1.15" fill="currentColor" />
        </svg>
      )}
    </button>
  );
}

function OffsetModeIcon({ mode, on, onPick }: { mode: 'oneSide' | 'symmetric' | 'twoSides'; on: boolean; onPick: () => void }) {
  const label = mode === 'oneSide' ? 'One side' : mode === 'symmetric' ? 'Symmetric' : 'Two sides';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        onPick();
      }}
      style={{
        ...hudModeBtnStyle('sketch', on),
        width: 28,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {mode === 'oneSide' ? (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5 2.8 V13.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.55" />
          <path d="M11 2.8 V13.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M6.5 8 H9.8" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      ) : mode === 'symmetric' ? (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 2.8 V13.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.5" />
          <path d="M3.2 2.8 V13.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M12.8 2.8 V13.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M6.5 2.8 V13.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.5" />
          <path d="M2.5 2.8 V13.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M13 2.8 V13.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )}
    </button>
  );
}

/** Pattern quantity: wide enough for 1–100, with dark toolbox steppers instead of native spinners. */
function QtyNumberField({
  value,
  onChange,
  ariaLabel,
  title,
}: {
  value: number;
  onChange: (next: number) => void;
  ariaLabel: string;
  title?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const bump = (delta: number) => {
    onChange(value + delta);
    autoFocusSelect(inputRef.current);
  };
  return (
    <SketchBoxLabel hot={false} title={title}>
      <style>{`
        .gcad-qty-input::-webkit-outer-spin-button,
        .gcad-qty-input::-webkit-inner-spin-button {
          -webkit-appearance: none;
          margin: 0;
        }
        .gcad-qty-input {
          -moz-appearance: textfield;
          appearance: textfield;
        }
        .gcad-qty-step {
          flex: 1;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 0;
          margin: 0;
          border: none;
          background: var(--gcad-section-bg);
          color: var(--gcad-text-faint);
          cursor: pointer;
        }
        .gcad-qty-step + .gcad-qty-step {
          border-top: 1px solid var(--gcad-border);
        }
        .gcad-qty-step:hover {
          background: color-mix(in srgb, var(--gcad-palette-sketch) 16%, transparent);
          color: var(--gcad-palette-sketch);
        }
      `}</style>
      <input
        ref={inputRef}
        className="gcad-qty-input"
        type="number"
        min={1}
        max={100}
        value={value}
        aria-label={ariaLabel}
        onMouseDown={(event) => handleSelectAllMouseDown(event.currentTarget)}
        onFocus={(event) => handleSelectAllFocus(event.currentTarget)}
        onMouseUp={(event) => handleSelectAllMouseUp(event.currentTarget, () => event.preventDefault())}
        onChange={(event) => onChange(Number(event.target.value))}
        style={qtyNumberInputStyle}
      />
      <span
        role="group"
        aria-label={`${ariaLabel} steppers`}
        style={qtyStepperCol}
      >
        <button
          type="button"
          className="gcad-qty-step"
          tabIndex={-1}
          aria-label={`Increase ${ariaLabel}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => bump(1)}
        >
          <QtyChevron up />
        </button>
        <button
          type="button"
          className="gcad-qty-step"
          tabIndex={-1}
          aria-label={`Decrease ${ariaLabel}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => bump(-1)}
        >
          <QtyChevron up={false} />
        </button>
      </span>
    </SketchBoxLabel>
  );
}

function QtyChevron({ up }: { up: boolean }) {
  return (
    <svg width="8" height="5" viewBox="0 0 8 5" aria-hidden="true" style={{ display: 'block' }}>
      <path
        d={up ? 'M1 4 L4 1 L7 4' : 'M1 1 L4 4 L7 1'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const qtyNumberInputStyle: React.CSSProperties = {
  ...hudInputStyle,
  width: 48,
  padding: '0 6px 0 8px',
  fontSize: 12,
};

const qtyStepperCol: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  alignSelf: 'stretch',
  width: 18,
  borderLeft: `1px solid ${cssVar('border')}`,
  flexShrink: 0,
};

function mirrorPill(on: boolean): React.CSSProperties {
  return hudStatusPillStyle('sketch', on, on);
}

function mirrorPillHit(on: boolean): React.CSSProperties {
  return {
    height: '100%',
    padding: '0 8px',
    border: 'none',
    background: 'transparent',
    color: on ? hudAccent('sketch') : cssVar('text'),
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

const mirrorClearBtn: React.CSSProperties = {
  height: '100%',
  padding: '0 6px 0 4px',
  border: 'none',
  borderLeft: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 14,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};

function SketchBoxLabel({
  hot,
  title,
  children,
}: {
  hot: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  return (
    <label style={adaptiveFieldBoxStyle('sketch', hot, layout)} title={title}>
      {children}
    </label>
  );
}

type OfferInputProps = React.ComponentProps<typeof VariableOfferInput> & {
  horizontalWidth?: number;
};

const SketchOfferInput = forwardRef<HTMLInputElement, OfferInputProps>(function SketchOfferInput(
  { horizontalWidth = 56, style, ...rest },
  ref,
) {
  const layout = useHudLayout();
  const valStr = typeof rest.value === 'string' ? rest.value : rest.value != null ? String(rest.value) : undefined;
  return (
    <VariableOfferInput
      ref={ref}
      {...rest}
      style={{ ...adaptiveInputStyle(layout, horizontalWidth, valStr), ...style }}
    />
  );
});

function AdaptivePill({
  on,
  stretch = true,
  children,
}: {
  on: boolean;
  stretch?: boolean;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  const base = mirrorPill(on);
  return (
    <span
      style={
        layout === 'vertical' && stretch
          ? { ...base, flex: '1 0 auto', justifyContent: 'space-between' }
          : base
      }
    >
      {children}
    </span>
  );
}

function AdaptiveSketchBtn({
  on,
  disabled,
  title,
  ariaLabel,
  ariaPressed,
  onClick,
  children,
}: {
  on: boolean;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  ariaPressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={ariaPressed}
      title={title}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      style={{
        ...adaptiveModeBtnStyle('sketch', on, layout),
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      {children}
    </button>
  );
}

function AdaptiveRectAxes({
  gridStyle,
  children,
}: {
  gridStyle: React.CSSProperties;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  if (layout === 'vertical') {
    return (
      <div
        role="group"
        aria-label="Pattern axes"
        style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}
      >
        {children}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Pattern axes" style={gridStyle}>
      {children}
    </div>
  );
}

function AdaptiveRectAxisRow({
  title,
  children,
}: {
  title?: string;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  if (layout === 'vertical') {
    return (
      <HudSection title={title} divided={false}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', width: '100%' }}>
          {children}
        </div>
      </HudSection>
    );
  }
  return <div style={{ display: 'contents' }}>{children}</div>;
}

function HorizontalOnlyAxisLabel({
  style,
  children,
}: {
  style: React.CSSProperties;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  if (layout === 'vertical') return null;
  return <span style={style}>{children}</span>;
}

