import {
  Anchor,
  ArrowDownToLine,
  Check,
  Flame,
  Link2,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import {
  usePhysicsStore,
  type MotorAxisMode,
  type PhysicsInteractMode,
  type PhysicsMotorSpec,
} from '../physics/physicsSession';
import {
  HudActions,
  HudStatusPill,
  ToolHudShell,
  useHudLayout,
} from './ToolHudShell';
import { hudCancelBtnStyle, hudCommitBtnStyle, hudModeBtnStyle } from './hudStyles';
import { cssVar } from './theme';

export function PhysicsHud() {
  const active = usePhysicsStore((s) => s.active);
  const running = usePhysicsStore((s) => s.running);
  const mode = usePhysicsStore((s) => s.mode);
  const pinnedBodyIds = usePhysicsStore((s) => s.pinnedBodyIds);
  const weldGroups = usePhysicsStore((s) => s.weldGroups);
  const weldDraftIds = usePhysicsStore((s) => s.weldDraftIds);
  const motors = usePhysicsStore((s) => s.motors);
  const gravityEnabled = usePhysicsStore((s) => s.gravityEnabled);
  const floorEnabled = usePhysicsStore((s) => s.floorEnabled);
  const floorPlane = usePhysicsStore((s) => s.floorPlane);
  const soundEnabled = usePhysicsStore((s) => s.soundEnabled);
  const stressEnabled = usePhysicsStore((s) => s.stressEnabled);
  const frictionOverride = usePhysicsStore((s) => s.frictionOverride);
  const isBinding = usePhysicsStore((s) => s.isBinding);
  const maxStress = usePhysicsStore((s) => s.maxStress);
  const error = usePhysicsStore((s) => s.error);

  const toggleRunning = usePhysicsStore((s) => s.toggleRunning);
  const setRunning = usePhysicsStore((s) => s.setRunning);
  const setMode = usePhysicsStore((s) => s.setMode);
  const togglePinnedBody = usePhysicsStore((s) => s.togglePinnedBody);
  const clearPinnedBodies = usePhysicsStore((s) => s.clearPinnedBodies);
  const startWeld = usePhysicsStore((s) => s.startWeld);
  const commitWeld = usePhysicsStore((s) => s.commitWeld);
  const cancelWeld = usePhysicsStore((s) => s.cancelWeld);
  const removeWeldGroup = usePhysicsStore((s) => s.removeWeldGroup);
  const updateMotor = usePhysicsStore((s) => s.updateMotor);
  const removeMotor = usePhysicsStore((s) => s.removeMotor);
  const clearBottomFace = usePhysicsStore((s) => s.clearBottomFace);
  const setGravityEnabled = usePhysicsStore((s) => s.setGravityEnabled);
  const setFloorEnabled = usePhysicsStore((s) => s.setFloorEnabled);
  const setSoundEnabled = usePhysicsStore((s) => s.setSoundEnabled);
  const setStressEnabled = usePhysicsStore((s) => s.setStressEnabled);
  const setFrictionOverride = usePhysicsStore((s) => s.setFrictionOverride);
  const requestReset = usePhysicsStore((s) => s.requestReset);
  const close = usePhysicsStore((s) => s.close);

  const bodies = useDocumentStore((s) => s.document.bodies);
  const solids = useKernelStore((s) => s.solids);
  const bodyLabel = (id: string): string => {
    const named = bodies[id]?.name?.trim();
    if (named) return named;
    const idx = solids.findIndex((s) => s.bodyId === id);
    return idx >= 0 ? `Body${idx + 1}` : 'Body';
  };

  if (!active) return null;

  return (
    <ToolHudShell
      category="analysis"
      toolId="physics"
      title="Simulate"
      forceVertical
      verticalWidth={284}
      autoHeight
      onSubmit={() => {
        if (mode === 'weld') {
          if (weldDraftIds.length >= 2) commitWeld();
        } else {
          toggleRunning();
        }
      }}
      onClose={close}
      closeLabel="Exit Simulate"
      error={error}
    >
      <PhysicsHudBody
        running={running}
        mode={mode}
        pinnedBodyIds={pinnedBodyIds}
        weldGroups={weldGroups}
        weldDraftIds={weldDraftIds}
        motors={motors}
        bodyLabel={bodyLabel}
        gravityEnabled={gravityEnabled}
        floorEnabled={floorEnabled}
        hasCustomFloor={Boolean(floorPlane)}
        soundEnabled={soundEnabled}
        stressEnabled={stressEnabled}
        frictionOverride={frictionOverride}
        isBinding={isBinding}
        maxStress={maxStress}
        toggleRunning={toggleRunning}
        onStop={() => {
          setRunning(false);
          requestReset();
        }}
        setMode={setMode}
        togglePinnedBody={togglePinnedBody}
        clearPinnedBodies={clearPinnedBodies}
        startWeld={startWeld}
        commitWeld={commitWeld}
        cancelWeld={cancelWeld}
        removeWeldGroup={removeWeldGroup}
        updateMotor={updateMotor}
        removeMotor={removeMotor}
        clearBottomFace={clearBottomFace}
        setGravityEnabled={setGravityEnabled}
        setFloorEnabled={setFloorEnabled}
        setSoundEnabled={setSoundEnabled}
        setStressEnabled={setStressEnabled}
        setFrictionOverride={setFrictionOverride}
        onClose={close}
      />
    </ToolHudShell>
  );
}

const sectionCardStyle = {
  display: 'flex',
  flexDirection: 'column' as const,
  gap: 3,
  padding: '4px 6px',
  borderRadius: 7,
  background: 'rgba(255,255,255,0.03)',
  border: '1px solid rgba(255,255,255,0.07)',
};

const clearXBtnStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 24,
  height: 24,
  borderRadius: 5,
  border: '1px solid rgba(255,255,255,0.12)',
  background: 'rgba(255,255,255,0.04)',
  color: cssVar('text-muted'),
  cursor: 'pointer',
  padding: 0,
  flexShrink: 0,
};

function PhysicsHudBody({
  running,
  mode,
  pinnedBodyIds,
  weldGroups,
  weldDraftIds,
  motors,
  bodyLabel,
  gravityEnabled,
  floorEnabled,
  hasCustomFloor,
  soundEnabled,
  stressEnabled,
  frictionOverride,
  isBinding,
  maxStress,
  toggleRunning,
  onStop,
  setMode,
  togglePinnedBody,
  clearPinnedBodies,
  startWeld,
  commitWeld,
  cancelWeld,
  removeWeldGroup,
  updateMotor,
  removeMotor,
  clearBottomFace,
  setGravityEnabled,
  setFloorEnabled,
  setSoundEnabled,
  setStressEnabled,
  setFrictionOverride,
  onClose,
}: {
  running: boolean;
  mode: PhysicsInteractMode;
  pinnedBodyIds: string[];
  weldGroups: string[][];
  weldDraftIds: string[];
  motors: PhysicsMotorSpec[];
  bodyLabel: (id: string) => string;
  gravityEnabled: boolean;
  floorEnabled: boolean;
  hasCustomFloor: boolean;
  soundEnabled: boolean;
  stressEnabled: boolean;
  frictionOverride: number | null;
  isBinding: boolean;
  maxStress: number;
  toggleRunning: () => void;
  onStop: () => void;
  setMode: (mode: PhysicsInteractMode) => void;
  togglePinnedBody: (id: string) => void;
  clearPinnedBodies: () => void;
  startWeld: () => void;
  commitWeld: () => void;
  cancelWeld: () => void;
  removeWeldGroup: (index: number) => void;
  updateMotor: (
    bodyId: string,
    patch: Partial<Pick<PhysicsMotorSpec, 'rpm' | 'reversed' | 'torqueScale' | 'axisMode' | 'turbo'>>,
  ) => void;
  removeMotor: (bodyId: string) => void;
  clearBottomFace: () => void;
  setGravityEnabled: (enabled: boolean) => void;
  setFloorEnabled: (enabled: boolean) => void;
  setSoundEnabled: (enabled: boolean) => void;
  setStressEnabled: (enabled: boolean) => void;
  setFrictionOverride: (friction: number | null) => void;
  onClose: () => void;
}) {
  const layout = useHudLayout();

  let statusText: string;
  if (mode === 'weld') {
    statusText =
      weldDraftIds.length >= 2
        ? `${weldDraftIds.length} picked · hit OK`
        : `Tap 2+ bodies to weld (${weldDraftIds.length})`;
  } else if (mode === 'motor') {
    statusText = 'Tap body to add motor';
  } else if (mode === 'floor') {
    statusText = hasCustomFloor ? 'Floor set · tap face' : 'Tap planar floor face';
  } else if (running && mode === 'grab') {
    statusText = isBinding
      ? `Binding (${Math.round(maxStress * 100)}%)`
      : 'Drag parts to test';
  } else {
    statusText =
      pinnedBodyIds.length > 0 ? 'Tap base or Play' : 'Tap base, then Play';
  }

  return (
    <>
      <HudStatusPill filled={running || pinnedBodyIds.length > 0 || weldDraftIds.length > 0}>
        <span
          style={{
            padding: layout === 'vertical' ? 0 : '0 6px',
            fontSize: 12,
            color:
              mode === 'weld' || mode === 'motor'
                ? '#34d399'
                : running && isBinding
                  ? '#f87171'
                  : cssVar('text'),
            fontWeight: mode === 'weld' || mode === 'motor' || (running && isBinding) ? 600 : 400,
          }}
        >
          {statusText}
        </span>
      </HudStatusPill>

      <div
        style={{
          width: '100%',
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: 4,
        }}
      >
        <button
          type="button"
          onClick={() => setMode(mode === 'pin' && running ? 'grab' : 'pin')}
          style={{
            ...hudModeBtnStyle('analysis', mode === 'pin'),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            padding: '5px 4px',
            minWidth: 0,
            whiteSpace: 'nowrap',
            fontSize: 11.5,
          }}
          title="Click bodies in the viewport to pin/unpin as stationary base"
        >
          <Anchor size={12} />
          <span>Base{pinnedBodyIds.length > 0 ? ` (${pinnedBodyIds.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => (mode === 'weld' ? cancelWeld() : startWeld())}
          style={{
            ...hudModeBtnStyle('analysis', mode === 'weld'),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            padding: '5px 4px',
            minWidth: 0,
            whiteSpace: 'nowrap',
            fontSize: 11.5,
          }}
          title="Lock 2 or more bodies rigidly together in the simulation"
        >
          <Link2 size={12} />
          <span>Weld{weldGroups.length > 0 ? ` (${weldGroups.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => setMode(mode === 'motor' ? (running ? 'grab' : 'pin') : 'motor')}
          style={{
            ...hudModeBtnStyle('analysis', mode === 'motor'),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            padding: '5px 4px',
            minWidth: 0,
            whiteSpace: 'nowrap',
            fontSize: 11.5,
          }}
          title="Click a gear or rotating part to attach a live RPM spin motor"
        >
          <RotateCw size={12} />
          <span>Motor{motors.length > 0 ? ` (${motors.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => setMode(mode === 'floor' ? (running ? 'grab' : 'pin') : 'floor')}
          style={{
            ...hudModeBtnStyle('analysis', mode === 'floor'),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            padding: '5px 4px',
            minWidth: 0,
            whiteSpace: 'nowrap',
            fontSize: 11.5,
          }}
          title="Pick a planar bottom face to orient gravity and floor"
        >
          <ArrowDownToLine size={12} />
          <span>{hasCustomFloor ? 'Floor*' : 'Floor'}</span>
        </button>
      </div>

      {/* Dynamic selection details sit below the fixed row so buttons never jump */}
      {pinnedBodyIds.length > 0 ? (
        <div style={{ ...sectionCardStyle, width: '100%' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 10.5, color: cssVar('text-muted'), marginRight: 2 }}>Base:</span>
            {pinnedBodyIds.map((id) => (
              <button
                key={`pin-${id}`}
                type="button"
                onClick={() => togglePinnedBody(id)}
                title="Click to remove from Base"
                style={{
                  ...hudModeBtnStyle('analysis', false),
                  fontSize: 11,
                  padding: '2px 6px',
                  borderColor: 'rgba(56, 189, 248, 0.45)',
                  color: '#bae6fd',
                }}
              >
                {bodyLabel(id)} ×
              </button>
            ))}
            <button
              type="button"
              onClick={clearPinnedBodies}
              style={{ ...clearXBtnStyle, width: 20, height: 20, marginLeft: 'auto' }}
              title="Clear all pinned bases"
              aria-label="Clear all pinned bases"
            >
              <X size={11} />
            </button>
          </div>
        </div>
      ) : null}

      {mode === 'weld' || weldGroups.length > 0 ? (
        <div style={{ ...sectionCardStyle, width: '100%' }}>
          {mode === 'weld' ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 11,
                  color: '#6ee7b7',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {weldDraftIds.length > 0
                  ? `Weld: ${weldDraftIds.map((id) => bodyLabel(id)).join(' + ')}`
                  : 'Tap 2+ bodies to weld'}
              </span>
              <button
                type="button"
                disabled={weldDraftIds.length < 2}
                onClick={commitWeld}
                style={{
                  ...hudCommitBtnStyle('analysis', weldDraftIds.length < 2),
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '3px 8px',
                  flexShrink: 0,
                }}
                title="Confirm weld"
              >
                <Check size={12} />
                OK
              </button>
              <button
                type="button"
                onClick={cancelWeld}
                style={{ ...clearXBtnStyle, width: 22, height: 22 }}
                title="Cancel weld"
                aria-label="Cancel weld"
              >
                <X size={12} />
              </button>
            </div>
          ) : null}
          {weldGroups.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {weldGroups.map((grp, idx) => (
                <button
                  key={`weld-${idx}`}
                  type="button"
                  onClick={() => removeWeldGroup(idx)}
                  title="Click to unweld"
                  style={{
                    ...hudModeBtnStyle('analysis', false),
                    fontSize: 11,
                    padding: '2px 6px',
                    borderColor: 'rgba(52, 211, 153, 0.5)',
                    color: '#a7f3d0',
                  }}
                >
                  {grp.map((id) => bodyLabel(id)).join(' + ')} ×
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {motors.length > 0 ? (
        <div style={{ ...sectionCardStyle, width: '100%' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {motors.map((motor) => (
              <div
                key={`motor-${motor.bodyId}`}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  padding: '4px 6px',
                  borderRadius: 6,
                  background: 'rgba(34, 197, 94, 0.08)',
                  border: '1px solid rgba(34, 197, 94, 0.3)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: '#86efac', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {bodyLabel(motor.bodyId)}
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <button
                      type="button"
                      onClick={() => updateMotor(motor.bodyId, { reversed: !motor.reversed })}
                      title="Reverse spin direction"
                      style={{
                        ...hudModeBtnStyle('analysis', false),
                        fontSize: 10.5,
                        padding: '1px 6px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}
                    >
                      <RefreshCw size={10} />
                      {motor.reversed ? 'CW' : 'CCW'}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeMotor(motor.bodyId)}
                      title="Remove motor"
                      aria-label={`Remove motor from ${bodyLabel(motor.bodyId)}`}
                      style={{ ...clearXBtnStyle, width: 20, height: 20 }}
                    >
                      <X size={11} />
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: cssVar('text-muted') }}>
                  <span style={{ minWidth: 26 }}>RPM</span>
                  <input
                    type="range"
                    aria-label={`${bodyLabel(motor.bodyId)} RPM`}
                    min={motor.turbo ? 1 : 0}
                    max={motor.turbo ? 10000 : 200}
                    step={motor.turbo ? 50 : 5}
                    value={motor.rpm}
                    onChange={(e) => updateMotor(motor.bodyId, { rpm: Number(e.target.value) })}
                    style={{ flex: 1, minWidth: 0, accentColor: motor.turbo ? '#ef4444' : '#22c55e' }}
                  />
                  <span
                    style={{
                      minWidth: motor.turbo ? 38 : 28,
                      textAlign: 'right',
                      color: motor.turbo ? '#f87171' : cssVar('text'),
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {motor.rpm}
                  </span>
                  <button
                    type="button"
                    aria-label={`Dynamite RPM mode for ${bodyLabel(motor.bodyId)}`}
                    aria-pressed={Boolean(motor.turbo)}
                    title={motor.turbo ? 'Exit dynamite mode (back to 0–200 RPM)' : 'Dynamite mode: unlock 1–10,000 RPM'}
                    onClick={() => {
                      const nextTurbo = !motor.turbo;
                      if (nextTurbo) {
                        updateMotor(motor.bodyId, { turbo: true, rpm: Math.max(1, motor.rpm) });
                      } else {
                        updateMotor(motor.bodyId, { turbo: false, rpm: Math.min(200, motor.rpm) });
                      }
                    }}
                    style={{
                      ...clearXBtnStyle,
                      width: 22,
                      height: 20,
                      fontSize: 12,
                      lineHeight: 1,
                      borderColor: motor.turbo ? 'rgba(239,68,68,0.65)' : 'rgba(255,255,255,0.12)',
                      background: motor.turbo ? 'rgba(239,68,68,0.22)' : 'rgba(255,255,255,0.04)',
                    }}
                  >
                    🧨
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5 }}>
                  <span style={{ color: cssVar('text-muted') }}>Axis</span>
                  {(['auto', 'x', 'y', 'z'] as MotorAxisMode[]).map((ax) => (
                    <button
                      key={ax}
                      type="button"
                      onClick={() => updateMotor(motor.bodyId, { axisMode: ax })}
                      style={{
                        ...hudModeBtnStyle('analysis', motor.axisMode === ax),
                        fontSize: 10,
                        padding: '1px 5px',
                        textTransform: 'uppercase',
                      }}
                    >
                      {ax}
                    </button>
                  ))}
                  <span style={{ marginLeft: 'auto', color: cssVar('text-muted') }}>Torque</span>
                  <input
                    type="range"
                    aria-label={`${bodyLabel(motor.bodyId)} torque`}
                    min={0.3}
                    max={3.0}
                    step={0.1}
                    value={motor.torqueScale}
                    onChange={(e) => updateMotor(motor.bodyId, { torqueScale: Number(e.target.value) })}
                    style={{ width: 48, accentColor: '#22c55e' }}
                    title={`Torque ${motor.torqueScale.toFixed(1)}×`}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {hasCustomFloor ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', fontSize: 11, color: cssVar('text-muted') }}>
          <span>Custom floor plane active</span>
          <button
            type="button"
            onClick={clearBottomFace}
            style={{ ...clearXBtnStyle, width: 20, height: 20, marginLeft: 'auto' }}
            title="Reset gravity & floor to default"
            aria-label="Reset bottom face"
          >
            <X size={11} />
          </button>
        </div>
      ) : null}

      {/* 4. Friction override (0.00 = frictionless sliding for threads & gears) */}
      <div style={{ ...sectionCardStyle, width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
          <span style={{ color: cssVar('text-muted'), minWidth: 44 }}>Friction</span>
          <input
            type="range"
            aria-label="Part friction"
            min={0}
            max={1}
            step={0.01}
            value={frictionOverride ?? 0.03}
            onChange={(e) => setFrictionOverride(Number(e.target.value))}
            style={{ flex: 1, accentColor: '#22c55e' }}
            title="Override part-on-part friction (0.00 = frictionless)"
          />
          <span
            style={{
              minWidth: 32,
              textAlign: 'right',
              color: cssVar('text'),
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {frictionOverride === null ? 'Auto' : frictionOverride.toFixed(2)}
          </span>
          {frictionOverride !== null ? (
            <button
              type="button"
              onClick={() => setFrictionOverride(null)}
              style={{ ...clearXBtnStyle, width: 20, height: 20 }}
              title="Restore per-material friction"
              aria-label="Reset friction to material default"
            >
              <X size={11} />
            </button>
          ) : null}
        </div>
      </div>

      {/* 5. Options row cleanly at the bottom */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', width: '100%', paddingTop: 2 }}>
        <button
          type="button"
          onClick={() => setGravityEnabled(!gravityEnabled)}
          style={hudModeBtnStyle('analysis', gravityEnabled)}
          title="Toggle gravity"
        >
          Gravity
        </button>
        <button
          type="button"
          onClick={() => setFloorEnabled(!floorEnabled)}
          style={hudModeBtnStyle('analysis', floorEnabled)}
          title="Toggle floor collider"
        >
          Floor
        </button>
        <button
          type="button"
          onClick={() => setStressEnabled(!stressEnabled)}
          style={{
            ...hudModeBtnStyle('analysis', stressEnabled),
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
          }}
          title="Highlight rubbing & overlap zones in red"
        >
          <Flame size={12} />
          Stress
        </button>
        <button
          type="button"
          onClick={() => setSoundEnabled(!soundEnabled)}
          style={{
            ...hudModeBtnStyle('analysis', soundEnabled),
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
          }}
          title="Smooth slide & impact sound"
        >
          {soundEnabled ? <Volume2 size={12} /> : <VolumeX size={12} />}
          Sound
        </button>
      </div>

      <HudActions>
        <button
          type="button"
          onClick={onClose}
          style={{ ...hudCancelBtnStyle, marginRight: 'auto' }}
          title="Exit Simulate and return all bodies to CAD"
        >
          Close
        </button>
        <button
          type="button"
          onClick={onStop}
          aria-label="Stop and reset"
          title="Stop and reset all bodies to their CAD positions"
          style={{
            ...hudModeBtnStyle('analysis', false),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 34,
            height: 30,
            padding: 0,
          }}
        >
          <Square size={13} fill="currentColor" />
        </button>
        <button
          type="button"
          onClick={toggleRunning}
          aria-label={running ? 'Pause' : 'Play'}
          title={running ? 'Pause simulation' : 'Play simulation'}
          style={{
            ...hudCommitBtnStyle('analysis', false),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 38,
            height: 30,
            padding: 0,
          }}
        >
          {running ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
        </button>
      </HudActions>
    </>
  );
}
