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
  HudStatusPill,
  ToolHudShell,
  useHudLayout,
} from './ToolHudShell';
import { hudCommitBtnStyle, hudModeBtnStyle } from './hudStyles';
import { cssVar } from './theme';
import { useT } from '../i18n';

export function PhysicsHud() {
  const t = useT();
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
    return idx >= 0 ? t('hudB.physics.bodyIndex', { index: idx + 1 }) : t('hudB.appearance.body');
  };

  if (!active) return null;

  return (
    <ToolHudShell
      category="analysis"
      toolId="physics"
      title={t('hudB.physics.title')}
      variant="panel"
      verticalWidth={284}
      autoHeight
      minimizedSummary={running ? t('hudB.physics.running') : t('hudB.physics.paused')}
      onSubmit={() => {
        if (mode === 'weld') {
          if (weldDraftIds.length >= 2) commitWeld();
        } else {
          toggleRunning();
        }
      }}
      onClose={close}
      closeLabel={t('hudB.physics.exit')}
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
}) {
  const t = useT();
  const layout = useHudLayout();

  let statusText: string | null = null;
  if (mode === 'weld') {
    statusText =
      weldDraftIds.length >= 2
        ? t('hudB.physics.weldReady', { count: weldDraftIds.length })
        : t('hudB.physics.weldPick', { count: weldDraftIds.length });
  } else if (mode === 'motor') {
    statusText = t('hudB.physics.motorPick');
  } else if (mode === 'floor') {
    statusText = hasCustomFloor ? t('hudB.physics.floorSet') : t('hudB.physics.floorPick');
  } else if (running && isBinding) {
    statusText = t('hudB.physics.binding', { pct: Math.round(maxStress * 100) });
  }

  const hasChips =
    pinnedBodyIds.length > 0 ||
    weldGroups.length > 0 ||
    hasCustomFloor ||
    mode === 'weld';

  return (
    <>
      {statusText ? (
        <HudStatusPill filled={mode === 'weld' || mode === 'motor' || mode === 'floor' || isBinding}>
          <span
            style={{
              padding: layout === 'vertical' ? 0 : '0 6px',
              fontSize: 11.5,
              color:
                mode === 'weld' || mode === 'motor'
                  ? '#34d399'
                  : running && isBinding
                    ? '#f87171'
                    : cssVar('text'),
              fontWeight: 600,
            }}
          >
            {statusText}
          </span>
        </HudStatusPill>
      ) : null}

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
            gap: 3,
            padding: '5px 3px',
            minWidth: 0,
            whiteSpace: 'nowrap',
            fontSize: 11,
          }}
          title={t('hudB.physics.baseTip')}
        >
          <Anchor size={11} />
          <span>{t('hudB.physics.base')}{pinnedBodyIds.length > 0 ? ` (${pinnedBodyIds.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (mode === 'weld') {
              if (weldDraftIds.length >= 2) {
                commitWeld();
              } else {
                cancelWeld();
              }
            } else {
              startWeld();
            }
          }}
          style={{
            ...hudModeBtnStyle('analysis', mode === 'weld'),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 3,
            padding: '5px 3px',
            minWidth: 0,
            whiteSpace: 'nowrap',
            fontSize: 11,
          }}
          title={t('hudB.physics.weldTip')}
        >
          <Link2 size={11} />
          <span>{t('hudB.physics.weld')}{weldGroups.length > 0 ? ` (${weldGroups.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => setMode(mode === 'motor' ? (running ? 'grab' : 'pin') : 'motor')}
          style={{
            ...hudModeBtnStyle('analysis', mode === 'motor'),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 3,
            padding: '5px 3px',
            minWidth: 0,
            whiteSpace: 'nowrap',
            fontSize: 11,
          }}
          title={t('hudB.physics.motorTip')}
        >
          <RotateCw size={11} />
          <span>{t('hudB.physics.motor')}{motors.length > 0 ? ` (${motors.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => setMode(mode === 'floor' ? (running ? 'grab' : 'pin') : 'floor')}
          style={{
            ...hudModeBtnStyle('analysis', mode === 'floor'),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 3,
            padding: '5px 3px',
            minWidth: 0,
            whiteSpace: 'nowrap',
            fontSize: 11,
          }}
          title={t('hudB.physics.floorTip')}
        >
          <ArrowDownToLine size={11} />
          <span>{hasCustomFloor ? t('hudB.physics.floorCustom') : t('hudB.physics.floor')}</span>
        </button>
      </div>

      {/* Unified chip strip for pinned bases, weld groups, custom floor, and active weld draft */}
      {hasChips ? (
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
                  ? t('hudB.physics.weldPrefix', { bodies: weldDraftIds.map((id) => bodyLabel(id)).join(' + ') })
                  : t('hudB.physics.weldTapPrompt')}
              </span>
              <button
                type="button"
                disabled={weldDraftIds.length < 2}
                onClick={startWeld}
                style={{
                  ...hudCommitBtnStyle('analysis', weldDraftIds.length < 2),
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '2px 7px',
                  fontSize: 11,
                  flexShrink: 0,
                }}
                title={t('hudB.physics.saveWeldTip')}
              >
                <Check size={11} />
                {t('hudB.physics.addSet')}
              </button>
              <button
                type="button"
                onClick={cancelWeld}
                style={{ ...clearXBtnStyle, width: 20, height: 20 }}
                title={t('hudB.physics.cancelWeld')}
                aria-label={t('hudB.physics.cancelWeld')}
              >
                <X size={11} />
              </button>
            </div>
          ) : null}
          {pinnedBodyIds.length > 0 || weldGroups.length > 0 || hasCustomFloor ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 3 }}>
              {pinnedBodyIds.map((id) => (
                <button
                  key={`pin-${id}`}
                  type="button"
                  onClick={() => togglePinnedBody(id)}
                  title={t('hudB.physics.removeBase')}
                  style={{
                    ...hudModeBtnStyle('analysis', false),
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    fontSize: 10.5,
                    padding: '2px 5px',
                    borderColor: 'rgba(56, 189, 248, 0.45)',
                    color: '#bae6fd',
                    maxWidth: '100%',
                  }}
                >
                  <Anchor size={9} />
                  <span>{bodyLabel(id)} ×</span>
                </button>
              ))}
              {weldGroups.map((grp, idx) => (
                <button
                  key={`weld-${idx}`}
                  type="button"
                  onClick={() => removeWeldGroup(idx)}
                  title={t('hudB.physics.removeWeld')}
                  style={{
                    ...hudModeBtnStyle('analysis', false),
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    fontSize: 10.5,
                    padding: '2px 5px',
                    borderColor: 'rgba(52, 211, 153, 0.5)',
                    color: '#a7f3d0',
                    maxWidth: '100%',
                  }}
                >
                  <Link2 size={9} />
                  <span>{grp.map((id) => bodyLabel(id)).join(' + ')} ×</span>
                </button>
              ))}
              {hasCustomFloor ? (
                <button
                  type="button"
                  onClick={clearBottomFace}
                  title={t('hudB.physics.resetFloorTip')}
                  aria-label={t('hudB.physics.resetFloorAria')}
                  style={{
                    ...hudModeBtnStyle('analysis', false),
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    fontSize: 10.5,
                    padding: '2px 5px',
                    borderColor: 'rgba(251, 191, 36, 0.45)',
                    color: '#fde68a',
                  }}
                >
                  <ArrowDownToLine size={9} />
                  <span>{t('hudB.physics.floorChip')}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {motors.length > 0 ? (
        <div style={{ ...sectionCardStyle, width: '100%' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {motors.map((motor) => (
              <div
                key={`motor-${motor.bodyId}`}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                  padding: '4px 6px',
                  borderRadius: 6,
                  background: 'rgba(34, 197, 94, 0.08)',
                  border: '1px solid rgba(34, 197, 94, 0.3)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <span style={{ fontSize: 11, fontWeight: 600, color: '#86efac', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {bodyLabel(motor.bodyId)}
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <button
                      type="button"
                      onClick={() => updateMotor(motor.bodyId, { reversed: !motor.reversed })}
                      title={t('hudB.physics.reverseSpinTip')}
                      style={{
                        ...hudModeBtnStyle('analysis', false),
                        fontSize: 10,
                        padding: '1px 5px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}
                    >
                      <RefreshCw size={10} />
                      {motor.reversed ? t('hudB.physics.cw') : t('hudB.physics.ccw')}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeMotor(motor.bodyId)}
                      title={t('hudB.physics.removeMotor')}
                      aria-label={t('hudB.physics.removeMotorFrom', { body: bodyLabel(motor.bodyId) })}
                      style={{ ...clearXBtnStyle, width: 20, height: 20 }}
                    >
                      <X size={11} />
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: cssVar('text-muted') }}>
                  <span style={{ minWidth: 24 }}>{t('hudB.physics.rpm')}</span>
                  <input
                    type="range"
                    aria-label={t('hudB.physics.bodyRpmAria', { body: bodyLabel(motor.bodyId) })}
                    min={motor.turbo ? 1 : 0}
                    max={motor.turbo ? 10000 : 200}
                    step={motor.turbo ? 50 : 5}
                    value={motor.rpm}
                    onChange={(e) => updateMotor(motor.bodyId, { rpm: Number(e.target.value) })}
                    style={{ flex: 1, minWidth: 0, accentColor: motor.turbo ? '#ef4444' : '#22c55e' }}
                  />
                  <span
                    style={{
                      minWidth: motor.turbo ? 36 : 26,
                      textAlign: 'right',
                      color: motor.turbo ? '#f87171' : cssVar('text'),
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {motor.rpm}
                  </span>
                  <button
                    type="button"
                    aria-label={t('hudB.physics.dynamiteAria', { body: bodyLabel(motor.bodyId) })}
                    aria-pressed={Boolean(motor.turbo)}
                    title={motor.turbo ? t('hudB.physics.dynamiteExitTip') : t('hudB.physics.dynamiteEnterTip')}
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10 }}>
                  <span style={{ color: cssVar('text-muted') }}>{t('hudB.physics.axis')}</span>
                  {(['auto', 'x', 'y', 'z'] as MotorAxisMode[]).map((ax) => (
                    <button
                      key={ax}
                      type="button"
                      onClick={() => updateMotor(motor.bodyId, { axisMode: ax })}
                      style={{
                        ...hudModeBtnStyle('analysis', motor.axisMode === ax),
                        fontSize: 9.5,
                        padding: '1px 4px',
                        textTransform: 'uppercase',
                      }}
                    >
                      {ax === 'auto' ? t('common.auto') : ax}
                    </button>
                  ))}
                  <span style={{ marginLeft: 'auto', color: cssVar('text-muted') }}>{t('hudB.physics.torque')}</span>
                  <input
                    type="range"
                    aria-label={t('hudB.physics.bodyTorqueAria', { body: bodyLabel(motor.bodyId) })}
                    min={0.3}
                    max={3.0}
                    step={0.1}
                    value={motor.torqueScale}
                    onChange={(e) => updateMotor(motor.bodyId, { torqueScale: Number(e.target.value) })}
                    style={{ width: 46, accentColor: '#22c55e' }}
                    title={t('hudB.physics.torqueScaleTip', { scale: motor.torqueScale.toFixed(1) })}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Compact single-line friction slider */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', fontSize: 11, padding: '1px 2px' }}>
        <span style={{ color: cssVar('text-muted'), minWidth: 42 }}>{t('hudB.physics.friction')}</span>
        <input
          type="range"
          aria-label={t('hudB.physics.frictionAria')}
          min={0}
          max={1}
          step={0.01}
          value={frictionOverride ?? 0.03}
          onChange={(e) => setFrictionOverride(Number(e.target.value))}
          style={{ flex: 1, minWidth: 0, accentColor: '#22c55e' }}
          title={t('hudB.physics.frictionTip')}
        />
        <span
          style={{
            minWidth: 28,
            textAlign: 'right',
            color: cssVar('text'),
            fontVariantNumeric: 'tabular-nums',
            fontSize: 10.5,
          }}
        >
          {frictionOverride === null ? t('common.auto') : frictionOverride.toFixed(2)}
        </span>
        {frictionOverride !== null ? (
          <button
            type="button"
            onClick={() => setFrictionOverride(null)}
            style={{ ...clearXBtnStyle, width: 18, height: 18 }}
            title={t('hudB.physics.restoreFrictionTip')}
            aria-label={t('hudB.physics.resetFrictionAria')}
          >
            <X size={10} />
          </button>
        ) : null}
      </div>

      {/* Combined bottom row: toggles + Stop + Play (no redundant Close button; header has ×) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 3,
          width: '100%',
          paddingTop: 5,
          borderTop: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <button
          type="button"
          onClick={() => setGravityEnabled(!gravityEnabled)}
          style={{
            ...hudModeBtnStyle('analysis', gravityEnabled),
            padding: '4px 6px',
            fontSize: 10.5,
            whiteSpace: 'nowrap',
          }}
          title={t('hudB.physics.toggleGravityTip')}
        >
          {t('hudB.physics.gravShort')}
        </button>
        <button
          type="button"
          onClick={() => setFloorEnabled(!floorEnabled)}
          style={{
            ...hudModeBtnStyle('analysis', floorEnabled),
            padding: '4px 6px',
            fontSize: 10.5,
            whiteSpace: 'nowrap',
          }}
          title={t('hudB.physics.toggleFloorTip')}
        >
          {t('hudB.physics.floor')}
        </button>
        <button
          type="button"
          onClick={() => setStressEnabled(!stressEnabled)}
          style={{
            ...hudModeBtnStyle('analysis', stressEnabled),
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: '4px 6px',
            fontSize: 10.5,
            whiteSpace: 'nowrap',
          }}
          title={t('hudB.physics.stressTip')}
        >
          <Flame size={11} />
          {t('hudB.physics.stress')}
        </button>
        <button
          type="button"
          onClick={() => setSoundEnabled(!soundEnabled)}
          aria-label={soundEnabled ? t('hudB.physics.muteSound') : t('hudB.physics.enableSound')}
          style={{
            ...hudModeBtnStyle('analysis', soundEnabled),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 26,
            height: 24,
            padding: 0,
            flexShrink: 0,
          }}
          title={t('hudB.physics.soundTip')}
        >
          {soundEnabled ? <Volume2 size={12} /> : <VolumeX size={12} />}
        </button>
        <div style={{ flex: 1, minWidth: 2 }} />
        <button
          type="button"
          onClick={onStop}
          aria-label={t('hudB.physics.stopAndResetAria')}
          title={t('hudB.physics.stopAndResetTip')}
          style={{
            ...hudModeBtnStyle('analysis', false),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 30,
            height: 26,
            padding: 0,
            flexShrink: 0,
          }}
        >
          <Square size={12} fill="currentColor" />
        </button>
        <button
          type="button"
          onClick={toggleRunning}
          aria-label={running ? t('hudB.physics.pause') : t('hudB.physics.play')}
          title={running ? t('hudB.physics.pauseSimTip') : t('hudB.physics.playSimTip')}
          style={{
            ...hudCommitBtnStyle('analysis', false),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 34,
            height: 26,
            padding: 0,
            flexShrink: 0,
          }}
        >
          {running ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
        </button>
      </div>
    </>
  );
}
