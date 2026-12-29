import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Pen,
  Redo2,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useT } from '../i18n';
import { cssVar } from './theme';

export type AnnotationTool = 'pen' | 'arrow';

export interface AnnotationStroke {
  tool: AnnotationTool;
  color: string;
  /** Stroke width in normalized image-diagonal units (scaled to image size on render). */
  sizePx: number;
  /** Points in image pixel coordinates [0..width, 0..height]. */
  points: Array<{ x: number; y: number }>;
}

const PRESET_COLORS: ReadonlyArray<{
  hex: string;
  labelKey:
    | 'paf.annotator.colorRed'
    | 'paf.annotator.colorYellow'
    | 'paf.annotator.colorGreen'
    | 'paf.annotator.colorBlue'
    | 'paf.annotator.colorOrange'
    | 'paf.annotator.colorWhite'
    | 'paf.annotator.colorBlack';
}> = [
  { hex: '#ef4444', labelKey: 'paf.annotator.colorRed' },
  { hex: '#facc15', labelKey: 'paf.annotator.colorYellow' },
  { hex: '#22c55e', labelKey: 'paf.annotator.colorGreen' },
  { hex: '#38bdf8', labelKey: 'paf.annotator.colorBlue' },
  { hex: '#f97316', labelKey: 'paf.annotator.colorOrange' },
  { hex: '#ffffff', labelKey: 'paf.annotator.colorWhite' },
  { hex: '#111827', labelKey: 'paf.annotator.colorBlack' },
];

const PRESET_SIZES: ReadonlyArray<{ label: string; sizePx: number }> = [
  { label: 'S', sizePx: 3 },
  { label: 'M', sizePx: 6 },
  { label: 'L', sizePx: 11 },
  { label: 'XL', sizePx: 18 },
];

export function renderStrokesToContext(
  ctx: CanvasRenderingContext2D,
  strokes: readonly AnnotationStroke[],
  imgWidth: number,
  imgHeight: number,
): void {
  // Scale stroke thickness relative to a 1200px reference dimension so markings look consistent across resolutions
  const refScale = Math.max(0.65, Math.max(imgWidth, imgHeight) / 1200);

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    const width = Math.max(1.5, stroke.sizePx * refScale);
    ctx.save();
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (stroke.tool === 'arrow') {
      const start = stroke.points[0];
      const end = stroke.points[stroke.points.length - 1];
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const len = Math.hypot(dx, dy);
      if (len < 2) {
        ctx.beginPath();
        ctx.arc(start.x, start.y, width * 0.6, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const angle = Math.atan2(dy, dx);
        const headLen = Math.min(len * 0.45, Math.max(width * 3.4, 16 * refScale));
        const headAngle = Math.PI / 6;
        // Shorten shaft slightly so it meets the arrowhead cleanly
        const shaftEndX = end.x - Math.cos(angle) * headLen * 0.65;
        const shaftEndY = end.y - Math.sin(angle) * headLen * 0.65;

        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(shaftEndX, shaftEndY);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(
          end.x - headLen * Math.cos(angle - headAngle),
          end.y - headLen * Math.sin(angle - headAngle),
        );
        ctx.lineTo(
          end.x - headLen * Math.cos(angle + headAngle),
          end.y - headLen * Math.sin(angle + headAngle),
        );
        ctx.closePath();
        ctx.fill();
      }
    } else {
      if (stroke.points.length === 1) {
        const p = stroke.points[0];
        ctx.beginPath();
        ctx.arc(p.x, p.y, width * 0.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
        for (let i = 1; i < stroke.points.length - 1; i += 1) {
          const cur = stroke.points[i];
          const next = stroke.points[i + 1];
          const midX = (cur.x + next.x) * 0.5;
          const midY = (cur.y + next.y) * 0.5;
          ctx.quadraticCurveTo(cur.x, cur.y, midX, midY);
        }
        const last = stroke.points[stroke.points.length - 1];
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}

export async function bakeAnnotatedScreenshot(
  originalDataUrl: string,
  strokes: readonly AnnotationStroke[],
): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (w <= 0 || h <= 0) {
        resolve(null);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      renderStrokesToContext(ctx, strokes, w, h);
      resolve(canvas);
    };
    img.onerror = () => resolve(null);
    img.src = originalDataUrl;
  });
}

interface ScreenshotAnnotatorModalProps {
  originalDataUrl: string;
  initialStrokes: AnnotationStroke[];
  index: number;
  total: number;
  metaLabel: string;
  onSave: (strokes: AnnotationStroke[]) => void;
  onRemove: () => void;
  onNavigate?: (delta: -1 | 1) => void;
  onClose: () => void;
}

export const ScreenshotAnnotatorModal: React.FC<ScreenshotAnnotatorModalProps> = ({
  originalDataUrl,
  initialStrokes,
  index,
  total,
  metaLabel,
  onSave,
  onRemove,
  onNavigate,
  onClose,
}) => {
  const t = useT();
  const [tool, setTool] = useState<AnnotationTool>('pen');
  const [color, setColor] = useState<string>('#ef4444');
  const [sizePx, setSizePx] = useState<number>(6);
  const [strokes, setStrokes] = useState<AnnotationStroke[]>(initialStrokes);
  const [redoStack, setRedoStack] = useState<AnnotationStroke[][]>([]);
  const [historyStack, setHistoryStack] = useState<AnnotationStroke[][]>([]);
  const [activeStroke, setActiveStroke] = useState<AnnotationStroke | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const drawingPointerIdRef = useRef<number | null>(null);
  const activeStrokeRef = useRef<AnnotationStroke | null>(null);

  // Sync when switching screenshots via Prev/Next
  useEffect(() => {
    setStrokes(initialStrokes);
    setHistoryStack([]);
    setRedoStack([]);
    setActiveStroke(null);
    activeStrokeRef.current = null;
  }, [originalDataUrl, initialStrokes]);

  // Load base image
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      imgRef.current = img;
      setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.src = originalDataUrl;
    return () => {
      cancelled = true;
    };
  }, [originalDataUrl]);

  // Redraw canvas whenever image or strokes change
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || imgSize.w <= 0 || imgSize.h <= 0) return;
    if (canvas.width !== imgSize.w || canvas.height !== imgSize.h) {
      canvas.width = imgSize.w;
      canvas.height = imgSize.h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, imgSize.w, imgSize.h);
    ctx.drawImage(img, 0, 0, imgSize.w, imgSize.h);
    renderStrokesToContext(ctx, strokes, imgSize.w, imgSize.h);
    if (activeStroke) {
      renderStrokesToContext(ctx, [activeStroke], imgSize.w, imgSize.h);
    }
  }, [imgSize, strokes, activeStroke]);

  const handleUndo = useCallback(() => {
    setHistoryStack((prevHist) => {
      if (prevHist.length === 0) return prevHist;
      const previous = prevHist[prevHist.length - 1];
      setRedoStack((prevRedo) => [...prevRedo, strokes]);
      setStrokes(previous);
      return prevHist.slice(0, -1);
    });
  }, [strokes]);

  const handleRedo = useCallback(() => {
    setRedoStack((prevRedo) => {
      if (prevRedo.length === 0) return prevRedo;
      const next = prevRedo[prevRedo.length - 1];
      setHistoryStack((prevHist) => [...prevHist, strokes]);
      setStrokes(next);
      return prevRedo.slice(0, -1);
    });
  }, [strokes]);

  const handleClear = useCallback(() => {
    if (strokes.length === 0) return;
    setHistoryStack((prev) => [...prev, strokes]);
    setRedoStack([]);
    setStrokes([]);
  }, [strokes]);

  const handleDone = useCallback(() => {
    onSave(strokes);
    onClose();
  }, [onSave, onClose, strokes]);

  // Keyboard shortcuts: Ctrl+Z / Cmd+Z undo, Ctrl+Y / Cmd+Shift+Z redo, Escape save & close, Left/Right navigate
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        e.stopPropagation();
        handleRedo();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleDone();
        return;
      }
      if (e.key === 'ArrowLeft' && onNavigate && total > 1) {
        e.preventDefault();
        e.stopPropagation();
        onSave(strokes);
        onNavigate(-1);
        return;
      }
      if (e.key === 'ArrowRight' && onNavigate && total > 1) {
        e.preventDefault();
        e.stopPropagation();
        onSave(strokes);
        onNavigate(1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleUndo, handleRedo, handleDone, onNavigate, onSave, strokes, total]);

  const toImagePoint = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas || imgSize.w <= 0 || imgSize.h <= 0) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = ((e.clientX - rect.left) / rect.width) * imgSize.w;
    const y = ((e.clientY - rect.top) / rect.height) * imgSize.h;
    return {
      x: Math.max(0, Math.min(imgSize.w, x)),
      y: Math.max(0, Math.min(imgSize.h, y)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();
    const pt = toImagePoint(e);
    if (!pt) return;
    drawingPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture not supported
    }
    const nextStroke: AnnotationStroke = {
      tool,
      color,
      sizePx,
      points: [pt],
    };
    activeStrokeRef.current = nextStroke;
    setActiveStroke(nextStroke);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drawingPointerIdRef.current !== e.pointerId) return;
    const cur = activeStrokeRef.current;
    if (!cur) return;
    const pt = toImagePoint(e);
    if (!pt) return;

    if (cur.tool === 'arrow') {
      const updated: AnnotationStroke = {
        ...cur,
        points: [cur.points[0], pt],
      };
      activeStrokeRef.current = updated;
      setActiveStroke(updated);
      return;
    }

    const last = cur.points[cur.points.length - 1];
    if (Math.hypot(pt.x - last.x, pt.y - last.y) < 1.5) return;
    const updated: AnnotationStroke = {
      ...cur,
      points: [...cur.points, pt],
    };
    activeStrokeRef.current = updated;
    setActiveStroke(updated);
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drawingPointerIdRef.current !== e.pointerId) return;
    drawingPointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setActiveStroke(null);
    if (!finished || finished.points.length === 0) return;
    setHistoryStack((prev) => [...prev, strokes]);
    setRedoStack([]);
    setStrokes((prev) => [...prev, finished]);
  };

  return (
    <div
      data-bug-report-ignore="true"
      role="dialog"
      aria-label={t('paf.annotator.dialogAria')}
      onClick={handleDone}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10050,
        background: 'rgba(10, 11, 14, 0.9)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        gap: 10,
      }}
    >
      {/* Drawing toolbar */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          justifyContent: 'center',
          padding: '7px 12px',
          borderRadius: 10,
          background: cssVar('surface-solid'),
          border: `1px solid ${cssVar('border-strong')}`,
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
        }}
      >
        {/* Tool selector: Pen / Arrow */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            onClick={() => setTool('pen')}
            title={t('paf.annotator.penTitle')}
            style={toolBtnStyle(tool === 'pen')}
          >
            <Pen size={12.5} />
            <span>{t('paf.annotator.pen')}</span>
          </button>
          <button
            type="button"
            onClick={() => setTool('arrow')}
            title={t('paf.annotator.arrowTitle')}
            style={toolBtnStyle(tool === 'arrow')}
          >
            <ArrowUpRight size={13} />
            <span>{t('paf.annotator.arrow')}</span>
          </button>
        </div>

        <span style={dividerStyle()} />

        {/* Color swatches + custom picker */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {PRESET_COLORS.map((c) => {
            const active = color.toLowerCase() === c.hex.toLowerCase();
            const label = t(c.labelKey);
            return (
              <button
                key={c.hex}
                type="button"
                onClick={() => setColor(c.hex)}
                title={label}
                aria-label={t('paf.annotator.colorAria', { label })}
                style={{
                  width: 19,
                  height: 19,
                  borderRadius: '50%',
                  background: c.hex,
                  border: active
                    ? `2px solid ${cssVar('accent')}`
                    : '1.5px solid rgba(255, 255, 255, 0.35)',
                  boxShadow: active ? `0 0 0 2px rgba(0,0,0,0.6)` : 'none',
                  cursor: 'pointer',
                  padding: 0,
                }}
              />
            );
          })}
          <label
            title={t('paf.annotator.customColor')}
            style={{
              position: 'relative',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 21,
              height: 21,
              borderRadius: '50%',
              background:
                'conic-gradient(#ef4444, #facc15, #22c55e, #38bdf8, #a855f7, #ef4444)',
              border: '1.5px solid rgba(255,255,255,0.4)',
              cursor: 'pointer',
              overflow: 'hidden',
            }}
          >
            <input
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              aria-label={t('paf.annotator.customPenColorAria')}
              style={{
                position: 'absolute',
                inset: 0,
                opacity: 0,
                cursor: 'pointer',
                width: '100%',
                height: '100%',
              }}
            />
          </label>
        </div>

        <span style={dividerStyle()} />

        {/* Size presets */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {PRESET_SIZES.map((s) => {
            const active = sizePx === s.sizePx;
            return (
              <button
                key={s.label}
                type="button"
                onClick={() => setSizePx(s.sizePx)}
                title={t('paf.annotator.sizeTitle', { label: s.label, sizePx: s.sizePx })}
                style={{
                  ...toolBtnStyle(active),
                  padding: '3px 7px',
                  minWidth: 26,
                }}
              >
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>

        <span style={dividerStyle()} />

        {/* Undo / Redo / Clear */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            disabled={historyStack.length === 0}
            onClick={handleUndo}
            title={t('paf.annotator.undoTitle')}
            aria-label={t('paf.annotator.undoAria')}
            style={iconBtnStyle(historyStack.length === 0)}
          >
            <Undo2 size={13} />
          </button>
          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            title={t('paf.annotator.redoTitle')}
            aria-label={t('paf.annotator.redoAria')}
            style={iconBtnStyle(redoStack.length === 0)}
          >
            <Redo2 size={13} />
          </button>
          <button
            type="button"
            disabled={strokes.length === 0}
            onClick={handleClear}
            title={t('paf.annotator.clearTitle')}
            style={iconBtnStyle(strokes.length === 0)}
          >
            <Trash2 size={12.5} />
            <span>{t('paf.annotator.clear')}</span>
          </button>
        </div>
      </div>

      {/* Interactive drawing canvas */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          maxWidth: '92vw',
          maxHeight: '72vh',
        }}
      >
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          style={{
            display: 'block',
            maxWidth: '92vw',
            maxHeight: '72vh',
            width: 'auto',
            height: 'auto',
            borderRadius: 10,
            border: `1px solid ${cssVar('border-strong')}`,
            boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65)',
            background: '#101114',
            cursor: 'crosshair',
            touchAction: 'none',
          }}
        />
      </div>

      {/* Bottom controls: Prev/Next, metadata, Remove, Save & Close */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          justifyContent: 'center',
        }}
      >
        {total > 1 && onNavigate ? (
          <>
            <button
              type="button"
              onClick={() => {
                onSave(strokes);
                onNavigate(-1);
              }}
              style={iconBtnStyle(false)}
            >
              <ChevronLeft size={12} />
              <span>{t('paf.annotator.prev')}</span>
            </button>
            <span style={{ fontSize: 11.5, color: '#cbd5e1', fontVariantNumeric: 'tabular-nums' }}>
              {index + 1} / {total}
            </span>
            <button
              type="button"
              onClick={() => {
                onSave(strokes);
                onNavigate(1);
              }}
              style={iconBtnStyle(false)}
            >
              <span>{t('paf.annotator.next')}</span>
              <ChevronRight size={12} />
            </button>
          </>
        ) : null}
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {metaLabel}
          {strokes.length > 0
            ? strokes.length === 1
              ? t('paf.annotator.markOne')
              : t('paf.annotator.markMany', { count: strokes.length })
            : ''}
        </span>
        <button type="button" onClick={onRemove} style={iconBtnStyle(false)}>
          <Trash2 size={12} />
          <span>{t('paf.annotator.remove')}</span>
        </button>
        <button
          type="button"
          onClick={handleDone}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '6px 12px',
            borderRadius: 7,
            border: `1px solid ${cssVar('accent')}`,
            background: cssVar('accent'),
            color: cssVar('accent-text'),
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          {strokes.length > 0 ? <Check size={12.5} /> : <X size={12} />}
          <span>{strokes.length > 0 ? t('paf.annotator.saveAndClose') : t('common.close')}</span>
        </button>
      </div>
    </div>
  );
};

function toolBtnStyle(active: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    padding: '4px 8px',
    borderRadius: 6,
    border: `1px solid ${active ? cssVar('accent') : cssVar('border-strong')}`,
    background: active ? cssVar('accent') : cssVar('surface-raised'),
    color: active ? cssVar('accent-text') : cssVar('text'),
    fontSize: 11,
    fontWeight: active ? 700 : 500,
    cursor: 'pointer',
    fontFamily: 'inherit',
  };
}

function iconBtnStyle(disabled: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    padding: '5px 8px',
    borderRadius: 6,
    border: `1px solid ${cssVar('border-strong')}`,
    background: cssVar('surface-solid'),
    color: cssVar('text'),
    fontSize: 11,
    fontWeight: 500,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.45 : 1,
    fontFamily: 'inherit',
  };
}

function dividerStyle(): React.CSSProperties {
  return {
    width: 1,
    height: 18,
    background: cssVar('border-strong'),
    flexShrink: 0,
  };
}
