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
import { useT, type I18nKey } from '../i18n';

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
  const t = useT();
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
  const patternAxis1Dir = useSketchStore((s) => s.patternAxis1Dir);
  const patternAxis2Dir = useSketchStore((s) => s.patternAxis2Dir);
  const clearPatternDirectionAxis = useSketchStore((s) => s.clearPatternDirectionAxis);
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
    const toolLabelKey: Record<string, I18nKey> = {
      line: 'hudB.sketch.tool.line',
      rectangle: 'hudB.sketch.tool.rectangle',
      circle: 'hudB.sketch.tool.circle',
      arc: 'hudB.sketch.tool.arc',
      ellipse: 'hudB.sketch.tool.ellipse',
      spline: 'hudB.sketch.tool.spline',
      polygon: 'hudB.sketch.tool.polygon',
      trim: 'hudB.sketch.tool.trim',
      extend: 'hudB.sketch.tool.extend',
      mirror: 'hudB.sketch.tool.mirror',
      offset: 'hudB.sketch.tool.offset',
      sketchFillet: 'hudB.sketch.tool.fillet',
      chamfer: 'hudB.sketch.tool.chamfer',
      sketchMove: 'hudB.sketch.tool.move',
      patternRect: 'hudB.sketch.tool.patternRect',
      patternCirc: 'hudB.sketch.tool.patternCirc',
    };
    const label = toolLabelKey[tool] ? t(toolLabelKey[tool]) : t('hudB.patternPath.sketch');
    const prompt =
      mode === 'pick-sketch'
        ? hasVisibleSketch
          ? t('hudB.sketch.pickSketchPrompt')
          : t('hudB.sketch.noSketchesPrompt')
        : showOrigin
          ? t('hudB.sketch.pickOriginPlanePrompt')
          : t('hudB.sketch.pickFaceOrSketchPrompt');
    return (
      <ToolHudShell
        as="div"
        category="sketch"
        toolId={tool}
        title={label}
        onClose={cancelDraw}
        closeLabel={t('hudB.sketch.cancelTool', { tool: label })}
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
        ? t('hudB.sketch.axis1PickStart')
        : patternPick === 'axis1End'
          ? t('hudB.sketch.axis1PickEnd')
          : patternAxis1Start && patternAxis1End
            ? t('hudB.sketch.axis1Done')
            : t('hudB.pattern.axis1');
    const axis2Label =
      patternPick === 'axis2Start'
        ? t('hudB.sketch.axis2PickStart')
        : patternPick === 'axis2End'
          ? t('hudB.sketch.axis2PickEnd')
          : patternAxis2Start && patternAxis2End
            ? t('hudB.sketch.axis2Done')
            : t('hudB.pattern.axis2');
    const first1Label =
      patternPick === 'axis1Start'
        ? t('hudB.sketch.axis1PickStartLower')
        : patternPick === 'axis1End'
          ? t('hudB.sketch.axis1PickCopy2')
          : patternAxis1Start && patternAxis1End
            ? t('hudB.sketch.axis1Done')
            : t('hudB.pattern.axis1');
    const first2Label =
      patternPick === 'axis2Start'
        ? t('hudB.sketch.axis2PickStartLower')
        : patternPick === 'axis2End'
          ? t('hudB.sketch.axis2PickCopy2')
          : patternAxis2Start && patternAxis2End
            ? t('hudB.sketch.axis2Done')
            : t('hudB.pattern.axis2');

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
      launchQuickConstructionLine(t('hudB.sketch.tool.patternRect'), (lineId) => {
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
        title={t('hudB.patternRect.title')}
        onSubmit={confirmPatternRect}
        onClose={cancelSketch}
        closeLabel={t('hudB.patternRect.cancel')}
      >
        <HudSegmented ariaLabel={t('hudB.pattern.modeAria')}>
          <AdaptiveSketchBtn
            on={patternMode === 'distance'}
            ariaPressed={patternMode === 'distance'}
            onClick={() => setPatternMode('distance')}
          >
            {t('hudB.pattern.distance')}
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={patternMode === 'points'}
            ariaPressed={patternMode === 'points'}
            onClick={() => setPatternMode('points')}
          >
            {t('hudB.pattern.betweenPoints')}
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={patternMode === 'first'}
            ariaPressed={patternMode === 'first'}
            onClick={() => setPatternMode('first')}
          >
            {t('hudB.pattern.firstPoint')}
          </AdaptiveSketchBtn>
        </HudSegmented>

        <AdaptivePill on={patternPick === 'objects' || (patternMode === 'distance' && totalPatternObjectCount > 0)}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setPatternPick('objects')}
            style={mirrorPillHit(patternPick === 'objects' || (patternMode === 'distance' && totalPatternObjectCount > 0))}
          >
            {totalPatternObjectCount > 0 ? t('hudB.pattern.objectsCount', { count: totalPatternObjectCount }) : t('hudB.pattern.objects')}
          </button>
          {totalPatternObjectCount > 0 ? (
            <button
              type="button"
              aria-label={t('hudB.pattern.clearObjects')}
              title={t('hudB.pattern.clearSelectedObjects')}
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
              <AdaptiveRectAxisRow title={t('hudB.pattern.axis1')}>
                <HorizontalOnlyAxisLabel style={axisLabelStyle}>{t('hudB.pattern.axis1')}</HorizontalOnlyAxisLabel>
                <AdaptivePill on={patternPick === 'axis1Dir' || Boolean(patternAxis1Dir)} stretch={false}>
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setPatternPick(patternPick === 'axis1Dir' ? 'objects' : 'axis1Dir')}
                    style={mirrorPillHit(patternPick === 'axis1Dir' || Boolean(patternAxis1Dir))}
                  >
                    {patternPick === 'axis1Dir'
                      ? 'Pick line…'
                      : patternAxis1Dir
                        ? 'Axis 1 set'
                        : 'Pick Axis 1'}
                  </button>
                  {patternAxis1Dir ? (
                    <button
                      type="button"
                      aria-label="Reset Axis 1 direction"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        clearPatternDirectionAxis(1);
                      }}
                      style={mirrorClearBtn}
                    >
                      ×
                    </button>
                  ) : null}
                </AdaptivePill>
                <QtyNumberField
                  title={t('hudB.pattern.axis1Qty')}
                  ariaLabel={t('hudB.pattern.axis1Qty')}
                  value={patternCount1}
                  onChange={setPatternCount1}
                />
                <SketchBoxLabel hot={patternHot === 'd1'}>
                  <SketchOfferInput
                    ref={patternD1Ref}
                    horizontalWidth={56}
                    value={patternDist1.replace(/mm$/i, '')}
                    placeholder="0"
                    aria-label={t('hudB.pattern.axis1DistAria')}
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

              <AdaptiveRectAxisRow title={t('hudB.pattern.axis2')}>
                <HorizontalOnlyAxisLabel style={axisLabelStyle}>{t('hudB.pattern.axis2')}</HorizontalOnlyAxisLabel>
                <AdaptivePill on={patternPick === 'axis2Dir' || Boolean(patternAxis2Dir)} stretch={false}>
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setPatternPick(patternPick === 'axis2Dir' ? 'objects' : 'axis2Dir')}
                    style={mirrorPillHit(patternPick === 'axis2Dir' || Boolean(patternAxis2Dir))}
                  >
                    {patternPick === 'axis2Dir'
                      ? 'Pick line…'
                      : patternAxis2Dir
                        ? 'Axis 2 set'
                        : 'Axis 2 (90°)'}
                  </button>
                  {patternAxis2Dir ? (
                    <button
                      type="button"
                      aria-label="Reset Axis 2 to 90°"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        clearPatternDirectionAxis(2);
                      }}
                      style={mirrorClearBtn}
                    >
                      ×
                    </button>
                  ) : null}
                </AdaptivePill>
                {showAxis2Qty ? (
                  <QtyNumberField
                    title={t('hudB.pattern.axis2Qty')}
                    ariaLabel={t('hudB.pattern.axis2Qty')}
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
                    aria-label={t('hudB.pattern.axis2DistAria')}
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

            <HudSegmented ariaLabel={t('hudB.pattern.stepTypeAria')}>
              <AdaptiveSketchBtn
                on={patternStepType === 'total'}
                ariaPressed={patternStepType === 'total'}
                onClick={() => setPatternStepType('total')}
              >
                {t('hudB.pattern.total')}
              </AdaptiveSketchBtn>
              <AdaptiveSketchBtn
                on={patternStepType === 'spacing'}
                ariaPressed={patternStepType === 'spacing'}
                onClick={() => setPatternStepType('spacing')}
              >
                {t('hudB.pattern.spacing')}
              </AdaptiveSketchBtn>
            </HudSegmented>
          </>
        ) : patternMode === 'first' ? (
          <AdaptiveRectAxes gridStyle={axisStackStyle}>
            <AdaptiveRectAxisRow title={t('hudB.pattern.axis1')}>
              <AdaptivePill on={patternPick === 'axis1Start' || patternPick === 'axis1End' || Boolean(patternAxis1Start && patternAxis1End)} stretch={false}>
                <button
                  type="button"
                  title="Click to pick or re-pick Axis 1 start & end points"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (patternAxis1Start && patternAxis1End) {
                      clearPatternAxis1();
                    } else {
                      setPatternPick(patternAxis1Start && !patternAxis1End ? 'axis1End' : 'axis1Start');
                    }
                  }}
                  style={mirrorPillHit(patternPick === 'axis1Start' || patternPick === 'axis1End' || Boolean(patternAxis1Start && patternAxis1End))}
                >
                  {first1Label}
                </button>
                {patternAxis1Start || patternAxis1End ? (
                  <button
                    type="button"
                    aria-label={t('hudB.pattern.clearAxis1')}
                    title={t('hudB.pattern.clearAxis1Points')}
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
                toolLabel={t('hudB.sketch.tool.patternRect')}
                title={t('hudB.sketch.quickAxis1Tip')}
                onLaunch={() => launchQuickPatternAxisLine(1)}
              />
              <QtyNumberField
                title={t('hudB.pattern.axis1Qty')}
                ariaLabel={t('hudB.pattern.axis1Qty')}
                value={patternCount1}
                onChange={setPatternCount1}
              />
              <SketchBoxLabel hot={patternHot === 'd1'} title={t('hudB.sketch.firstCopySpacingTip')}>
                <SketchOfferInput
                  ref={patternD1Ref}
                  horizontalWidth={56}
                  value={patternDist1.replace(/mm$/i, '')}
                  placeholder="0"
                  aria-label={t('hudB.pattern.axis1SpacingAria')}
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

            <AdaptiveRectAxisRow title={t('hudB.pattern.axis2')}>
              <AdaptivePill on={patternPick === 'axis2Start' || patternPick === 'axis2End' || Boolean(patternAxis2Start && patternAxis2End)} stretch={false}>
                <button
                  type="button"
                  title="Click to pick or re-pick Axis 2 start & end points"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (patternAxis2Start && patternAxis2End) {
                      clearPatternAxis2();
                    } else {
                      setPatternPick(patternAxis2Start && !patternAxis2End ? 'axis2End' : 'axis2Start');
                    }
                  }}
                  style={mirrorPillHit(patternPick === 'axis2Start' || patternPick === 'axis2End' || Boolean(patternAxis2Start && patternAxis2End))}
                >
                  {first2Label}
                </button>
                {patternAxis2Start || patternAxis2End ? (
                  <button
                    type="button"
                    aria-label={t('hudB.pattern.clearAxis2')}
                    title={t('hudB.pattern.clearAxis2Points')}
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
                toolLabel={t('hudB.sketch.tool.patternRect')}
                title={t('hudB.sketch.quickAxis2Tip')}
                onLaunch={() => launchQuickPatternAxisLine(2)}
              />
              {showAxis2Qty ? (
                <QtyNumberField
                  title={t('hudB.pattern.axis2Qty')}
                  ariaLabel={t('hudB.pattern.axis2Qty')}
                  value={patternCount2}
                  onChange={setPatternCount2}
                />
              ) : null}
              <SketchBoxLabel hot={patternHot === 'd2'} title={t('hudB.sketch.firstCopySpacingTip')}>
                <SketchOfferInput
                  ref={patternD2Ref}
                  horizontalWidth={56}
                  value={patternDist2.replace(/mm$/i, '')}
                  placeholder="0"
                  aria-label={t('hudB.pattern.axis2SpacingAria')}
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
            <AdaptiveRectAxisRow title={t('hudB.pattern.axis1')}>
              <AdaptivePill on={patternPick === 'axis1Start' || patternPick === 'axis1End' || Boolean(patternAxis1Start && patternAxis1End)} stretch={false}>
                <button
                  type="button"
                  title="Click to pick or re-pick Axis 1 start & end points"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (patternAxis1Start && patternAxis1End) {
                      clearPatternAxis1();
                    } else {
                      setPatternPick(patternAxis1Start && !patternAxis1End ? 'axis1End' : 'axis1Start');
                    }
                  }}
                  style={mirrorPillHit(patternPick === 'axis1Start' || patternPick === 'axis1End' || Boolean(patternAxis1Start && patternAxis1End))}
                >
                  {axis1Label}
                </button>
                {patternAxis1Start || patternAxis1End ? (
                  <button
                    type="button"
                    aria-label={t('hudB.pattern.clearAxis1')}
                    title={t('hudB.pattern.clearAxis1Points')}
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
                toolLabel={t('hudB.sketch.tool.patternRect')}
                title={t('hudB.sketch.quickAxis1Tip')}
                onLaunch={() => launchQuickPatternAxisLine(1)}
              />
              <QtyNumberField
                title={t('hudB.pattern.axis1Qty')}
                ariaLabel={t('hudB.pattern.axis1Qty')}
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
                title={t('hudB.sketch.equalMarginTip')}
              >
                {offsetsResult?.axis1Info ? `m ${formatSketchMm(offsetsResult.axis1Info.margin)}` : ''}
              </span>
            </AdaptiveRectAxisRow>

            <AdaptiveRectAxisRow title={t('hudB.pattern.axis2')}>
              <AdaptivePill on={patternPick === 'axis2Start' || patternPick === 'axis2End' || Boolean(patternAxis2Start && patternAxis2End)} stretch={false}>
                <button
                  type="button"
                  title="Click to pick or re-pick Axis 2 start & end points"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (patternAxis2Start && patternAxis2End) {
                      clearPatternAxis2();
                    } else {
                      setPatternPick(patternAxis2Start && !patternAxis2End ? 'axis2End' : 'axis2Start');
                    }
                  }}
                  style={mirrorPillHit(patternPick === 'axis2Start' || patternPick === 'axis2End' || Boolean(patternAxis2Start && patternAxis2End))}
                >
                  {axis2Label}
                </button>
                {patternAxis2Start || patternAxis2End ? (
                  <button
                    type="button"
                    aria-label={t('hudB.pattern.clearAxis2')}
                    title={t('hudB.pattern.clearAxis2Points')}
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
                toolLabel={t('hudB.sketch.tool.patternRect')}
                title={t('hudB.sketch.quickAxis2Tip')}
                onLaunch={() => launchQuickPatternAxisLine(2)}
              />
              {showAxis2Qty ? (
                <QtyNumberField
                  title={t('hudB.pattern.axis2Qty')}
                  ariaLabel={t('hudB.pattern.axis2Qty')}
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
                title={t('hudB.sketch.equalMarginTip')}
              >
                {offsetsResult?.axis2Info ? `m ${formatSketchMm(offsetsResult.axis2Info.margin)}` : ''}
              </span>
            </AdaptiveRectAxisRow>
          </AdaptiveRectAxes>
        )}

        <HudActions>
          <button type="submit" disabled={!canOk} style={{ ...hudCommitBtnStyle('sketch', !canOk), padding: '4px 12px', height: 'auto' }}>
            {t('common.ok')}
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
        ? t('hudB.sketch.pickCenterEllipsis')
        : patternCircCenter
          ? t('hudB.sketch.centerDone')
          : t('hudB.sketch.centerPoint');

    return (
      <ToolHudShell
        category="sketch"
        toolId="patternCirc"
        title={t('hudB.patternCirc.title')}
        onSubmit={confirmPatternCirc}
        onClose={cancelSketch}
        closeLabel={t('hudB.patternCirc.cancel')}
      >
        <HudSteps>
          <AdaptivePill on={patternCircPick === 'objects'}>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPatternCircPick('objects')}
              style={mirrorPillHit(patternCircPick === 'objects')}
            >
              {totalCircObjectCount > 0 ? t('hudB.pattern.objectsCount', { count: totalCircObjectCount }) : t('hudB.pattern.objects')}
            </button>
            {totalCircObjectCount > 0 ? (
              <button
                type="button"
                aria-label={t('hudB.pattern.clearObjects')}
                title={t('hudB.pattern.clearSelectedObjects')}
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
                aria-label={t('hudB.sketch.clearCenterPoint')}
                title={t('hudB.sketch.clearCenterPoint')}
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

        <HudSegmented ariaLabel={t('hudB.pattern.circTypeAria')}>
          {(
            [
              { id: 'full', label: t('hudB.pattern.full') },
              { id: 'partial', label: t('hudB.pattern.angle') },
              { id: 'symmetric', label: t('hudB.pattern.symmetric') },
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

        <HudField label={t('hudB.pattern.qty')}>
          <QtyNumberField
            title={t('hudB.pattern.quantity')}
            ariaLabel={t('hudB.pattern.circQtyAria')}
            value={patternCircCount}
            onChange={setPatternCircCount}
          />
        </HudField>

        {patternCircType !== 'full' ? (
          <HudField label={t('hudB.pattern.angle')} hideLabelInHorizontal>
            <HudPair>
              <SketchBoxLabel hot={patternCircAngleHot} title={t('hudB.pattern.angleDegTip')}>
                <SketchOfferInput
                  ref={patternCircAngleRef}
                  horizontalWidth={52}
                  value={patternCircAngle.replace(/deg|°$/i, '')}
                  placeholder="180"
                  aria-label={t('hudB.pattern.circAngleAria')}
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
                  aria-label={t('hudB.pattern.flipCircAria')}
                  title={patternCircFlip ? t('hudB.pattern.cwTip') : t('hudB.pattern.ccwTip')}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => flipPatternCirc()}
                  style={{ ...hudModeBtnStyle('sketch', patternCircFlip), flexShrink: 0 }}
                >
                  {patternCircFlip ? t('hudB.pattern.cw') : t('hudB.pattern.ccw')}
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
            {t('common.ok')}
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
        title={t('hudB.sketch.tool.move')}
        onSubmit={confirmSketchMove}
        onClose={cancelSketch}
        closeLabel={t('hudB.sketch.cancelMove')}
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
            {sketchMoveIds.length > 0 ? t('hudB.sketch.curvesCount', { count: sketchMoveIds.length }) : t('hudB.sketch.selectCurves')}
          </span>
          {sketchMoveIds.length > 0 ? (
            <button
              type="button"
              aria-label={t('hudB.sketch.clearSelectedCurves')}
              title={t('hudB.sketch.clearSelectedCurves')}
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
            title={t('hudB.sketch.relocatePivotTip')}
            style={{ ...hudModeBtnStyle('sketch', sketchMovePickPivot), height: 26, fontWeight: 600 }}
          >
            {sketchMovePickPivot ? t('hudB.sketch.pickPivot') : t('hudB.sketch.setPivot')}
          </button>
        ) : null}

        {sketchMoveActiveEdit ? (
          <HudField
            label={sketchMoveActiveEdit.kind === 'rotate' ? t('hudB.pattern.angle') : t('hudB.pattern.distance')}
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
                    ? t('hudB.sketch.moveRotAria')
                    : t('hudB.sketch.moveDistAria')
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
          label={t('common.copy')}
          title={t('hudB.sketch.copyCurvesTip')}
        />

        <HudActions>
          <button
            type="submit"
            disabled={!canOk}
            style={{ ...hudCommitBtnStyle('sketch', !canOk), height: 26 }}
          >
            {t('common.ok')}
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
      launchQuickConstructionLine(t('hudB.sketch.tool.mirror'), (lineId) => {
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
        title={t('hudB.sketch.tool.mirror')}
        onSubmit={confirmMirror}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel={t('hudB.sketch.cancelMirror')}
      >
        <HudSteps ariaLabel={t('hudB.sketch.tool.mirror')}>
          <AdaptivePill on={mirrorPick === 'objects'}>
            <button
              type="button"
              onClick={() => setMirrorPick('objects')}
              style={mirrorPillHit(mirrorPick === 'objects')}
            >
              {totalMirrorObjects > 0 ? t('hudB.pattern.objectsCount', { count: totalMirrorObjects }) : t('hudB.pattern.objects')}
            </button>
            {totalMirrorObjects > 0 ? (
              <button
                type="button"
                aria-label={t('hudB.pattern.clearObjects')}
                title={t('hudB.pattern.clearSelectedObjects')}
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
                {hasMirrorAxis ? t('hudB.sketch.mirrorLineOne') : t('hudB.sketch.mirrorLine')}
              </button>
              {hasMirrorAxis ? (
                <button
                  type="button"
                  aria-label={t('hudB.sketch.clearMirrorLine')}
                  title={t('hudB.sketch.clearMirrorLine')}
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
              toolLabel={t('hudB.sketch.tool.mirror')}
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
            {t('common.ok')}
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  if (tool === 'offset') {
    const canOk = Boolean(offsetTarget);
    const targetLabel = !offsetTarget
      ? t('hudB.sketch.offsetPickPrompt')
      : offsetTarget.kind === 'outline'
        ? t('hudB.sketch.faceOutline')
        : offsetTarget.ids.length === 1
          ? t('hudB.sketch.oneCurve', { count: offsetTarget.ids.length })
          : t('hudB.sketch.manyCurves', { count: offsetTarget.ids.length });
    return (
      <ToolHudShell
        category="sketch"
        toolId="offset"
        title={t('hudB.sketch.tool.offset')}
        onSubmit={confirmOffset}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel={t('hudB.sketch.cancelOffset')}
      >
        <div role="group" aria-label={t('hudB.sketch.offsetModeAria')} style={{ display: 'inline-flex', gap: 4 }}>
          <OffsetModeIcon mode="oneSide" on={offsetMode === 'oneSide'} onPick={() => setOffsetMode('oneSide')} />
          <OffsetModeIcon mode="symmetric" on={offsetMode === 'symmetric'} onPick={() => setOffsetMode('symmetric')} />
          <OffsetModeIcon mode="twoSides" on={offsetMode === 'twoSides'} onPick={() => setOffsetMode('twoSides')} />
        </div>

        <HudStatusPill category="sketch" filled={Boolean(offsetTarget)}>
          <span style={{ fontSize: 12, color: offsetTarget ? cssVar('text') : cssVar('text-muted'), padding: '0 4px' }}>
            {targetLabel}
          </span>
        </HudStatusPill>

        <HudField label={offsetMode === 'twoSides' ? t('hudB.sketch.side1') : t('hudB.pattern.distance')} hideLabelInHorizontal>
          <HudPair>
            <SketchBoxLabel hot={offsetHot}>
              <SketchOfferInput
                ref={offsetInputRef}
                horizontalWidth={64}
                value={offsetDistance.replace(/mm$/i, '')}
                placeholder="0"
                aria-label={offsetMode === 'twoSides' ? t('hudB.sketch.side1DistAria') : t('hudB.cplane.offsetDistAria')}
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
                title={t('hudB.cplane.flipOffsetTip')}
                style={{
                  ...hudModeBtnStyle('sketch', false),
                  flexShrink: 0,
                  opacity: offsetTarget ? 1 : 0.45,
                  cursor: offsetTarget ? 'pointer' : 'default',
                }}
              >
                {t('hudB.cplane.flip')}
              </button>
            ) : null}
          </HudPair>
        </HudField>

        {offsetMode === 'twoSides' ? (
          <HudField label={t('hudB.sketch.side2')} hideLabelInHorizontal>
            <SketchBoxLabel hot={offset2Hot}>
              <SketchOfferInput
                ref={offsetInput2Ref}
                horizontalWidth={64}
                value={offsetDistance2.replace(/mm$/i, '')}
                placeholder="0"
                aria-label={t('hudB.sketch.side2DistAria')}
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
            {t('common.ok')}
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
        ? t('hudB.sketch.cornersCount', { count: cornerPicks.length })
        : cornerActiveLineId
          ? t('hudB.sketch.clickIntersectingCurve')
          : t('hudB.sketch.clickOrSwipeCorners');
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
        title={t('hudB.sketch.tool.fillet')}
        onSubmit={confirmSketchFillet}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel={t('hudB.sketch.cancelFillet')}
        error={filletError}
      >
        <HudSegmented ariaLabel={t('hudB.sketch.cornerTypeAria')}>
          <AdaptiveSketchBtn
            on={true}
            ariaPressed={true}
            onClick={() => switchCornerTool('sketchFillet')}
          >
            {t('hudB.sketch.tool.fillet')}
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={false}
            ariaPressed={false}
            onClick={() => switchCornerTool('chamfer')}
          >
            {t('hudB.sketch.tool.chamfer')}
          </AdaptiveSketchBtn>
        </HudSegmented>

        <AdaptivePill on={cornerPicks.length > 0}>
          <span style={{ ...mirrorPillHit(cornerPicks.length > 0), display: 'inline-flex', alignItems: 'center', cursor: 'default' }}>
            {hintText}
          </span>
          {cornerPicks.length > 0 || cornerActiveLineId ? (
            <button
              type="button"
              aria-label={t('hudB.sketch.clearCorners')}
              title={t('hudB.sketch.clearSelectedCorners')}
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

        <HudSegmented ariaLabel={t('hudB.sketch.filletTypeAria')}>
          {(
            [
              ['constant', t('hudB.sketch.constant'), t('hudB.sketch.constantTip')],
              ['twoDistances', t('hudB.sketch.twoDistanceShort'), t('hudB.sketch.twoDistanceTip')],
              ['chordLength', t('hudB.sketch.chord'), t('hudB.sketch.chordTip')],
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
          label={sketchFilletType === 'twoDistances' ? t('hudB.sketch.dist1') : sketchFilletType === 'chordLength' ? t('hudB.sketch.chord') : t('hudB.sketch.radius')}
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
                    ? t('hudB.sketch.filletDist1Aria')
                    : sketchFilletType === 'chordLength'
                      ? t('hudB.sketch.filletChordAria')
                      : t('hudB.sketch.filletRadiusAria')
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
                title={t('hudB.sketch.setMaxAllowedTip', { max: maxLimit })}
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
                <span style={{ fontSize: 7.5, fontWeight: 700, letterSpacing: '0.06em' }}>{t('hudB.sketch.maxBadge')}</span>
              </button>
            ) : null}

            {sketchFilletType === 'twoDistances' ? (
              <button
                type="button"
                aria-label={t('hudB.sketch.swapFilletAria')}
                title={t('hudB.sketch.swapD1D2Tip')}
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
          <HudField label={t('hudB.sketch.dist2')} hideLabelInHorizontal>
            <SketchBoxLabel hot={filletDist2Hot}>
              <SketchOfferInput
                ref={filletDist2Ref}
                horizontalWidth={52}
                value={sketchFilletDist2.replace(/mm$/i, '')}
                placeholder="4"
                aria-label={t('hudB.sketch.filletDist2Aria')}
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

        <HudSegmented ariaLabel={t('hudB.sketch.filletProfileAria')}>
          {(
            [
              ['circular', t('hudB.sketch.circ'), t('hudB.sketch.circTip')],
              ['G2', 'G2', t('hudB.sketch.g2Tip')],
              ['G3', 'G3', t('hudB.sketch.g3Tip')],
              ['print', t('hudB.sketch.printable'), t('hudB.sketch.printableTip')],
              ['custom', t('hudB.sketch.custom'), t('hudB.sketch.customTip')],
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
              title={t('hudB.sketch.flipChamferLegTip')}
              onClick={() => toggleSketchFilletPrintFlip()}
            >
              {t('hudB.cplane.flip')}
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
              title={t('hudB.sketch.chamferAngleTip')}
            >
              <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>{t('hudB.pattern.angle')}</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label={t('hudB.sketch.printableAngleAria')}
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
                  aria-label={t('hudB.sketch.increasePrintAngle')}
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
                  aria-label={t('hudB.sketch.decreasePrintAngle')}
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
              <span>{t('hudB.sketch.fullShort')}</span>
              <input
                type="range"
                min={0.25}
                max={1.65}
                step={0.05}
                aria-label={t('hudB.sketch.customFullnessAria')}
                value={sketchFilletFullness}
                onChange={(event) => setSketchFilletFullness(Number(event.target.value))}
                style={{ width: 68 }}
              />
              <span style={{ minWidth: 28, fontVariantNumeric: 'tabular-nums', color: cssVar('text') }}>
                {sketchFilletFullness.toFixed(2)}
              </span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: cssVar('text-muted') }}>
              <span>{t('hudB.sketch.skew')}</span>
              <input
                type="range"
                min={-0.75}
                max={0.75}
                step={0.05}
                aria-label={t('hudB.sketch.customSkewAria')}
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
            {t('common.ok')}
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
        ? t('hudB.sketch.cornersCount', { count: cornerPicks.length })
        : cornerActiveLineId
          ? t('hudB.sketch.clickIntersectingCurve')
          : t('hudB.sketch.clickOrSwipeCorners');
    const chamferError =
      cornerPicks.length > 0 && preview && !preview.valid && preview.error ? preview.error : null;

    return (
      <ToolHudShell
        category="sketch"
        toolId="chamfer"
        title={t('hudB.sketch.tool.chamfer')}
        onSubmit={confirmChamfer}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel={t('hudB.sketch.cancelChamfer')}
        error={chamferError}
      >
        <HudSegmented ariaLabel={t('hudB.sketch.cornerTypeAria')}>
          <AdaptiveSketchBtn
            on={false}
            ariaPressed={false}
            onClick={() => switchCornerTool('sketchFillet')}
          >
            {t('hudB.sketch.tool.fillet')}
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={true}
            ariaPressed={true}
            onClick={() => switchCornerTool('chamfer')}
          >
            {t('hudB.sketch.tool.chamfer')}
          </AdaptiveSketchBtn>
        </HudSegmented>

        <AdaptivePill on={cornerPicks.length > 0}>
          <span style={{ ...mirrorPillHit(cornerPicks.length > 0), display: 'inline-flex', alignItems: 'center', cursor: 'default' }}>
            {hintText}
          </span>
          {cornerPicks.length > 0 || cornerActiveLineId ? (
            <button
              type="button"
              aria-label={t('hudB.sketch.clearCorners')}
              title={t('hudB.sketch.clearSelectedCorners')}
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

        <HudSegmented ariaLabel={t('hudB.sketch.chamferModeAria')}>
          <AdaptiveSketchBtn
            on={chamferMode === 'equal'}
            ariaPressed={chamferMode === 'equal'}
            onClick={() => setChamferMode('equal')}
          >
            {t('hudB.sketch.equal')}
          </AdaptiveSketchBtn>
          <AdaptiveSketchBtn
            on={chamferMode === 'twoDistance'}
            ariaPressed={chamferMode === 'twoDistance'}
            onClick={() => setChamferMode('twoDistance')}
          >
            {t('hudB.sketch.twoDistances')}
          </AdaptiveSketchBtn>
        </HudSegmented>

        <HudField label={chamferMode === 'equal' ? t('hudB.pattern.distance') : t('hudB.sketch.dist1')} hideLabelInHorizontal>
          <HudPair>
            <SketchBoxLabel hot={chamferHot === 'd1'}>
              <SketchOfferInput
                ref={chamferD1Ref}
                horizontalWidth={52}
                value={chamferDist1.replace(/mm$/i, '')}
                placeholder="2"
                aria-label={chamferMode === 'equal' ? t('hudB.sketch.chamferDistAria') : t('hudB.sketch.chamferDist1Aria')}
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
                aria-label={t('hudB.sketch.swapDistancesAria')}
                title={t('hudB.sketch.swapAllD1D2Tip')}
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
          <HudField label={t('hudB.sketch.distance2')} hideLabelInHorizontal>
            <SketchBoxLabel hot={chamferHot === 'd2'}>
              <SketchOfferInput
                ref={chamferD2Ref}
                horizontalWidth={52}
                value={chamferDist2.replace(/mm$/i, '')}
                placeholder="4"
                aria-label={t('hudB.sketch.chamferDist2Aria')}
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
            {t('common.ok')}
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
        title={t('hudB.sketch.tool.point')}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel={t('hudB.sketch.cancelPoint')}
        closeTitle={t('hudB.sketch.doneCloseEsc')}
      >
        <LineTypeToggle construction={drawConstruction} onChange={setDrawConstruction} />
        <HudStatusPill category="sketch" active>
          <span style={{ fontSize: 12, color: cssVar('text-faint') }}>
            {t('hudB.sketch.placePointPrompt')}
          </span>
        </HudStatusPill>
      </ToolHudShell>
    );
  }

  if (tool === 'spline') {
    const canFinish = draft.length >= 2;
    const hint =
      draft.length === 0
        ? t('hudB.sketch.clickFirstPoint')
        : draft.length < 3
          ? t('hudB.sketch.clickNextPoint')
          : t('hudB.sketch.splineFinishHint');
    return (
      <ToolHudShell
        as="div"
        category="sketch"
        toolId="spline"
        title={t('hudB.sketch.tool.spline')}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel={t('hudB.sketch.cancelSpline')}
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
            {draft.length === 1
              ? t('hudB.sketch.onePt', { count: draft.length })
              : t('hudB.sketch.manyPts', { count: draft.length })}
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
            {t('common.ok')}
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
        title={tool === 'trim' ? t('hudB.sketch.tool.trim') : t('hudB.sketch.tool.extend')}
        onClose={() => useSketchStore.getState().cancel()}
        closeLabel={tool === 'trim' ? t('hudB.sketch.closeTrim') : t('hudB.sketch.closeExtend')}
        closeTitle={t('hudB.sketch.doneCloseEsc')}
      >
        <HudStatusPill category="sketch" active>
          <span style={{ fontSize: 12, color: cssVar('text-faint') }}>
            {tool === 'trim' ? t('hudB.sketch.trimPrompt') : t('hudB.sketch.extendPrompt')}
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
        ? t('hudB.prim.height')
        : t('hudB.sketch.minor')
      : rectangle && rectMode === 'threePoint' && draft.length >= 2
        ? t('hudB.prim.height')
        : circle || polygon
          ? t('hudB.prim.diameter')
          : rectangle
            ? t('hudB.prim.width')
            : t('hudB.pattern.distance');

  const secondaryFieldLabel = polygon
    ? t('hudB.sketch.sides')
    : rectangle && rectMode !== 'threePoint'
      ? t('hudB.prim.height')
      : t('hudB.pattern.angle');

  const firstPointPrompt = circle
    ? circleMode === 'twoTangent'
      ? circleTangentPicks.length === 0
        ? t('hudB.sketch.click1stTangent')
        : t('hudB.sketch.click2ndTangent')
      : circleMode === 'threeTangent'
        ? circleTangentPicks.length === 0
          ? t('hudB.sketch.click1stTangent')
          : circleTangentPicks.length === 1
            ? t('hudB.sketch.click2ndTangent')
            : t('hudB.sketch.click3rdTangent')
        : circleMode === 'center'
          ? t('hudB.sketch.clickCenter')
          : t('hudB.sketch.clickFirstPoint')
    : polygon
      ? t('hudB.sketch.clickCenter')
      : rectangle
        ? rectMode === 'center'
          ? t('hudB.sketch.clickCenter')
          : rectMode === 'threePoint'
            ? t('hudB.sketch.clickFirstCorner')
            : t('hudB.sketch.clickFirstCorner')
        : t('hudB.sketch.clickStartPoint');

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
          ? t('hudB.sketch.quickLineTitle')
          : arc
            ? t('hudB.sketch.tool.arc')
            : ellipse
              ? t('hudB.sketch.tool.ellipse')
              : circle
                ? t('hudB.sketch.tool.circle')
                : polygon
                  ? t('hudB.sketch.tool.polygon')
                  : rectangle
                    ? t('hudB.sketch.tool.rectangle')
                    : t('hudB.sketch.tool.line')
      }
      onSubmit={commit}
      onClose={() => useSketchStore.getState().cancel()}
      closeLabel={
        isQuickLine
          ? t('hudB.sketch.cancelQuickLine', { tool: quickLineReturn!.label })
          : t('hudB.sketch.cancelDrawTool')
      }
      phoneHeaderSlot={showQuickDrawSwitcher ? <DrawToolSwitcher activeTool={tool} compactHeader /> : undefined}
    >
      {isQuickLine && quickLineReturn ? (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => useSketchStore.getState().cancel()}
          title={t('hudB.sketch.cancelQuickLineEsc', { tool: quickLineReturn.label })}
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
          <span>{t('hudB.cplane.backTo', { tool: quickLineReturn.label })}</span>
        </button>
      ) : null}
      {showQuickDrawSwitcher ? <DrawToolSwitcher activeTool={tool} /> : null}
      {tool === 'line' ? (
        <LabeledGroup label={t('hudB.pattern.mode')}>
          <div role="group" aria-label={t('hudB.sketch.lineModeAria')} style={{ display: 'inline-flex', gap: 4 }}>
            <LineModeIcon mode="normal" on={lineMode === 'normal'} onPick={() => setLineMode('normal')} />
            <LineModeIcon mode="symmetric" on={lineMode === 'symmetric'} onPick={() => setLineMode('symmetric')} />
          </div>
        </LabeledGroup>
      ) : circle ? (
        <LabeledGroup label={t('hudB.pattern.mode')}>
          <div role="group" aria-label={t('hudB.sketch.circleModeAria')} style={{ display: 'inline-flex', gap: 4 }}>
            <CircleModeIcon mode="center" on={circleMode === 'center'} onPick={() => setCircleMode('center')} />
            <CircleModeIcon mode="twoPoint" on={circleMode === 'twoPoint'} onPick={() => setCircleMode('twoPoint')} />
            <CircleModeIcon mode="threePoint" on={circleMode === 'threePoint'} onPick={() => setCircleMode('threePoint')} />
            <CircleModeIcon mode="twoTangent" on={circleMode === 'twoTangent'} onPick={() => setCircleMode('twoTangent')} />
            <CircleModeIcon mode="threeTangent" on={circleMode === 'threeTangent'} onPick={() => setCircleMode('threeTangent')} />
          </div>
        </LabeledGroup>
      ) : polygon ? (
        <LabeledGroup label={t('hudB.pattern.mode')}>
          <div role="group" aria-label={t('hudB.sketch.polygonModeAria')} style={{ display: 'inline-flex', gap: 4 }}>
            <PolygonModeIcon mode="inscribed" on={polygonMode === 'inscribed'} onPick={() => setPolygonMode('inscribed')} />
            <PolygonModeIcon mode="circumscribed" on={polygonMode === 'circumscribed'} onPick={() => setPolygonMode('circumscribed')} />
          </div>
        </LabeledGroup>
      ) : rectangle ? (
        <LabeledGroup label={t('hudB.pattern.mode')}>
          <div role="group" aria-label={t('hudB.sketch.rectModeAria')} style={{ display: 'inline-flex', gap: 4 }}>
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
            {t('hudB.sketch.selectedOfTotal', { selected: circleTangentPicks.length, total: circleMode === 'twoTangent' ? 2 : 3 })}
          </span>
          {circleTangentPicks.length > 0 ? (
            <button
              type="button"
              aria-label={t('hudB.sketch.clearTangentCurvesAria')}
              title={t('hudB.sketch.clearSelectedCurves')}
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
              aria-label={t('hudB.sketch.resetFieldAria', { field: primaryFieldLabel.toLowerCase() })}
              title={t('hudB.sketch.resetFieldTip', { field: primaryFieldLabel.toLowerCase() })}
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
              <span style={unitStyle}>{polygon ? t('hudB.sketch.sidesUnit') : rectangle && rectMode !== 'threePoint' ? 'mm' : '°'}</span>
            </SketchBoxLabel>
            {!polygon ? (
              <button
                type="button"
                aria-label={t('hudB.sketch.resetFieldAria', { field: secondaryFieldLabel.toLowerCase() })}
                title={t('hudB.sketch.resetFieldTip', { field: secondaryFieldLabel.toLowerCase() })}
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
            aria-label={tool === 'line' && draft.length >= 2 ? t('hudB.sketch.endLineChain') : t('hudB.sketch.restartStroke')}
            title={
              tool === 'line' && draft.length >= 2
                ? t('hudB.sketch.endLineChainTip')
                : t('hudB.sketch.restartStrokeTip')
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
            {tool === 'line' && draft.length >= 2 ? t('hudB.sketch.endCheck') : '↺'}
          </button>
          <button
            type="submit"
            disabled={!cursor && lockLength == null && lockAngle == null}
            onMouseDown={(event) => event.preventDefault()}
            title={t('hudB.sketch.confirmEnter')}
            style={hudCommitBtnStyle('sketch', Boolean(cursor || lockLength != null || lockAngle != null))}
          >
            {t('common.ok')}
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
  const t = useT();
  const label =
    mode === 'inscribed'
      ? t('hudB.sketch.inscribedPolygon')
      : t('hudB.sketch.circumscribedPolygon');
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

export function CircleModeIcon({
  mode,
  on,
  onPick,
  category = 'sketch',
}: {
  mode: CircleMode;
  on: boolean;
  onPick: () => void;
  category?: 'sketch' | 'primitives';
}) {
  const t = useT();
  const label =
    mode === 'center'
      ? t('hudB.sketch.circleCenterDefault')
      : mode === 'twoPoint'
        ? t('hudB.sketch.circleTwoPoint')
        : mode === 'threePoint'
          ? t('hudB.sketch.circleThreePoint')
          : mode === 'twoTangent'
            ? t('hudB.sketch.circleTwoTangent')
            : t('hudB.sketch.circleThreeTangent');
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
        ...hudModeBtnStyle(category, on),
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
  const t = useT();
  const label =
    mode === 'corner'
      ? t('hudB.sketch.rectCorner')
      : mode === 'center'
        ? t('hudB.sketch.rectCenter')
        : t('hudB.sketch.rectThreePoint');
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

const QUICK_DRAW_TOOLS: readonly { id: 'line' | 'rectangle' | 'circle' | 'arc'; labelKey: I18nKey }[] = [
  { id: 'line', labelKey: 'hudB.sketch.quickDraw.line' },
  { id: 'rectangle', labelKey: 'hudB.sketch.quickDraw.rectangle' },
  { id: 'circle', labelKey: 'hudB.sketch.quickDraw.circle' },
  { id: 'arc', labelKey: 'hudB.sketch.quickDraw.arc' },
];

export function DrawToolSwitcher({
  activeTool,
  compactHeader = false,
}: {
  activeTool: string;
  compactHeader?: boolean;
}) {
  const t = useT();
  const isVertical = useHudLayout() === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  if (!compactHeader && isPhoneHorizontal) return null;

  const byId = new Map(sketchTools().map((tool) => [tool.id, tool]));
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
      aria-label={t('hudB.sketch.drawToolsAria')}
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
        const entryLabel = t(entry.labelKey);
        return (
          <button
            key={entry.id}
            type="button"
            aria-label={entryLabel}
            aria-pressed={on}
            title={entryLabel}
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
            {def?.icon ?? entryLabel[0]}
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
  const t = useT();
  return (
    <LabeledGroup label={t('hudB.sketch.lineType')}>
      <div role="group" aria-label={t('hudB.sketch.lineTypeAria')} style={{ display: 'inline-flex', gap: 4 }}>
        <button
          type="button"
          aria-label={t('hudB.sketch.normalLineKey')}
          aria-pressed={!construction}
          title={t('hudB.sketch.normalGeomKey')}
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
          aria-label={t('hudB.sketch.constructionLineKey')}
          aria-pressed={construction}
          title={t('hudB.sketch.constructionGeomKey')}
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
  const t = useT();
  const label = mode === 'normal' ? t('hudB.sketch.normalLine') : t('hudB.sketch.symmetricLine');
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
  const t = useT();
  const label =
    mode === 'oneSide'
      ? t('hudB.sketch.oneSideLower')
      : mode === 'symmetric'
        ? t('hudB.pattern.symmetric')
        : t('hudB.sketch.twoSidesLower');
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
  const t = useT();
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
        aria-label={t('hudB.sketch.steppersAria', { label: ariaLabel })}
        style={qtyStepperCol}
      >
        <button
          type="button"
          className="gcad-qty-step"
          tabIndex={-1}
          aria-label={t('hudB.sketchPatternPath.increase', { label: ariaLabel })}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => bump(1)}
        >
          <QtyChevron up />
        </button>
        <button
          type="button"
          className="gcad-qty-step"
          tabIndex={-1}
          aria-label={t('hudB.sketchPatternPath.decrease', { label: ariaLabel })}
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
  const t = useT();
  const layout = useHudLayout();
  if (layout === 'vertical') {
    return (
      <div
        role="group"
        aria-label={t('hudB.sketch.patternAxesAria')}
        style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}
      >
        {children}
      </div>
    );
  }
  return (
    <div role="group" aria-label={t('hudB.sketch.patternAxesAria')} style={gridStyle}>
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

