import {
  Activity,
  Anchor,
  ArrowDownToLine,
  ArrowUpDown,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Target,
  X,
} from 'lucide-react';
import {
  STRESS_MATERIALS,
  STRESS_MATERIAL_BY_ID,
  type StressMaterialId,
} from '../analysis/stressMaterials';
import {
  useStressAnalysisStore,
  type PrintOrientationPreset,
  type StressLoadDirMode,
} from '../analysis/stressSession';
import type { StressVerdict } from '../analysis/stressSolver';
import { HudActions, HudStatusPill, ToolHudShell, useHudLayout } from './ToolHudShell';
import { hudCancelBtnStyle, hudCommitBtnStyle, hudModeBtnStyle } from './hudStyles';
import { cssVar } from './theme';

const cardStyle = {
  display: 'flex',
  flexDirection: 'column' as const,
  gap: 5,
  padding: '6px 8px',
  borderRadius: 7,
  background: 'rgba(255,255,255,0.03)',
  border: '1px solid rgba(255,255,255,0.07)',
};

const clearBtnStyle = {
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

const VERDICT_META: Record<StressVerdict, { label: string; color: string; bg: string; border: string }> = {
  pass: {
    label: 'PASS — Safe',
    color: '#4ade80',
    bg: 'rgba(34, 197, 94, 0.14)',
    border: 'rgba(34, 197, 94, 0.45)',
  },
  marginal: {
    label: 'MARGINAL — Close to Yield',
    color: '#facc15',
    bg: 'rgba(234, 179, 8, 0.14)',
    border: 'rgba(234, 179, 8, 0.45)',
  },
  delaminate: {
    label: 'FAIL — Layer Delamination',
    color: '#fb7185',
    bg: 'rgba(244, 63, 94, 0.18)',
    border: 'rgba(244, 63, 94, 0.55)',
  },
  snap: {
    label: 'FAIL — Will Snap / Yield',
    color: '#f87171',
    bg: 'rgba(239, 68, 68, 0.18)',
    border: 'rgba(239, 68, 68, 0.55)',
  },
};

export function StressAnalysisHud() {
  const active = useStressAnalysisStore((s) => s.active);
  const error = useStressAnalysisStore((s) => s.error);
  const fixedFaces = useStressAnalysisStore((s) => s.fixedFaces);
  const loadFaces = useStressAnalysisStore((s) => s.loadFaces);
  const solving = useStressAnalysisStore((s) => s.solving);
  const runSolve = useStressAnalysisStore((s) => s.runSolve);
  const close = useStressAnalysisStore((s) => s.close);

  if (!active) return null;

  return (
    <ToolHudShell
      category="analysis"
      toolId="stressAnalysis"
      title="Stress & Snap-Fit"
      onSubmit={() => {
        if (fixedFaces.length > 0 && loadFaces.length > 0 && !solving) runSolve();
      }}
      onClose={close}
      closeLabel="Exit Stress Test"
      error={error}
    >
      <StressAnalysisHudBody />
    </ToolHudShell>
  );
}

function StressAnalysisHudBody() {
  const layout = useHudLayout();
  const mode = useStressAnalysisStore((s) => s.mode);
  const fixedFaces = useStressAnalysisStore((s) => s.fixedFaces);
  const loadFaces = useStressAnalysisStore((s) => s.loadFaces);
  const materialId = useStressAnalysisStore((s) => s.materialId);
  const orientationPreset = useStressAnalysisStore((s) => s.orientationPreset);
  const loadType = useStressAnalysisStore((s) => s.loadType);
  const deflectionMm = useStressAnalysisStore((s) => s.deflectionMm);
  const forceN = useStressAnalysisStore((s) => s.forceN);
  const loadDirMode = useStressAnalysisStore((s) => s.loadDirMode);
  const animating = useStressAnalysisStore((s) => s.animating);
  const deformScale = useStressAnalysisStore((s) => s.deformScale);
  const solving = useStressAnalysisStore((s) => s.solving);
  const progress = useStressAnalysisStore((s) => s.progress);
  const result = useStressAnalysisStore((s) => s.result);

  const setMode = useStressAnalysisStore((s) => s.setMode);
  const clearFixedFaces = useStressAnalysisStore((s) => s.clearFixedFaces);
  const clearLoadFaces = useStressAnalysisStore((s) => s.clearLoadFaces);
  const setMaterialId = useStressAnalysisStore((s) => s.setMaterialId);
  const setOrientationPreset = useStressAnalysisStore((s) => s.setOrientationPreset);
  const setLoadType = useStressAnalysisStore((s) => s.setLoadType);
  const setDeflectionMm = useStressAnalysisStore((s) => s.setDeflectionMm);
  const setForceN = useStressAnalysisStore((s) => s.setForceN);
  const setLoadDirMode = useStressAnalysisStore((s) => s.setLoadDirMode);
  const toggleLoadFlipped = useStressAnalysisStore((s) => s.toggleLoadFlipped);
  const setAnimating = useStressAnalysisStore((s) => s.setAnimating);
  const setDeformScale = useStressAnalysisStore((s) => s.setDeformScale);
  const clearResult = useStressAnalysisStore((s) => s.clearResult);
  const runSolve = useStressAnalysisStore((s) => s.runSolve);
  const close = useStressAnalysisStore((s) => s.close);

  const mat = STRESS_MATERIAL_BY_ID[materialId];
  const canRun = fixedFaces.length > 0 && loadFaces.length > 0 && !solving;

  let statusText: string;
  if (solving) {
    statusText = `Solving 3D FEA… ${Math.round(progress * 100)}%`;
  } else if (result) {
    statusText = `Solved ${result.voxelCount.toLocaleString()} elements in ${result.solveMs} ms`;
  } else if (mode === 'buildPlate') {
    statusText = 'Click a flat face that sits on the 3D print bed';
  } else if (fixedFaces.length === 0) {
    statusText = '1. Click Fixed / Anchor face(s) on your part';
  } else if (loadFaces.length === 0) {
    statusText = '2. Click Snap-Fit / Push face(s) to bend';
  } else {
    statusText = 'Ready — hit Run Stress Test (or Enter)';
  }

  return (
    <>
      <HudStatusPill filled={Boolean(result) || solving}>
        <span
          style={{
            padding: layout === 'vertical' ? 0 : '0 6px',
            fontSize: 12,
            color: solving ? '#38bdf8' : cssVar('text'),
          }}
        >
          {statusText}
        </span>
      </HudStatusPill>

      {/* 1. Material & 3D-Print Layer Direction */}
      <div style={cardStyle}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: cssVar('text-muted') }}>
          <span>Material</span>
          <select
            aria-label="Stress material"
            value={materialId}
            onChange={(e) => setMaterialId(e.target.value as StressMaterialId)}
            style={{
              height: 28,
              borderRadius: 6,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('input-bg'),
              color: cssVar('text'),
              fontSize: 12,
              padding: '0 6px',
            }}
          >
            {STRESS_MATERIALS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <div style={{ fontSize: 10.5, color: cssVar('text-muted'), lineHeight: 1.35 }}>
          {mat.is3dPrinted
            ? `XY ${mat.yieldXYMpa} MPa · Z-Layer ${mat.yieldZMpa} MPa · Flex ${(mat.maxStrainXY * 100).toFixed(1)}%`
            : `Isotropic · Yield ${mat.yieldXYMpa} MPa · E ${(mat.eXYMpa / 1000).toFixed(0)} GPa`}
        </div>
        {mat.is3dPrinted ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10.5, color: cssVar('text-muted') }}>
              <Layers size={11} />
              Layers:
            </span>
            {([
              ['z', 'Flat Z'],
              ['x', 'Side X'],
              ['y', 'Side Y'],
            ] as [Extract<PrintOrientationPreset, 'z' | 'x' | 'y'>, string][]).map(([preset, label]) => (
              <button
                key={preset}
                type="button"
                onClick={() => setOrientationPreset(preset)}
                style={{
                  ...hudModeBtnStyle('analysis', orientationPreset === preset),
                  fontSize: 10.5,
                  padding: '2px 6px',
                }}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setMode(mode === 'buildPlate' ? 'fixed' : 'buildPlate')}
              style={{
                ...hudModeBtnStyle('analysis', mode === 'buildPlate' || orientationPreset === 'custom'),
                fontSize: 10.5,
                padding: '2px 6px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
              }}
              title="Pick the face that rests flat on your 3D printer build plate"
            >
              <ArrowDownToLine size={10} />
              Bed Face
            </button>
          </div>
        ) : null}
      </div>

      {/* 2. Face Picks (Fixed Anchor + Snap/Push Face) */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <button
            type="button"
            onClick={() => {
              if (result) clearResult();
              setMode('fixed');
            }}
            style={{
              ...hudModeBtnStyle('analysis', !result && mode === 'fixed'),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              flex: 1,
              justifyContent: 'center',
              borderColor: fixedFaces.length > 0 ? 'rgba(56, 189, 248, 0.45)' : undefined,
            }}
            title="Pick face(s) held fixed (e.g. clip base or housing wall)"
          >
            <Anchor size={12} />
            Fixed Faces {fixedFaces.length > 0 ? `(${fixedFaces.length})` : ''}
          </button>
          {fixedFaces.length > 0 ? (
            <button type="button" onClick={clearFixedFaces} style={clearBtnStyle} title="Clear fixed faces" aria-label="Clear fixed faces">
              <X size={12} />
            </button>
          ) : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <button
            type="button"
            onClick={() => {
              if (result) clearResult();
              setMode('load');
            }}
            style={{
              ...hudModeBtnStyle('analysis', !result && mode === 'load'),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              flex: 1,
              justifyContent: 'center',
              borderColor: loadFaces.length > 0 ? 'rgba(245, 158, 11, 0.5)' : undefined,
            }}
            title="Pick face(s) being pushed or deflected (e.g. snap-fit hook)"
          >
            <Target size={12} />
            Snap / Push Faces {loadFaces.length > 0 ? `(${loadFaces.length})` : ''}
          </button>
          {loadFaces.length > 0 ? (
            <button type="button" onClick={clearLoadFaces} style={clearBtnStyle} title="Clear load faces" aria-label="Clear load faces">
              <X size={12} />
            </button>
          ) : null}
        </div>
      </div>

      {/* 3. Deflection / Force Load Controls */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            onClick={() => setLoadType('deflection')}
            style={{ ...hudModeBtnStyle('analysis', loadType === 'deflection'), flex: 1, fontSize: 11 }}
          >
            Snap Deflection (mm)
          </button>
          <button
            type="button"
            onClick={() => setLoadType('force')}
            style={{ ...hudModeBtnStyle('analysis', loadType === 'force'), flex: 1, fontSize: 11 }}
          >
            Push Force (N)
          </button>
        </div>
        {loadType === 'deflection' ? (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: cssVar('text-muted') }}>
            <span style={{ minWidth: 38 }}>Flex</span>
            <input
              type="range"
              aria-label="Snap deflection mm"
              min={0.1}
              max={6.0}
              step={0.1}
              value={Math.min(6, deflectionMm)}
              onChange={(e) => setDeflectionMm(Number(e.target.value))}
              style={{ flex: 1, accentColor: '#f59e0b' }}
            />
            <input
              type="number"
              aria-label="Snap deflection value"
              min={0.05}
              max={50}
              step={0.1}
              value={deflectionMm}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (Number.isFinite(v)) setDeflectionMm(v);
              }}
              style={{
                width: 52,
                height: 24,
                borderRadius: 5,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('input-bg'),
                color: cssVar('text'),
                fontSize: 11.5,
                padding: '0 4px',
                textAlign: 'right',
              }}
            />
            <span>mm</span>
          </label>
        ) : (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: cssVar('text-muted') }}>
            <span style={{ minWidth: 38 }}>Force</span>
            <input
              type="range"
              aria-label="Push force N"
              min={1}
              max={150}
              step={1}
              value={Math.min(150, forceN)}
              onChange={(e) => setForceN(Number(e.target.value))}
              style={{ flex: 1, accentColor: '#f59e0b' }}
            />
            <input
              type="number"
              aria-label="Push force value"
              min={0.1}
              max={5000}
              step={1}
              value={forceN}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                if (Number.isFinite(v)) setForceN(v);
              }}
              style={{
                width: 52,
                height: 24,
                borderRadius: 5,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('input-bg'),
                color: cssVar('text'),
                fontSize: 11.5,
                padding: '0 4px',
                textAlign: 'right',
              }}
            />
            <span>N</span>
          </label>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5 }}>
          <span style={{ color: cssVar('text-muted') }}>Dir</span>
          {(['normal', 'x', 'y', 'z'] as StressLoadDirMode[]).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setLoadDirMode(d)}
              style={{
                ...hudModeBtnStyle('analysis', loadDirMode === d),
                fontSize: 10,
                padding: '1px 6px',
                textTransform: 'uppercase',
              }}
            >
              {d === 'normal' ? 'Auto' : d}
            </button>
          ))}
          <button
            type="button"
            onClick={toggleLoadFlipped}
            style={{
              ...hudModeBtnStyle('analysis', false),
              marginLeft: 'auto',
              fontSize: 10,
              padding: '1px 6px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
            }}
            title="Flip push/pull direction"
          >
            <ArrowUpDown size={10} />
            Flip
          </button>
        </div>
      </div>

      {/* 4. Result Verdict & Live Flex Controls */}
      {result ? (
        <div
          style={{
            ...cardStyle,
            borderColor: VERDICT_META[result.verdict].border,
            background: VERDICT_META[result.verdict].bg,
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: VERDICT_META[result.verdict].color }}>
              {VERDICT_META[result.verdict].label}
            </span>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: cssVar('text'), fontVariantNumeric: 'tabular-nums' }}>
              SF {result.safetyFactor >= 10 ? result.safetyFactor.toFixed(0) : result.safetyFactor.toFixed(2)}×
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '3px 8px', fontSize: 11 }}>
            <span style={{ color: cssVar('text-muted') }}>
              Peak Stress: <strong style={{ color: cssVar('text') }}>{result.maxVonMisesMpa.toFixed(1)} MPa</strong>
            </span>
            <span style={{ color: cssVar('text-muted') }}>
              {loadType === 'deflection' ? 'Snap Force: ' : 'Max Flex: '}
              <strong style={{ color: cssVar('text') }}>
                {loadType === 'deflection'
                  ? `${result.reactionForceN.toFixed(1)} N`
                  : `${result.maxDeflectionMm.toFixed(2)} mm`}
              </strong>
            </span>
            {mat.is3dPrinted ? (
              <span style={{ color: cssVar('text-muted') }}>
                Z-Layer Peel: <strong style={{ color: cssVar('text') }}>{result.maxZPeelMpa.toFixed(1)} MPa</strong>
              </span>
            ) : null}
            <span style={{ color: cssVar('text-muted') }}>
              Limit: <strong style={{ color: cssVar('text') }}>{result.dominantMode === 'layer' ? 'Z-Layers' : 'XY Yield'}</strong>
            </span>
          </div>
          <div style={{ fontSize: 11, lineHeight: 1.35, color: cssVar('text') }}>{result.recommendation}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div
              style={{
                height: 6,
                borderRadius: 3,
                background: 'linear-gradient(90deg, #1d4ed8 0%, #06b6d4 25%, #22c55e 50%, #f59e0b 75%, #ef4444 100%)',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: cssVar('text-muted') }}>
              <span>0% Safe</span>
              <span>50%</span>
              <span>100% Break</span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              onClick={() => setAnimating(!animating)}
              style={{
                ...hudModeBtnStyle('analysis', animating),
                fontSize: 10.5,
                padding: '2px 7px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
              }}
            >
              {animating ? <Pause size={10} /> : <Play size={10} />}
              {animating ? 'Pause Flex' : 'Animate Flex'}
            </button>
            <span style={{ marginLeft: 'auto', fontSize: 10, color: cssVar('text-muted') }}>Scale</span>
            {[1, 2, 5].map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => setDeformScale(sc)}
                style={{
                  ...hudModeBtnStyle('analysis', deformScale === sc),
                  fontSize: 10,
                  padding: '1px 5px',
                }}
              >
                {sc}×
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <HudActions>
        <button type="button" onClick={close} style={{ ...hudCancelBtnStyle, marginRight: 'auto' }}>
          Close
        </button>
        {result ? (
          <button
            type="button"
            onClick={clearResult}
            style={{
              ...hudModeBtnStyle('analysis', false),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
            title="Return to face picking"
          >
            <RotateCcw size={12} />
            Edit
          </button>
        ) : null}
        <button
          type="button"
          disabled={!canRun}
          onClick={runSolve}
          style={{
            ...hudCommitBtnStyle('analysis', !canRun),
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          <Activity size={13} />
          {solving ? 'Solving…' : result ? 'Re-Run' : 'Run Stress Test'}
        </button>
      </HudActions>
    </>
  );
}
