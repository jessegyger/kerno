import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeftRight, Bug, Download, Settings2 } from 'lucide-react';
import { exportGcadFile } from '../core/io/fileActions';
import { useBugReportStore } from './bugReportStore';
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
import { useT, type I18nKey } from '../i18n';

type MenuAction = 'import-export' | 'settings' | 'save-krno' | 'report-bug';

interface RadialItem {
  id: MenuAction;
  labelKey: I18nKey;
  icon: ReactNode;
}

/** Add items here — layout math stays N-generic. */
const MENU_ITEMS: RadialItem[] = [
  { id: 'import-export', labelKey: 'gear.importExport', icon: <ArrowLeftRight size={14} /> },
  { id: 'settings', labelKey: 'gear.settings', icon: <Settings2 size={14} /> },
  { id: 'save-krno', labelKey: 'gear.saveKrno', icon: <Download size={14} /> },
  { id: 'report-bug', labelKey: 'gear.reportBug', icon: <Bug size={14} /> },
];

/** Equal chip width so edge gaps track equal angular/chord spacing. */
const CHIP_WIDTH = 132;

/**
 * Quarter-circle gear peeking from the top-right corner.
 * Hover nudges it in; click spins out a circular quick menu.
 */
export function CornerGear() {
  const t = useT();
  const [menuOpen, setMenuOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [hoveredItem, setHoveredItem] = useState<MenuAction | null>(null);
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 640px)').matches : false,
  );
  const openSettings = useSettingsStore((s) => s.openSettings);
  const openBugReport = useBugReportStore((s) => s.openBugReport);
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
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setMenuOpen(false);
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-corner-gear-root]')) return;
      setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [menuOpen]);

  const closeAll = () => {
    setMenuOpen(false);
    setHoveredItem(null);
  };

  const run = async (action: MenuAction) => {
    closeAll();
    if (action === 'import-export') {
      openSettings('import-export', 'export');
      return;
    }
    if (action === 'settings') {
      openSettings('general');
      return;
    }
    if (action === 'report-bug') {
      openBugReport();
      return;
    }
    if (action === 'save-krno') {
      try {
        await exportGcadFile();
        showToast(t('gear.savedKrno'));
      } catch {
        showToast(t('gear.saveFailed'));
      }
    }
  };

  const n = MENU_ITEMS.length;
  const hubSize = narrow ? 56 : 64;
  const hubInset = menuOpen ? (narrow ? 34 : 40) : 0;
  const nudge = !menuOpen && hovered ? 6 : 0;
  const itemRadius = narrow ? ARC_RADIUS_NARROW_PX : ARC_RADIUS_PX;
  const discR = itemRadius + (narrow ? 28 : 32);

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
          const active = hoveredItem === item.id;
          return (
            <button
              key={item.id}
              type="button"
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
              <span>{t(item.labelKey)}</span>
            </button>
          );
        })}
    </div>
  );
}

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
