import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeftRight, ChevronDown, ClipboardCopy, ClipboardPaste, FlaskConical, Play, Settings2 } from 'lucide-react';
import { parseGcad, serializeGcad } from '../core/document/format';
import { useDocumentStore } from '../core/commands/store';
import { openGcadText } from '../core/io/fileActions';
import { VIEWPORT_TESTS } from '../testFixtures/viewportTests';
import {
  ARC_END_DEG,
  ARC_RADIUS_NARROW_PX,
  ARC_RADIUS_PX,
  ARC_START_DEG,
  menuItemOffset,
} from './cornerGearLayout';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { useToastStore } from './Toast';

type MenuAction = 'import-export' | 'settings' | 'copy';

interface RadialItem {
  id: MenuAction;
  label: string;
  icon: ReactNode;
}

/** Add items here — layout math stays N-generic. */
const MENU_ITEMS: RadialItem[] = [
  { id: 'import-export', label: 'Import / Export', icon: <ArrowLeftRight size={14} /> },
  { id: 'settings', label: 'Settings', icon: <Settings2 size={14} /> },
  { id: 'copy', label: 'Copy design', icon: <ClipboardCopy size={14} /> },
];

/** Equal chip width so edge gaps track equal angular/chord spacing. */
const CHIP_WIDTH = 132;

/**
 * Quarter-circle gear peeking from the top-right corner.
 * Hover nudges it in; click spins out a circular quick menu.
 */
export function CornerGear() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyMenuOpen, setCopyMenuOpen] = useState(false);
  const [loadingTestId, setLoadingTestId] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [hoveredItem, setHoveredItem] = useState<MenuAction | null>(null);
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 640px)').matches : false,
  );
  const openSettings = useSettingsStore((s) => s.openSettings);
  const showToast = useToastStore((s) => s.show);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!menuOpen) {
      setHoveredItem(null);
      setCopyMenuOpen(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (copyMenuOpen) {
        setCopyMenuOpen(false);
      } else {
        setMenuOpen(false);
      }
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-corner-gear-root]')) return;
      setCopyMenuOpen(false);
      setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [menuOpen, copyMenuOpen]);

  const closeAll = () => {
    setCopyMenuOpen(false);
    setMenuOpen(false);
    setHoveredItem(null);
  };

  const run = async (action: MenuAction) => {
    if (action === 'copy') {
      setCopyMenuOpen((v) => !v);
      return;
    }
    closeAll();
    if (action === 'import-export') {
      openSettings('import-export', 'export');
      return;
    }
    if (action === 'settings') {
      openSettings('general');
    }
  };

  const handleCopyJson = async () => {
    closeAll();
    try {
      const json = serializeGcad(useDocumentStore.getState().document);
      await navigator.clipboard.writeText(json);
      showToast('Copied');
    } catch {
      showToast('Copy failed');
    }
  };

  const handlePasteJson = async () => {
    closeAll();
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        showToast('Clipboard is empty');
        return;
      }
      parseGcad(text);
      await openGcadText(text);
      showToast('Loaded design from clipboard');
    } catch {
      showToast('Invalid design JSON in clipboard');
    }
  };

  const handleOpenTest = async (id: string, label: string, stepByStep: boolean) => {
    if (loadingTestId) return;
    setLoadingTestId(id);
    try {
      const test = VIEWPORT_TESTS.find((item) => item.id === id);
      if (!test) throw new Error(`Unknown test: ${id}`);
      const json = await test.load(stepByStep);
      await openGcadText(json);
      closeAll();
      showToast(stepByStep ? `Stepping: ${label}` : `Running: ${label}`);
    } catch {
      showToast('Failed to load test');
    } finally {
      setLoadingTestId(null);
    }
  };

  const n = MENU_ITEMS.length;
  const hubSize = narrow ? 56 : 64;
  const hubInset = menuOpen ? (narrow ? 34 : 40) : 0;
  const nudge = !menuOpen && hovered ? 6 : 0;
  const itemRadius = narrow ? ARC_RADIUS_NARROW_PX : ARC_RADIUS_PX;
  const discR = itemRadius + (narrow ? 28 : 32);
  const copyOffset = menuItemOffset(n - 1, n, itemRadius, ARC_START_DEG, ARC_END_DEG);

  return (
    <div
      data-corner-gear-root
      style={{
        position: 'absolute',
        top: 'var(--gcad-docked-ribbon-bottom, 0px)',
        right: 0,
        zIndex: 206,
        width: menuOpen ? discR * 2 : hubSize,
        height: menuOpen ? discR * 2 : hubSize,
        clipPath: 'inset(0 0 -100vh -100vw)',
        pointerEvents: 'none',
      }}
    >
      <style>{`
        @keyframes gcad-gear-spin-out {
          from { transform: translate(50%, -50%) rotate(0deg); }
          to { transform: translate(50%, -50%) rotate(420deg); }
        }
        @keyframes gcad-radial-pop {
          from { opacity: 0; transform: translate(50%, -50%) scale(0.55); }
          to { opacity: 1; transform: translate(50%, -50%) scale(1); }
        }
        @keyframes gcad-disc-in {
          from { opacity: 0; transform: translate(50%, -50%) scale(0.72); }
          to { opacity: 1; transform: translate(50%, -50%) scale(1); }
        }
      `}</style>

      {menuOpen && (
        <div
          aria-hidden
          style={{
            position: 'absolute',
            top: hubInset,
            right: hubInset,
            width: discR * 2,
            height: discR * 2,
            transform: 'translate(50%, -50%)',
            borderRadius: '50%',
            background: cssVar('gear-glow'),
            border: `1px solid ${cssVar('accent-border')}`,
            boxShadow: cssVar('shadow'),
            pointerEvents: 'none',
            animation: 'gcad-disc-in 280ms cubic-bezier(0.22, 1, 0.36, 1) both',
          }}
        />
      )}

      <button
        type="button"
        aria-label={menuOpen ? 'Close menu' : 'Open settings menu'}
        aria-expanded={menuOpen}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={() => setMenuOpen((v) => !v)}
        style={{
          position: 'absolute',
          top: menuOpen ? hubInset : nudge,
          right: menuOpen ? hubInset : nudge,
          width: hubSize,
          height: hubSize,
          transform: 'translate(50%, -50%)',
          margin: 0,
          padding: 0,
          border: 'none',
          background: 'transparent',
          cursor: 'pointer',
          pointerEvents: 'auto',
          overflow: 'visible',
          borderRadius: '50%',
          zIndex: 2,
          transition: 'top 260ms cubic-bezier(0.22, 1, 0.36, 1), right 260ms cubic-bezier(0.22, 1, 0.36, 1)',
          animation: menuOpen ? 'gcad-gear-spin-out 520ms cubic-bezier(0.22, 1, 0.36, 1) both' : undefined,
        }}
      >
        <svg
          width={hubSize}
          height={hubSize}
          viewBox="0 0 100 100"
          style={{
            display: 'block',
            overflow: 'visible',
            filter: 'drop-shadow(0 3px 8px rgba(0,0,0,0.45))',
          }}
        >
          <SpurGear
            cx={50}
            cy={50}
            metal={menuOpen || hovered ? cssVar('gear-metal-hot') : cssVar('gear-metal')}
            shade={menuOpen || hovered ? cssVar('gear-shade-hot') : cssVar('gear-shade')}
          />
        </svg>
      </button>

      {menuOpen &&
        MENU_ITEMS.map((item, index) => {
          const { dx, dy } = menuItemOffset(index, n, itemRadius, ARC_START_DEG, ARC_END_DEG);
          const isCopy = item.id === 'copy';
          const active = hoveredItem === item.id || (isCopy && copyMenuOpen);
          return (
            <button
              key={item.id}
              type="button"
              aria-expanded={isCopy ? copyMenuOpen : undefined}
              onClick={() => void run(item.id)}
              onMouseEnter={() => setHoveredItem(item.id)}
              onMouseLeave={() => setHoveredItem((prev) => (prev === item.id ? null : prev))}
              onFocus={() => setHoveredItem(item.id)}
              onBlur={() => setHoveredItem((prev) => (prev === item.id ? null : prev))}
              style={{
                ...radialBtnStyle(active),
                top: hubInset + dy,
                right: hubInset + dx,
                width: CHIP_WIDTH,
                zIndex: active ? 6 : 4,
                animation: `gcad-radial-pop 300ms cubic-bezier(0.22, 1, 0.36, 1) ${40 + index * 40}ms both`,
              }}
            >
              <span style={{ color: active ? cssVar('accent-text') : cssVar('accent'), display: 'inline-flex' }}>{item.icon}</span>
              <span>{item.label}</span>
              {isCopy && (
                <ChevronDown
                  size={12}
                  style={{
                    marginLeft: -2,
                    transform: copyMenuOpen ? 'rotate(180deg)' : 'none',
                    transition: 'transform 140ms ease',
                  }}
                />
              )}
            </button>
          );
        })}

      {menuOpen && copyMenuOpen && (
        <div
          role="menu"
          aria-label="Design copy and test actions"
          style={{
            position: 'absolute',
            top: hubInset + copyOffset.dy + 24,
            right: Math.max(12, hubInset + copyOffset.dx - CHIP_WIDTH / 2),
            width: 276,
            maxHeight: 'calc(100vh - 220px)',
            overflowY: 'auto',
            padding: 6,
            borderRadius: 10,
            background: cssVar('surface-raised'),
            border: `1px solid ${cssVar('border-strong')}`,
            boxShadow: cssVar('shadow'),
            pointerEvents: 'auto',
            zIndex: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleCopyJson()}
            style={dropdownBtnStyle}
          >
            <ClipboardCopy size={14} style={{ color: cssVar('accent'), flex: 'none' }} />
            <span style={{ flex: 1, textAlign: 'left' }}>Copy design JSON</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void handlePasteJson()}
            style={dropdownBtnStyle}
          >
            <ClipboardPaste size={14} style={{ color: cssVar('accent'), flex: 'none' }} />
            <span style={{ flex: 1, textAlign: 'left' }}>Load design from clipboard</span>
          </button>

          <div
            style={{
              height: 1,
              background: cssVar('divider'),
              margin: '4px 4px',
            }}
          />
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 8px 4px',
              fontSize: 10,
              fontWeight: 600,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: cssVar('text-muted'),
            }}
          >
            <FlaskConical size={11} />
            <span>Run test in viewport</span>
          </div>

          {VIEWPORT_TESTS.map((test, index) => {
            const busy = loadingTestId === test.id;
            const firstOfGroup = index === 0 || VIEWPORT_TESTS[index - 1].group !== test.group;
            return (
              <div key={test.id} style={{ display: 'flex', flexDirection: 'column' }}>
              {firstOfGroup ? (
                <div
                  style={{
                    padding: '5px 8px 2px',
                    fontSize: 10,
                    fontWeight: 600,
                    color: cssVar('text-muted'),
                  }}
                >
                  {test.group}
                </div>
              ) : null}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'stretch',
                  gap: 4,
                  borderRadius: 6,
                  padding: 2,
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={loadingTestId !== null}
                  onClick={() => void handleOpenTest(test.id, test.label, false)}
                  title={test.description}
                  style={{
                    ...dropdownBtnStyle,
                    flex: 1,
                    minWidth: 0,
                    padding: '6px 7px',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: 1,
                    opacity: busy ? 0.6 : 1,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 500 }}>
                    <Play size={11} style={{ color: cssVar('accent'), flex: 'none' }} />
                    <span>{busy ? 'Loading…' : test.label}</span>
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      color: cssVar('text-muted'),
                      lineHeight: 1.25,
                      paddingLeft: 16,
                    }}
                  >
                    {test.description}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={loadingTestId !== null}
                  onClick={() => void handleOpenTest(test.id, test.label, true)}
                  title={test.stepHint}
                  style={{
                    flex: 'none',
                    alignSelf: 'center',
                    padding: '5px 7px',
                    borderRadius: 5,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('section-bg'),
                    color: cssVar('text-secondary'),
                    fontSize: 10,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Step 1
                </button>
              </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const dropdownBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '7px 8px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 12,
  cursor: 'pointer',
};

/**
 * Solid spur gear with an empty keyed hub:
 * circular bore + rectangular keyway cutout, no solid key fill.
 */
function SpurGear({
  cx,
  cy,
  metal,
  shade,
}: {
  cx: number;
  cy: number;
  metal: string;
  shade: string;
}) {
  const teeth = 12;
  const tipR = 47;
  const pitchR = 41;
  const rootR = 35;
  const tipHalf = 0.085;
  const pitchHalf = 0.13;
  const rootHalf = 0.17;
  const pts: string[] = [];

  for (let i = 0; i < teeth; i++) {
    const mid = (i / teeth) * Math.PI * 2 - Math.PI / 2;
    const step = (Math.PI * 2) / teeth;
    const angles: Array<[number, number]> = [
      [rootR, mid - rootHalf],
      [pitchR, mid - pitchHalf],
      [tipR, mid - tipHalf],
      [tipR, mid + tipHalf],
      [pitchR, mid + pitchHalf],
      [rootR, mid + rootHalf],
      [rootR, mid + step - rootHalf],
    ];
    for (const [r, a] of angles) {
      pts.push(`${(cx + Math.cos(a) * r).toFixed(2)},${(cy + Math.sin(a) * r).toFixed(2)}`);
    }
  }

  const bore = 11.5;
  const keyW = 5.2;
  const keyDepth = 7.2;

  return (
    <g>
      <polygon points={pts.join(' ')} fill={metal} />
      <circle cx={cx} cy={cy} r={23} fill={metal} />
      <circle cx={cx} cy={cy} r={18} fill="none" stroke={shade} strokeWidth={1.1} opacity={0.28} />
      {/* Empty keyed bore: circle + keyway slot cutout (no key fill) */}
      <circle cx={cx} cy={cy} r={bore} fill={shade} />
      <rect x={cx - keyW / 2} y={cy - bore - keyDepth} width={keyW} height={keyDepth + 1.2} fill={shade} />
    </g>
  );
}

function radialBtnStyle(active: boolean): CSSProperties {
  return {
    position: 'absolute',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 36,
    padding: '0 10px',
    boxSizing: 'border-box',
    borderRadius: 999,
    border: `1px solid ${active ? cssVar('accent') : cssVar('accent-border')}`,
    background: active ? cssVar('accent') : cssVar('surface'),
    color: active ? cssVar('accent-text') : cssVar('text'),
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
    pointerEvents: 'auto',
    boxShadow: active
      ? '0 0 0 3px rgba(243, 220, 162, 0.22), 0 12px 28px rgba(0,0,0,0.5)'
      : '0 10px 24px rgba(0,0,0,0.4)',
    whiteSpace: 'nowrap',
    transform: 'translate(50%, -50%)',
    transition: 'background 110ms ease, color 110ms ease, border-color 110ms ease, box-shadow 110ms ease',
  };
}
