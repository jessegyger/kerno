import React, { useEffect, useRef, useState } from 'react';
import { Puzzle } from 'lucide-react';
import { sketchTools, toolFamily, type ToolFamily } from '../sketch/registry';
import { usePluginStore } from '../plugins/registry';
import { useSketchStore } from '../sketch/store';
import { ConstraintsMark, PrimitivesMark, SketchMark, SolidMark } from './marks';
import { paletteActions } from './paletteActions';
import { usePluginsWindow } from './pluginsWindowStore';
import { cssVar } from './theme';
import { useToolbarStore } from './toolbarStore';
import { effectiveToolShortcut } from './keybindings';
import { localizedToolSearchTerms, tSection, tTool, useT } from '../i18n';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

const TOOL_ALIASES: Record<string, string[]> = {
  line: ['l', 'line'],
  rectangle: ['r', 'rect', 'rectangle'],
  circle: ['c', 'circle', 'circ'],
  arc: ['a', 'arc', '3-point arc', 'threepointarc'],
  spline: ['spline', 'spl', 'curve', 'fit point spline'],
  polygon: ['polygon', 'poly', 'ngon', 'hex', 'hexagon', 'pentagon', 'octagon', 'triangle'],
  trim: ['t', 'trim', 'cut'],
  extend: ['e', 'extend'],
  sketchFillet: ['fillet', 'sketch fillet', 'round', 'corner'],
  chamfer: ['chamfer', 'bevel', 'sketch chamfer'],
  sketchMove: ['move', 'copy', 'rotate', 'translate', 'sketch move', 'm'],
  extrude: ['e', 'extrude', 'pad', 'boss'],
  pushPull: ['q', 'push', 'pull', 'press', 'press pull', 'offset', 'offset face'],
  revolve: ['v', 'revolve', 'lathe', 'spin', 'turn', 'axis', 'shaft'],
  fillet: ['f', 'fillet', 'round', 'blend'],
  chamfer3d: ['chamfer', 'bevel', 'solid chamfer'],
  combine: ['combine', 'boolean', 'union', 'join', 'cut', 'intersect', 'merge'],
  splitBody: ['split', 'split body', 'slice', 'divide', 'cut'],
  mirror3d: ['mirror', 'reflect', 'flip', 'symmetry', 'solid mirror'],
  patternRect3d: ['rectangular pattern', 'rect pattern', 'linear pattern', 'pattern', 'array', 'grid', 'solid pattern', 'repeat'],
  patternCirc3d: ['circular pattern', 'circ pattern', 'radial pattern', 'polar pattern', 'pattern', 'array', 'radial', 'solid pattern', 'repeat'],
  patternPath3d: ['pattern along path', 'path pattern', 'pattern on path', 'curve pattern', 'array along path', 'pattern', 'repeat'],
  patternPath: ['pattern along path', 'path pattern', 'sketch path pattern', 'curve pattern', 'array along path', 'pattern', 'repeat'],
  sectionAnalysis: ['section', 'section analysis', 'cutaway', 'cross section', 'slice', 'analysis', 'inspect'],
  physics: ['physics', 'simulate', 'sim', 'fit', 'clearance', 'gravity', 'wiggle', 'rattle', 'joint', 'motion', 'motor', 'rpm', 'spin', 'test'],
  measure: ['i', 'measure', 'inspect', 'distance', 'angle', 'length', 'area', 'radius', 'diameter', 'tangent'],
  offsetPlane: ['offset', 'offset plane', 'plane', 'construction', 'datum', 'construction plane'],
  planeAtAngle: ['angle', 'plane at angle', 'angled plane', 'plane', 'construction', 'datum', 'tilt'],
  midplane: ['midplane', 'mid plane', 'middle plane', 'center plane', 'bisect', 'plane', 'construction', 'datum'],
  box: ['box', 'cube', 'block', 'rectangular', 'prism', 'primitive', 'shape', 'prebaked', 'solid'],
  sphere: ['sphere', 'ball', 'orb', 'globe', 'primitive', 'shape', 'prebaked', 'solid'],
  cylinder: ['cylinder', 'tube', 'rod', 'peg', 'pin', 'primitive', 'shape', 'prebaked', 'solid'],
  torus: ['torus', 'donut', 'doughnut', 'ring', 'o-ring', 'primitive', 'shape', 'prebaked', 'solid'],
  coil: ['coil', 'spring', 'helix', 'spiral', 'screw', 'primitive', 'shape', 'prebaked', 'solid'],
  thread: ['thread', 'screw', 'tap', 'bolt', 'helix', 'fdm', 'print', 'metric', 'unc', 'unf'],
  solidText: ['text', 'solid text', '3d text', 'emboss', 'engrave', 'label', 'font'],
};

function sectionColor(section: string, toolId?: string): string {
  if (toolId === 'sectionAnalysis' || toolId === 'measure' || toolId === 'physics') {
    return cssVar('palette-analysis');
  }
  if (section === 'Tools') return cssVar('palette-analysis');
  if (section === 'Plugins') return cssVar('palette-plugins');
  if (section === 'Construction') return cssVar('palette-construction');
  if (section === 'Primitives') return cssVar('palette-primitives');
  if (section === 'Solid') return cssVar('palette-solid');
  if (section === 'Constraints') return cssVar('palette-constraints');
  return cssVar('palette-sketch');
}

function FamilyBadge({ family, color }: { family: ToolFamily; color?: string }) {
  const t = useT();
  const label =
    family === 'solid'
      ? t('palette.family.solid')
      : family === 'primitives'
        ? t('palette.family.primitives')
        : family === 'constraints'
          ? t('palette.family.constraints')
          : t('palette.family.sketch');
  const tint =
    color ??
    (family === 'solid'
      ? cssVar('palette-solid')
      : family === 'primitives'
        ? cssVar('palette-primitives')
        : family === 'constraints'
          ? cssVar('palette-constraints')
          : cssVar('palette-sketch'));
  return (
    <span
      title={label}
      aria-label={label}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 22,
        height: 22,
        borderRadius: 6,
        flex: 'none',
        color: tint,
        background: `color-mix(in srgb, ${tint} 15%, transparent)`,
        border: `1px solid color-mix(in srgb, ${tint} 36%, transparent)`,
      }}
    >
      {family === 'solid' ? (
        <SolidMark size={14} />
      ) : family === 'primitives' ? (
        <PrimitivesMark size={14} />
      ) : family === 'constraints' ? (
        <ConstraintsMark size={14} />
      ) : (
        <SketchMark size={14} />
      )}
    </span>
  );
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ isOpen, onClose }) => {
  const t = useT();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [hoveredPluginBadgeId, setHoveredPluginBadgeId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pluginRecords = usePluginStore((s) => s.records);
  const mode = useSketchStore((s) => s.mode);
  const inSketch = mode === 'sketch' || mode === 'draw' || mode === 'pick-plane' || mode === 'pick-sketch';

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(id);
  }, [isOpen]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!isOpen) return null;

  const keybindings = useToolbarStore.getState().keybindings;
  // All tools: sketch + solid + constraints. Duplicate labels are OK; family badge disambiguates.
  // App actions (dialogs and jobs) share the list and the search.
  const tools = [
    ...sketchTools()
      .filter((tool) => !tool.hidden)
      .map((tool, index) => ({
      id: tool.id,
      label: tTool(tool.id, tool.label),
      section: tSection(tool.section),
      rawSection: tool.section,
      family: toolFamily(tool) as ToolFamily | null,
      pluginId: tool.pluginId,
      customColor: tool.customColor,
      icon: tool.icon,
      shortcut: effectiveToolShortcut(tool, keybindings),
      keys: [
        ...(TOOL_ALIASES[tool.id] ?? [tool.id, tool.label.toLowerCase()]),
        ...localizedToolSearchTerms(tool.id),
      ],
      run: tool.start,
      index,
    })),
    ...paletteActions().map((action, index) => ({
      id: action.id,
      label: tTool(action.id, action.label),
      section: tSection(action.section),
      rawSection: action.section,
      family: null as ToolFamily | null,
      pluginId: undefined as string | undefined,
      customColor: undefined as string | undefined,
      icon: action.icon ?? null,
      shortcut: '',
      keys: [
        action.id,
        action.label.toLowerCase(),
        ...action.keywords.map((key) => key.toLowerCase()),
        ...localizedToolSearchTerms(action.id),
      ],
      run: action.run,
      index: 500 + index,
    })),
  ];

  const q = query.trim().toLowerCase();
  const matches = q
    ? tools
        .map((tool) => {
          const label = tool.label.toLowerCase();
          const shortcut = tool.shortcut.toLowerCase();
          let tier = 99;
          if (shortcut === q || tool.keys.includes(q) || label === q) tier = 0;
          else if (label.startsWith(q) || tool.keys.some((k) => k.startsWith(q))) tier = 1;
          else if (label.includes(q) || tool.keys.some((k) => k.includes(q))) tier = 2;
          if (tier === 99) return null;
          // Soft-rank only: current workbench family first; never hide the other families.
          const isSolid = tool.family === 'solid';
          const contextTier = inSketch ? (isSolid ? 1 : 0) : isSolid ? 0 : 1;
          return { tool, tier, contextTier };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => a.tier - b.tier || a.contextTier - b.contextTier || a.tool.index - b.tool.index)
        .map((item) => item.tool)
    : [];

  const clampedIndex = matches.length > 0 ? Math.min(activeIndex, matches.length - 1) : 0;

  const run = (idx = clampedIndex) => {
    if (matches.length === 0) return;
    matches[idx]?.run();
    onClose();
  };

  return (
    <div
      style={{
        position: 'absolute',
        top: '66.67vh',
        left: '50%',
        transform: 'translateX(-50%)',
        width: 270,
        zIndex: 208,
        background: cssVar('surface'),
        border: `1px solid ${cssVar('border')}`,
        borderRadius: 8,
        boxShadow: cssVar('shadow'),
        overflow: 'hidden',
      }}
    >
      <style>{`.gcad-palette-list::-webkit-scrollbar { display: none; }`}</style>
      <input
        ref={inputRef}
        value={query}
        placeholder={t('palette.placeholder')}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (matches.length > 0) setActiveIndex((i) => (i + 1) % matches.length);
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (matches.length > 0) setActiveIndex((i) => (i - 1 + matches.length) % matches.length);
            return;
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            run(clampedIndex);
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        style={{
          width: '100%',
          boxSizing: 'border-box',
          background: 'transparent',
          border: 'none',
          outline: 'none',
          color: cssVar('text'),
          fontSize: 13,
          padding: '9px 12px',
        }}
      />
      {matches.length > 0 && (
        <div
          className="gcad-palette-list"
          style={{
            maxHeight: 'calc(33.33vh - 64px)',
            overflowY: 'auto',
            scrollbarWidth: 'none',
          }}
        >
          {matches.map((tool, idx) => {
            const color = tool.customColor ?? sectionColor(tool.rawSection, tool.id);
            const isActive = idx === clampedIndex;
            return (
              <button
                key={tool.id}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => run(idx)}
                style={{
                  display: 'flex',
                  width: '100%',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  background: isActive ? cssVar('hover-fill') : cssVar('section-bg'),
                  border: 'none',
                  borderTop: `1px solid ${cssVar('border-muted')}`,
                  borderLeft: `3px solid ${color}`,
                  color: isActive ? cssVar('text') : cssVar('text'),
                  fontSize: 12,
                  fontWeight: isActive ? 600 : 400,
                  padding: '7px 10px 7px 9px',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', color, flex: 'none' }}>
                    {tool.icon}
                  </span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {tool.label}
                  </span>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                  {tool.shortcut ? (
                    <span style={{ color: isActive ? cssVar('text-faint') : cssVar('text-muted'), fontSize: 10 }}>
                      {tool.shortcut}
                    </span>
                  ) : null}
                  {tool.pluginId ? (() => {
                    const pRec = pluginRecords.find((r) => r.id === tool.pluginId);
                    const isInHouse = Boolean(pRec?.builtIn);
                    const badgeHot = hoveredPluginBadgeId === tool.pluginId;
                    return (
                      <span
                        role="button"
                        tabIndex={-1}
                        title={`Plugin: ${tool.label} — click to open in Plugins editor`}
                        aria-label={`Edit ${tool.label} plugin`}
                        onMouseEnter={() => setHoveredPluginBadgeId(tool.pluginId!)}
                        onMouseLeave={() => setHoveredPluginBadgeId((cur) => (cur === tool.pluginId ? null : cur))}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          setHoveredPluginBadgeId(null);
                          onClose();
                          usePluginsWindow.getState().show(tool.pluginId!);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 19,
                          height: 19,
                          borderRadius: 4,
                          background: badgeHot
                            ? `color-mix(in srgb, ${cssVar('palette-plugins')} 22%, ${cssVar('section-bg')})`
                            : cssVar('section-bg'),
                          border: badgeHot
                            ? `1px solid color-mix(in srgb, ${cssVar('palette-plugins')} 65%, transparent)`
                            : `1px solid ${cssVar('border')}`,
                          color: badgeHot || !isInHouse ? cssVar('palette-plugins') : cssVar('text-muted'),
                          opacity: badgeHot || !isInHouse ? 1 : 0.6,
                          transition: 'background 100ms ease, border-color 100ms ease, color 100ms ease, opacity 100ms ease',
                          cursor: 'pointer',
                        }}
                      >
                        <Puzzle size={11} strokeWidth={2} />
                      </span>
                    );
                  })() : null}
                  {tool.family ? <FamilyBadge family={tool.family} color={color} /> : null}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
