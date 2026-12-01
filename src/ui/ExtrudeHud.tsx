import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { regionKeysOf, useSelectionStore } from '../session/selection';
import { useExtrudeStore } from '../solid/session';
import { ExtrudeOperation, ExtrudeSpan } from '../solid/span';
import { bindDraggedInput, autoFocusSelect } from './dragInput';
import {
  HudActions,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';

/**
 * Extrude bar, from tellme3d.
 * Join, Cut, or New body. 1 Side, Symmetric, or 2 Sides.
 * The distance is signed: negative goes opposite the plane normal.
 */
export function ExtrudeHud() {
  const active = useExtrudeStore((s) => s.active);
  const distance = useExtrudeStore((s) => s.distance);
  const distanceTyped = useExtrudeStore((s) => s.distanceTyped);
  const distance2 = useExtrudeStore((s) => s.distance2);
  const span = useExtrudeStore((s) => s.span);
  const operation = useExtrudeStore((s) => s.operation);
  const error = useExtrudeStore((s) => s.error);
  const setDistance = useExtrudeStore((s) => s.setDistance);
  const setDistance2 = useExtrudeStore((s) => s.setDistance2);
  const setSpan = useExtrudeStore((s) => s.setSpan);
  const setOperation = useExtrudeStore((s) => s.setOperation);
  const flip = useExtrudeStore((s) => s.flip);
  const commit = useExtrudeStore((s) => s.commit);
  const close = useExtrudeStore((s) => s.close);
  const selected = useSelectionStore((s) => regionKeysOf(s.items).length);
  const face = useExtrudeStore((s) => s.face);
  const distanceRef = useRef<HTMLInputElement>(null);
  const distance2Ref = useRef<HTMLInputElement>(null);
  const [distanceHot, setDistanceHot] = useState(false);
  const [distance2Hot, setDistance2Hot] = useState(false);
  const pendingFocus = useExtrudeStore((s) => s.pendingFocus);
  const hasBody = useDocumentStore((s) =>
    s.document.features.some(
      (feature) =>
        feature.type === 'solid.box' ||
        feature.type === 'solid.extrude' ||
        feature.type === 'solid.revolve' ||
        feature.type === 'solid.loft' ||
        feature.type === 'solid.import',
    ),
  );

  useEffect(() => {
    if (!active) return;
    const releaseDistance = bindDraggedInput('extrude-distance', () => distanceRef.current);
    const releaseOpposite = bindDraggedInput('extrude-distance-2', () => distance2Ref.current);
    return () => {
      releaseDistance();
      releaseOpposite();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active || distanceTyped || pendingFocus === 2) return;
    if (distance2Ref.current && document.activeElement === distance2Ref.current) return;
    autoFocusSelect(distanceRef.current);
  }, [active, distance, distanceTyped, pendingFocus]);

  useLayoutEffect(() => {
    if (!active || span !== 'two' || pendingFocus !== 2) return;
    autoFocusSelect(distance2Ref.current);
    useExtrudeStore.setState({ pendingFocus: null });
  }, [active, span, pendingFocus]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="extrude"
      title="Extrude"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel extrude"
      error={error}
    >
      <ExtrudeHudBody
        distance={distance}
        distance2={distance2}
        distanceHot={distanceHot}
        distance2Hot={distance2Hot}
        distanceRef={distanceRef}
        distance2Ref={distance2Ref}
        setDistanceHot={setDistanceHot}
        setDistance2Hot={setDistance2Hot}
        setDistance={setDistance}
        setDistance2={setDistance2}
        flip={flip}
        operation={operation}
        setOperation={setOperation}
        span={span}
        setSpan={setSpan}
        hasBody={hasBody}
        disabled={selected === 0 && !face}
      />
    </ToolHudShell>
  );
}

function ExtrudeHudBody({
  distance,
  distance2,
  distanceHot,
  distance2Hot,
  distanceRef,
  distance2Ref,
  setDistanceHot,
  setDistance2Hot,
  setDistance,
  setDistance2,
  flip,
  operation,
  setOperation,
  span,
  setSpan,
  hasBody,
  disabled,
}: {
  distance: string;
  distance2: string;
  distanceHot: boolean;
  distance2Hot: boolean;
  distanceRef: React.RefObject<HTMLInputElement | null>;
  distance2Ref: React.RefObject<HTMLInputElement | null>;
  setDistanceHot: (hot: boolean) => void;
  setDistance2Hot: (hot: boolean) => void;
  setDistance: (value: string, source: 'type' | 'drag') => void;
  setDistance2: (value: string) => void;
  flip: () => void;
  operation: ExtrudeOperation;
  setOperation: (op: ExtrudeOperation) => void;
  span: ExtrudeSpan;
  setSpan: (span: ExtrudeSpan) => void;
  hasBody: boolean;
  disabled: boolean;
}) {
  const layout = useHudLayout();
  return (
    <>
      <HudField label="Distance" hideLabelInHorizontal>
        <HudPair>
          <label style={adaptiveFieldBoxStyle('solid', distanceHot, layout)}>
            <VariableOfferInput
              ref={distanceRef}
              value={distance}
              placeholder="0"
              aria-label="Extrude distance in millimeters"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setDistanceHot(true)}
              onBlur={() => setDistanceHot(false)}
              onChange={(event) => setDistance(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 56, distance)}
            />
            <span style={unitStyle}>mm</span>
          </label>
          <button
            type="button"
            onClick={flip}
            onMouseDown={(e) => e.preventDefault()}
            style={hudModeBtnStyle('solid', false)}
            title="Flip direction"
          >
            Flip
          </button>
        </HudPair>
      </HudField>

      {span === 'two' ? (
        <HudField label="Dist 2" hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', distance2Hot, layout)}>
            <VariableOfferInput
              ref={distance2Ref}
              value={distance2}
              aria-label="Opposite side extrude distance in millimeters"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setDistance2Hot(true)}
              onBlur={() => setDistance2Hot(false)}
              onChange={(event) => setDistance2(event.target.value)}
              style={adaptiveInputStyle(layout, 56, distance2)}
            />
            <span style={unitStyle}>mm</span>
          </label>
        </HudField>
      ) : null}

      <HudSection title="Operation" divided={false}>
        <HudSegmented ariaLabel="Extrude mode">
          {([
            ['join', 'Join'],
            ['cut', 'Cut'],
            ['new', 'New body'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={operation === id}
              disabled={id === 'cut' && !hasBody}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOperation(id as ExtrudeOperation)}
              style={adaptiveModeBtnStyle('solid', operation === id, layout)}
            >
              {label}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudSection title="Direction" divided={false}>
        <HudSegmented ariaLabel="Extrude direction">
          {([
            ['one', '1 Side'],
            ['symmetric', 'Symmetric'],
            ['two', '2 Sides'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={span === id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setSpan(id as ExtrudeSpan)}
              style={adaptiveModeBtnStyle('solid', span === id, layout)}
            >
              {label}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudActions>
        <button type="submit" style={commitBtn} disabled={disabled}>
          Extrude
        </button>
      </HudActions>
    </>
  );
}

const unitStyle: React.CSSProperties = hudUnitStyle;

const commitBtn: React.CSSProperties = hudCommitBtnStyle('solid');
