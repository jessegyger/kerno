import React, { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { PipePathSpec, PipeSection } from '../solid/pipe';
import type { PrimitiveOperation } from '../solid/sphere';
import { parsePipePositiveMm, usePipeStore } from '../solid/pipeSession';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { LengthUnitLabel } from './UnitLabel';

const OPERATIONS: { value: PrimitiveOperation; label: string }[] = [
  { value: 'new_body', label: 'New' },
  { value: 'join', label: 'Join' },
  { value: 'cut', label: 'Cut' },
  { value: 'intersect', label: 'Intersect' },
];

const SECTIONS: { value: PipeSection; label: string }[] = [
  { value: 'circular', label: 'Round' },
  { value: 'square', label: 'Square' },
  { value: 'triangular', label: 'Tri' },
];

function pathLabel(path: PipePathSpec | null): string {
  if (!path) return 'Select path';
  if (path.kind === 'edge') return 'Solid Edge';
  const count = path.itemIds?.length ?? path.segments.length;
  return count > 1 ? `Sketch Chain (${count})` : 'Sketch Curve';
}

export function PipeHud() {
  const active = usePipeStore((s) => s.active);
  const editingId = usePipeStore((s) => s.editingId);
  const step = usePipeStore((s) => s.step);
  const path = usePipeStore((s) => s.path);
  const sectionSize = usePipeStore((s) => s.sectionSize);
  const sectionTyped = usePipeStore((s) => s.sectionTyped);
  const distance = usePipeStore((s) => s.distance);
  const flip = usePipeStore((s) => s.flip);
  const section = usePipeStore((s) => s.section);
  const hollow = usePipeStore((s) => s.hollow);
  const wallThickness = usePipeStore((s) => s.wallThickness);
  const operation = usePipeStore((s) => s.operation);
  const error = usePipeStore((s) => s.error);
  const repickPath = usePipeStore((s) => s.repickPath);
  const setSectionSize = usePipeStore((s) => s.setSectionSize);
  const setDistance = usePipeStore((s) => s.setDistance);
  const toggleFlip = usePipeStore((s) => s.toggleFlip);
  const setSection = usePipeStore((s) => s.setSection);
  const setHollow = usePipeStore((s) => s.setHollow);
  const setWallThickness = usePipeStore((s) => s.setWallThickness);
  const setOperation = usePipeStore((s) => s.setOperation);
  const commit = usePipeStore((s) => s.commit);
  const close = usePipeStore((s) => s.close);

  const sectionRef = useRef<HTMLInputElement>(null);
  const lengthRef = useRef<HTMLInputElement>(null);
  const [hotField, setHotField] = useState<'section' | 'length' | 'wall' | null>(null);

  useEffect(() => {
    if (!active) return;
    const u1 = bindDraggedInput('pipe-section', () => sectionRef.current);
    const u2 = bindDraggedInput('pipe-length', () => lengthRef.current);
    return () => {
      u1();
      u2();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active) return;
    if (step === 'size' && !sectionTyped) {
      autoFocusSelect(sectionRef.current);
    }
  }, [active, step, sectionTyped]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="primitives"
      toolId="pipe"
      title={editingId ? 'Edit Pipe' : 'Pipe'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel pipe"
      error={error}
    >
      <PipeHudBody
        step={step}
        path={path}
        sectionSize={sectionSize}
        distance={distance}
        flip={flip}
        section={section}
        hollow={hollow}
        wallThickness={wallThickness}
        operation={operation}
        hotField={hotField}
        sectionRef={sectionRef}
        lengthRef={lengthRef}
        setHotField={setHotField}
        repickPath={repickPath}
        setSectionSize={setSectionSize}
        setDistance={setDistance}
        toggleFlip={toggleFlip}
        setSection={setSection}
        setHollow={setHollow}
        setWallThickness={setWallThickness}
        setOperation={setOperation}
      />
    </ToolHudShell>
  );
}

interface PipeHudBodyProps {
  step: 'pick-path' | 'size';
  path: PipePathSpec | null;
  sectionSize: string;
  distance: string;
  flip: boolean;
  section: PipeSection;
  hollow: boolean;
  wallThickness: string;
  operation: PrimitiveOperation;
  hotField: 'section' | 'length' | 'wall' | null;
  sectionRef: React.RefObject<HTMLInputElement | null>;
  lengthRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (field: 'section' | 'length' | 'wall' | null) => void;
  repickPath: () => void;
  setSectionSize: (value: string, source?: 'type' | 'drag') => void;
  setDistance: (value: string, source?: 'type' | 'drag') => void;
  toggleFlip: () => void;
  setSection: (section: PipeSection) => void;
  setHollow: (hollow: boolean) => void;
  setWallThickness: (value: string) => void;
  setOperation: (op: PrimitiveOperation) => void;
}

function PipeHudBody({
  step,
  path,
  sectionSize,
  distance,
  flip,
  section,
  hollow,
  wallThickness,
  operation,
  hotField,
  sectionRef,
  lengthRef,
  setHotField,
  repickPath,
  setSectionSize,
  setDistance,
  toggleFlip,
  setSection,
  setHollow,
  setWallThickness,
  setOperation,
}: PipeHudBodyProps) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const hasPath = path !== null;
  const pathActive = step === 'pick-path' || !hasPath;
  const secVal = parsePipePositiveMm(sectionSize);
  const wallVal = parsePipePositiveMm(wallThickness);
  const canCommit =
    step === 'size' &&
    hasPath &&
    secVal !== null &&
    (!hollow || (wallVal !== null && wallVal * 2 < secVal * 0.96));

  const stepsControl = (
    <HudSteps ariaLabel="Pipe selection step">
      <span
        data-step-state={hasPath ? 'done' : 'active'}
        style={hudStepSegmentStateStyle('primitives', pathActive, hasPath, false, isVertical)}
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={repickPath}
          aria-pressed={pathActive}
          aria-required={!hasPath ? true : undefined}
          title={
            hasPath
              ? 'Path selected — click to pick a different sketch curve or solid edge'
              : 'Required — Click a sketch curve or solid edge for the pipe path'
          }
          style={hudStepHitStateBtnStyle('primitives', pathActive, hasPath)}
        >
          <HudStepBadge step={1} active={pathActive} done={hasPath} />
          <span style={hudStepTextStyle}>{pathLabel(path)}</span>
        </button>
        {hasPath ? (
          <button
            type="button"
            aria-label="Clear path"
            title="Clear selected path"
            onMouseDown={(e) => e.preventDefault()}
            onClick={repickPath}
            style={clearBtnStyle}
          >
            ×
          </button>
        ) : null}
      </span>
    </HudSteps>
  );

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsControl}
        </div>
      ) : (
        stepsControl
      )}

      {step === 'size' ? (
        <>
          <HudSection title="Section">
            <HudField label="Size">
              <label style={adaptiveFieldBoxStyle('primitives', hotField === 'section', layout)}>
                <VariableOfferInput
                  ref={sectionRef}
                  aria-label="Pipe section size"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={sectionSize.replace(/mm$/i, '')}
                  onChange={(e) => setSectionSize(e.target.value, 'type')}
                  onFocus={() => setHotField('section')}
                  onBlur={() => setHotField(null)}
                  placeholder="10"
                  style={adaptiveInputStyle(layout, 48, sectionSize.replace(/mm$/i, ''))}
                />
                <LengthUnitLabel style={hudUnitStyle} />
              </label>
            </HudField>

            <HudField label="Distance">
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'length', layout)}>
                  <input
                    ref={lengthRef}
                    aria-label="Pipe distance ratio (0 to 1)"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    value={distance}
                    onChange={(e) => setDistance(e.target.value, 'type')}
                    onFocus={() => setHotField('length')}
                    onBlur={() => setHotField(null)}
                    placeholder="1"
                    style={adaptiveInputStyle(layout, 42, distance)}
                  />
                </label>
                <button
                  type="button"
                  aria-pressed={flip}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={toggleFlip}
                  style={{
                    ...adaptiveModeBtnStyle('primitives', flip, layout),
                    height: isVertical ? 30 : 26,
                    padding: '0 9px',
                    flex: '0 0 auto',
                  }}
                  title="Reverse start end of pipe"
                >
                  Flip
                </button>
              </div>
            </HudField>

            <HudSegmented connected ariaLabel="Pipe section shape">
              {SECTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={section === opt.value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setSection(opt.value)}
                  style={{
                    ...adaptiveModeBtnStyle('primitives', section === opt.value, layout),
                    height: isVertical ? 28 : 26,
                    padding: isVertical || isPhoneHorizontal ? '0 6px' : '0 8px',
                    fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </HudSegmented>

            <HudCheckbox
              checked={hollow}
              onChange={setHollow}
              label="Hollow tube"
              title="Make the pipe hollow with the specified wall thickness"
            />

            {hollow ? (
              <HudField label="Wall">
                <label style={adaptiveFieldBoxStyle('primitives', hotField === 'wall', layout)}>
                  <VariableOfferInput
                    aria-label="Pipe wall thickness"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    value={wallThickness.replace(/mm$/i, '')}
                    onChange={(e) => setWallThickness(e.target.value)}
                    onFocus={() => setHotField('wall')}
                    onBlur={() => setHotField(null)}
                    placeholder="2"
                    style={adaptiveInputStyle(layout, 44, wallThickness.replace(/mm$/i, ''))}
                  />
                  <LengthUnitLabel style={hudUnitStyle} />
                </label>
              </HudField>
            ) : null}
          </HudSection>

          <HudSection title="Operation">
            <HudSegmented connected ariaLabel="Pipe operation">
              {OPERATIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={operation === opt.value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setOperation(opt.value)}
                  style={{
                    ...adaptiveModeBtnStyle('primitives', operation === opt.value, layout),
                    height: isVertical ? 28 : 26,
                    padding: isVertical || isPhoneHorizontal ? '0 5px' : '0 8px',
                    fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </HudSegmented>
          </HudSection>
        </>
      ) : null}

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={hudCommitBtnStyle('primitives', !canCommit)}
          title={
            !hasPath
              ? 'Select a path first'
              : !canCommit
                ? 'Enter a valid section size and wall thickness'
                : 'Create pipe (Enter)'
          }
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: CSSProperties = {
  height: '100%',
  padding: '0 6px 0 2px',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  opacity: 0.7,
  font: 'inherit',
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};
