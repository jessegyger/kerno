import React, { useEffect, useRef, useState } from 'react';
import type { PrimitiveOperation } from '../solid/sphere';
import { useSweepStore } from '../solid/sweepSession';
import { bindDraggedInput } from './dragInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import {
  HudActions,
  HudField,
  HudSection,
  HudSegmented,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';

const OPERATIONS: { value: PrimitiveOperation; label: string }[] = [
  { value: 'new_body', label: 'New' },
  { value: 'join', label: 'Join' },
  { value: 'cut', label: 'Cut' },
  { value: 'intersect', label: 'Intersect' },
];

export function SweepHud() {
  const active = useSweepStore((s) => s.active);
  const editingId = useSweepStore((s) => s.editingId);
  const pick = useSweepStore((s) => s.pick);
  const profile = useSweepStore((s) => s.profile);
  const path = useSweepStore((s) => s.path);
  const distance = useSweepStore((s) => s.distance);
  const twist = useSweepStore((s) => s.twist);
  const taperAngle = useSweepStore((s) => s.taperAngle);
  const operation = useSweepStore((s) => s.operation);
  const error = useSweepStore((s) => s.error);
  const setPick = useSweepStore((s) => s.setPick);
  const setDistance = useSweepStore((s) => s.setDistance);
  const setTwist = useSweepStore((s) => s.setTwist);
  const setTaperAngle = useSweepStore((s) => s.setTaperAngle);
  const setOperation = useSweepStore((s) => s.setOperation);
  const commit = useSweepStore((s) => s.commit);
  const close = useSweepStore((s) => s.close);

  const distRef = useRef<HTMLInputElement>(null);
  const [hotField, setHotField] = useState<'distance' | 'twist' | 'taper' | null>(null);

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('sweep-distance', () => distRef.current);
  }, [active]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="sweep"
      title={editingId ? 'Edit Sweep' : 'Sweep'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel sweep"
      error={error}
    >
      <SweepHudBody
        pick={pick}
        profile={profile}
        path={path}
        distance={distance}
        twist={twist}
        taperAngle={taperAngle}
        operation={operation}
        hotField={hotField}
        distRef={distRef}
        setHotField={setHotField}
        setPick={setPick}
        setDistance={setDistance}
        setTwist={setTwist}
        setTaperAngle={setTaperAngle}
        setOperation={setOperation}
      />
    </ToolHudShell>
  );
}

function SweepHudBody({
  pick,
  profile,
  path,
  distance,
  twist,
  taperAngle,
  operation,
  hotField,
  distRef,
  setHotField,
  setPick,
  setDistance,
  setTwist,
  setTaperAngle,
  setOperation,
}: {
  pick: 'profile' | 'path';
  profile: { label?: string; kind: string } | null;
  path: { kind: string; itemIds?: string[]; edgeNames?: string[] } | null;
  distance: string;
  twist: string;
  taperAngle: string;
  operation: PrimitiveOperation;
  hotField: 'distance' | 'twist' | 'taper' | null;
  distRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (field: 'distance' | 'twist' | 'taper' | null) => void;
  setPick: (pick: 'profile' | 'path') => void;
  setDistance: (v: string, source?: 'type' | 'drag') => void;
  setTwist: (v: string) => void;
  setTaperAngle: (v: string) => void;
  setOperation: (op: PrimitiveOperation) => void;
}) {
  const layout = useHudLayout();
  const canCommit = Boolean(profile && path);

  const pathLabel = !path
    ? 'Select curve or edge'
    : path.kind === 'edge'
      ? (path.edgeNames?.length ?? 1) > 1
        ? `Edge Chain (${path.edgeNames!.length})`
        : 'Solid Edge'
      : (path.itemIds?.length ?? 1) > 1
        ? `Sketch Chain (${path.itemIds!.length})`
        : 'Sketch Path';

  return (
    <>
      <HudSection title="Selection">
        <HudField label="Profile">
          <HudStatusPill category="solid" active={pick === 'profile'} filled={Boolean(profile)}>
            <button
              type="button"
              onClick={() => setPick('profile')}
              style={pillBtnStyle(Boolean(profile))}
              title="Click a closed sketch region or planar face"
            >
              {profile ? (profile.label ?? 'Profile (1)') : 'Select profile'}
            </button>
          </HudStatusPill>
        </HudField>
        <HudField label="Path">
          <HudStatusPill category="solid" active={pick === 'path'} filled={Boolean(path)}>
            <button
              type="button"
              onClick={() => setPick('path')}
              style={pillBtnStyle(Boolean(path))}
              title="Click a sketch curve or solid edge"
            >
              {pathLabel}
            </button>
          </HudStatusPill>
        </HudField>
      </HudSection>

      {profile && path ? (
        <>
          <HudSection title="Options">
            <HudField label="Distance">
              <label style={adaptiveFieldBoxStyle('solid', hotField === 'distance', layout)}>
                <input
                  ref={distRef}
                  aria-label="Sweep distance ratio"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={distance}
                  onChange={(e) => setDistance(e.target.value, 'type')}
                  onFocus={() => setHotField('distance')}
                  onBlur={() => setHotField(null)}
                  placeholder="1"
                  style={adaptiveInputStyle(layout, 48, distance)}
                />
              </label>
            </HudField>
            <HudField label="Twist">
              <label style={adaptiveFieldBoxStyle('solid', hotField === 'twist', layout)}>
                <input
                  aria-label="Sweep twist angle"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={twist.replace(/°$/, '')}
                  onChange={(e) => setTwist(e.target.value)}
                  onFocus={() => setHotField('twist')}
                  onBlur={() => setHotField(null)}
                  placeholder="0"
                  style={adaptiveInputStyle(layout, 42, twist.replace(/°$/, ''))}
                />
                <span style={hudUnitStyle}>°</span>
              </label>
            </HudField>
            <HudField label="Taper">
              <label style={adaptiveFieldBoxStyle('solid', hotField === 'taper', layout)}>
                <input
                  aria-label="Sweep taper angle"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={taperAngle.replace(/°$/, '')}
                  onChange={(e) => setTaperAngle(e.target.value)}
                  onFocus={() => setHotField('taper')}
                  onBlur={() => setHotField(null)}
                  placeholder="0"
                  style={adaptiveInputStyle(layout, 42, taperAngle.replace(/°$/, ''))}
                />
                <span style={hudUnitStyle}>°</span>
              </label>
            </HudField>
          </HudSection>

          <HudSection title="Operation">
            <HudSegmented ariaLabel="Sweep operation" columns={2}>
              {OPERATIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={operation === opt.value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setOperation(opt.value)}
                  style={adaptiveModeBtnStyle('solid', operation === opt.value, layout)}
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
          style={{
            ...hudCommitBtnStyle('solid'),
            opacity: canCommit ? 1 : 0.45,
            cursor: canCommit ? 'pointer' : 'not-allowed',
          }}
          title="Create sweep (Enter)"
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

function pillBtnStyle(filled: boolean): React.CSSProperties {
  return {
    padding: '0 6px',
    border: 'none',
    background: 'transparent',
    color: filled ? cssVar('text') : cssVar('text-muted'),
    fontSize: 12,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}
