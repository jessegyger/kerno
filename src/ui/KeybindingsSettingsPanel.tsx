import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  AlertTriangle,
  Command,
  Hand,
  Home,
  Maximize2,
  Mouse,
  PenTool,
  Plus,
  Redo2,
  Repeat,
  RotateCcw,
  RotateCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Undo2,
  X,
  ZoomIn,
} from 'lucide-react';
import { sketchSections } from '../sketch/registry';
import { tSection, tTool, useLocale, useT } from '../i18n';
import { cssVar } from './theme';
import { useToolbarStore } from './toolbarStore';
import {
  FUSION_360_KEYBINDINGS,
  SYSTEM_KEYBINDING_ACTIONS,
  effectiveSystemBindings,
  effectiveToolBindings,
  formatBindingLabel,
  isPenSideBinding,
  isPointerBinding,
  shortcutFromKeyboardEvent,
  shortcutFromPointerEvent,
  type SystemActionId,
} from './keybindings';
import { initialPenBarrelState, stepPenBarrel } from './penBarrel';

interface BindableRow {
  id: string;
  label: string;
  section: string;
  icon: ReactNode;
  defaults: string[];
  hint?: string;
}

interface RecordingTarget {
  actionId: string;
  label: string;
  /** Index in currentBindings to replace, or null to append a new binding. */
  replaceIndex: number | null;
  currentBindings: string[];
}

function systemActionIcon(id: SystemActionId): ReactNode {
  switch (id) {
    case 'nav.orbit':
      return <RotateCw size={15} />;
    case 'nav.pan':
      return <Hand size={15} />;
    case 'nav.zoom':
      return <ZoomIn size={15} />;
    case 'nav.fitView':
      return <Maximize2 size={15} />;
    case 'nav.homeView':
      return <Home size={15} />;
    case 'edit.undo':
      return <Undo2 size={15} />;
    case 'edit.redo':
      return <Redo2 size={15} />;
    case 'edit.repeat':
      return <Repeat size={15} />;
    case 'edit.delete':
      return <Trash2 size={15} />;
    case 'edit.save':
      return <Save size={15} />;
    case 'ui.commandPalette':
      return <Command size={15} />;
  }
}

export function KeybindingsSettingsPanel() {
  const t = useT();
  const locale = useLocale();
  const keybindings = useToolbarStore((s) => s.keybindings);
  const setKeybindings = useToolbarStore((s) => s.setKeybindings);
  const addKeybinding = useToolbarStore((s) => s.addKeybinding);
  const removeKeybinding = useToolbarStore((s) => s.removeKeybinding);
  const resetKeybinding = useToolbarStore((s) => s.resetKeybinding);
  const resetAllKeybindings = useToolbarStore((s) => s.resetAllKeybindings);
  const applyKeybindingsPreset = useToolbarStore((s) => s.applyKeybindingsPreset);

  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState<RecordingTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const allSections = useMemo(() => {
    const navLabel = t('settings.kb.section.navigation');
    const editLabel = t('settings.kb.section.edit');
    const navRows: BindableRow[] = SYSTEM_KEYBINDING_ACTIONS.filter((a) => a.section === 'Navigation').map((a) => ({
      id: a.id,
      label: a.label,
      section: navLabel,
      icon: systemActionIcon(a.id),
      defaults: [...a.defaults],
      hint: a.hint,
    }));
    const editRows: BindableRow[] = SYSTEM_KEYBINDING_ACTIONS.filter((a) => a.section === 'Edit').map((a) => ({
      id: a.id,
      label: a.label,
      section: editLabel,
      icon: systemActionIcon(a.id),
      defaults: [...a.defaults],
      hint: a.hint,
    }));
    const toolSecs = sketchSections().map((sec) => {
      const secName = tSection(sec.section === 'Draw' ? 'Sketch' : sec.section);
      return {
        section: secName,
        rows: sec.tools.map<BindableRow>((tool) => ({
          id: tool.id,
          label: tTool(tool.id, tool.label),
          section: secName,
          icon: tool.icon,
          defaults: effectiveToolBindings(tool, {}),
        })),
      };
    });
    return [
      { section: navLabel, rows: navRows },
      { section: editLabel, rows: editRows },
      ...toolSecs,
    ];
  }, [locale, t]);

  const bindingsForRow = useCallback(
    (row: BindableRow): string[] => {
      if (SYSTEM_KEYBINDING_ACTIONS.some((a) => a.id === row.id)) {
        return effectiveSystemBindings(row.id as SystemActionId, keybindings);
      }
      return Object.prototype.hasOwnProperty.call(keybindings, row.id)
        ? effectiveToolBindings({ id: row.id, shortcut: undefined }, keybindings)
        : row.defaults;
    },
    [keybindings],
  );

  const commitCapturedBinding = useCallback(
    (target: RecordingTarget, captured: string) => {
      if (target.replaceIndex !== null) {
        const next = target.currentBindings.slice();
        next[target.replaceIndex] = captured;
        setKeybindings(target.actionId, next);
      } else {
        addKeybinding(target.actionId, captured, target.currentBindings);
      }
      setRecording(null);
      setNotice(t('chrB.kb.notice.bound', { label: target.label, binding: formatBindingLabel(captured) }));
    },
    [addKeybinding, setKeybindings, t],
  );

  // Capture the next keyboard key/chord, extra mouse button, or Samsung S Pen side button
  useEffect(() => {
    if (!recording) return;
    let barrel = initialPenBarrelState;

    const isRecorderControl = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('[data-kb-recorder-control]'));

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecording(null);
        return;
      }
      const next = shortcutFromKeyboardEvent(e);
      if (!next) return;
      commitCapturedBinding(recording, next);
    };

    const onPointer = (event: Event) => {
      if (isRecorderControl(event.target)) return;
      const pointer = event as Partial<PointerEvent>;

      if (pointer.pointerType === 'pen') {
        const step = stepPenBarrel(barrel, {
          type: event.type,
          pointerType: pointer.pointerType,
          button: pointer.button,
          buttons: pointer.buttons,
          pressure: pointer.pressure,
        });
        barrel = step.state;
        const directToken = shortcutFromPointerEvent({
          pointerType: pointer.pointerType,
          button: pointer.button,
          buttons: pointer.buttons,
          pressure: pointer.pressure,
          ctrlKey: pointer.ctrlKey,
          metaKey: pointer.metaKey,
          altKey: pointer.altKey,
          shiftKey: pointer.shiftKey,
        });
        if (step.open || (event.type === 'pointerdown' && directToken)) {
          event.preventDefault();
          event.stopPropagation();
          commitCapturedBinding(recording, directToken ?? 'Pen:Side');
          return;
        }
        if (step.consume) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      if (event.type === 'pointerdown' || event.type === 'auxclick' || event.type === 'contextmenu') {
        const token = shortcutFromPointerEvent({
          pointerType: pointer.pointerType ?? 'mouse',
          button: pointer.button,
          buttons: pointer.buttons,
          pressure: pointer.pressure,
          ctrlKey: pointer.ctrlKey,
          metaKey: pointer.metaKey,
          altKey: pointer.altKey,
          shiftKey: pointer.shiftKey,
        });
        if (!token) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.type === 'pointerdown') {
          commitCapturedBinding(recording, token);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('pointermove', onPointer, true);
    window.addEventListener('pointerup', onPointer, true);
    window.addEventListener('pointercancel', onPointer, true);
    window.addEventListener('contextmenu', onPointer, true);
    window.addEventListener('auxclick', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('pointermove', onPointer, true);
      window.removeEventListener('pointerup', onPointer, true);
      window.removeEventListener('pointercancel', onPointer, true);
      window.removeEventListener('contextmenu', onPointer, true);
      window.removeEventListener('auxclick', onPointer, true);
    };
  }, [recording, commitCapturedBinding]);

  // Track which bindings are claimed by explicit user overrides vs defaults so overriding
  // e.g. `Pen:Side` on Orbit cleanly shadows Command Palette's default without false conflict noise.
  const { overriddenBindings, conflictBindings } = useMemo(() => {
    const overrideCounts = new Map<string, number>();
    const defaultCounts = new Map<string, number>();
    for (const sec of allSections) {
      for (const row of sec.rows) {
        const isOverridden = Object.prototype.hasOwnProperty.call(keybindings, row.id);
        const bindings = bindingsForRow(row);
        const targetMap = isOverridden ? overrideCounts : defaultCounts;
        for (const b of bindings) {
          targetMap.set(b, (targetMap.get(b) ?? 0) + 1);
        }
      }
    }
    const overridden = new Set<string>(overrideCounts.keys());
    const conflicts = new Set<string>();
    for (const [b, c] of overrideCounts.entries()) {
      if (c > 1) conflicts.add(b);
    }
    for (const [b, c] of defaultCounts.entries()) {
      if (c > 1 && !overridden.has(b)) conflicts.add(b);
    }
    return { overriddenBindings: overridden, conflictBindings: conflicts };
  }, [allSections, keybindings, bindingsForRow]);

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allSections;
    return allSections
      .map((sec) => ({
        ...sec,
        rows: sec.rows.filter((row) => {
          const bindings = bindingsForRow(row);
          const bindingMatch = bindings.some(
            (b) => b.toLowerCase().includes(q) || formatBindingLabel(b).toLowerCase().includes(q),
          );
          return (
            row.label.toLowerCase().includes(q) ||
            row.id.toLowerCase().includes(q) ||
            sec.section.toLowerCase().includes(q) ||
            (row.hint?.toLowerCase().includes(q) ?? false) ||
            bindingMatch
          );
        }),
      }))
      .filter((sec) => sec.rows.length > 0);
  }, [allSections, query, bindingsForRow]);

  const overrideCount = Object.keys(keybindings).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top toolbar */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <div style={cardTitleStyle}>{t('settings.kb.title')}</div>
            <div style={cardSubStyle}>
              {t('settings.kb.sub')}
            </div>
          </div>
          <div style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 8, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => {
                applyKeybindingsPreset(FUSION_360_KEYBINDINGS);
                setNotice(t('chrB.kb.notice.appliedFusion'));
              }}
              style={secondaryBtnStyle}
            >
              <Sparkles size={13} />
              <span>{t('settings.kb.fusionDefaults')}</span>
            </button>
            <button
              type="button"
              disabled={overrideCount === 0}
              onClick={() => {
                resetAllKeybindings();
                setNotice(t('chrB.kb.notice.resetAll'));
              }}
              style={{
                ...secondaryBtnStyle,
                opacity: overrideCount > 0 ? 1 : 0.45,
                cursor: overrideCount > 0 ? 'pointer' : 'not-allowed',
              }}
            >
              <RotateCcw size={13} />
              <span>{t('settings.kb.resetAll')}</span>
            </button>
          </div>
        </div>

        {/* Search input */}
        <div style={{ position: 'relative', marginTop: 12 }}>
          <Search
            size={14}
            style={{
              position: 'absolute',
              left: 10,
              top: '50%',
              transform: 'translateY(-50%)',
              color: cssVar('text-faint'),
              pointerEvents: 'none',
            }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('settings.kb.filterPlaceholder')}
            aria-label={t('settings.kb.filterPlaceholder')}
            style={{
              width: '100%',
              height: 34,
              padding: '0 30px 0 32px',
              boxSizing: 'border-box',
              borderRadius: 8,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('section-bg'),
              color: cssVar('text'),
              fontSize: 12.5,
              outline: 'none',
            }}
          />
          {query ? (
            <button
              type="button"
              aria-label={t('chrB.kb.aria.clearSearch')}
              onClick={() => setQuery('')}
              style={{
                position: 'absolute',
                right: 6,
                top: '50%',
                transform: 'translateY(-50%)',
                border: 'none',
                background: 'transparent',
                color: cssVar('text-faint'),
                cursor: 'pointer',
                display: 'inline-flex',
                padding: 4,
              }}
            >
              <X size={13} />
            </button>
          ) : null}
        </div>

        {/* Active live capture banner (especially helpful on tablet/mobile for S Pen & one-tap button picks) */}
        {recording ? (
          <div
            data-kb-recorder-control="true"
            style={{
              marginTop: 10,
              padding: '10px 12px',
              borderRadius: 9,
              border: `1px solid ${cssVar('accent')}`,
              background: cssVar('accent-soft'),
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: cssVar('text') }}>
                {t('settings.kb.listening', { label: recording.label })}
              </div>
              <button
                type="button"
                data-kb-recorder-control="true"
                onClick={() => setRecording(null)}
                style={{
                  ...chipBtnStyle,
                  borderColor: cssVar('border-strong'),
                  background: cssVar('surface'),
                }}
              >
                <X size={12} />
                <span>{t('common.cancel')}</span>
              </button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 11, color: cssVar('text-muted') }}>{t('settings.kb.quickPick')}</span>
              {(
                [
                  { token: 'Pen:Side', icon: <PenTool size={11} /> },
                  { token: 'Mouse:Back', icon: <Mouse size={11} /> },
                  { token: 'Mouse:Forward', icon: <Mouse size={11} /> },
                  { token: 'Mouse:Middle', icon: <Mouse size={11} /> },
                  { token: 'Mouse:Right', icon: <Mouse size={11} /> },
                ] as const
              ).map(({ token, icon }) => (
                <button
                  key={token}
                  type="button"
                  data-kb-recorder-control="true"
                  onClick={() => commitCapturedBinding(recording, token)}
                  style={chipBtnStyle}
                >
                  {icon}
                  <span>{formatBindingLabel(token)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {notice && !recording ? (
          <div style={{ marginTop: 8, fontSize: 11.5, color: cssVar('accent') }}>{notice}</div>
        ) : null}
      </section>

      {/* Command list by category */}
      {filteredSections.map((sec) => (
        <section key={sec.section} style={cardStyle}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
              color: cssVar('text-faint'),
              marginBottom: 8,
            }}
          >
            {sec.section}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {sec.rows.map((row) => {
              const bindings = bindingsForRow(row);
              const isOverridden = Object.prototype.hasOwnProperty.call(keybindings, row.id);
              const isRecordingRow = recording?.actionId === row.id;
              const rowHasConflict = bindings.some((b) => conflictBindings.has(b));

              return (
                <div
                  key={row.id}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 8,
                    padding: '7px 9px',
                    borderRadius: 8,
                    background: isRecordingRow ? cssVar('accent-soft') : cssVar('section-bg'),
                    border: `1px solid ${isRecordingRow ? cssVar('accent-border') : 'transparent'}`,
                  }}
                >
                  <span style={{ display: 'inline-flex', color: cssVar('text-muted'), flexShrink: 0 }}>
                    {row.icon}
                  </span>
                  <div style={{ flex: '1 1 150px', minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 500, color: cssVar('text') }}>{row.label}</div>
                    {row.hint ? (
                      <div style={{ fontSize: 11, color: cssVar('text-faint'), lineHeight: 1.35, marginTop: 1 }}>
                        {row.hint}
                      </div>
                    ) : null}
                  </div>

                  {rowHasConflict ? (
                    <span
                      title={t('chrB.kb.tip.conflict')}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                        fontSize: 10.5,
                        color: cssVar('danger'),
                        fontWeight: 600,
                      }}
                    >
                      <AlertTriangle size={12} />
                      <span>{t('settings.kb.conflict')}</span>
                    </span>
                  ) : null}

                  {/* Multi-binding pills + Add button */}
                  <div style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, justifyContent: 'flex-end' }}>
                    {bindings.map((binding, idx) => {
                      const isReplacingThis = isRecordingRow && recording.replaceIndex === idx;
                      const isShadowedDefault = !isOverridden && overriddenBindings.has(binding);
                      const isPointer = isPointerBinding(binding);
                      const isPen = isPenSideBinding(binding);
                      return (
                        <div
                          key={`${binding}-${idx}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            height: 26,
                            borderRadius: 6,
                            overflow: 'hidden',
                            border: `1px solid ${
                              isReplacingThis
                                ? cssVar('accent')
                                : isOverridden
                                  ? cssVar('accent-border')
                                  : cssVar('border-strong')
                            }`,
                            background: isReplacingThis ? cssVar('accent') : cssVar('surface'),
                            opacity: isShadowedDefault ? 0.5 : 1,
                          }}
                          title={
                            isShadowedDefault
                              ? t('chrB.kb.tip.shadowed', { binding: formatBindingLabel(binding) })
                              : t('chrB.kb.tip.rebind', { binding: formatBindingLabel(binding) })
                          }
                        >
                          <button
                            type="button"
                            data-kb-recorder-control="true"
                            aria-label={t('chrB.kb.aria.changeBinding', { binding: formatBindingLabel(binding), label: row.label })}
                            onClick={() =>
                              setRecording(
                                isReplacingThis
                                  ? null
                                  : {
                                      actionId: row.id,
                                      label: row.label,
                                      replaceIndex: idx,
                                      currentBindings: bindings,
                                    },
                              )
                            }
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              height: '100%',
                              padding: '0 7px',
                              border: 'none',
                              background: 'transparent',
                              cursor: 'pointer',
                              fontFamily: isReplacingThis ? 'inherit' : 'ui-monospace, monospace',
                              fontSize: 11.5,
                              fontWeight: 600,
                              color: isReplacingThis ? cssVar('accent-contrast') : cssVar('text'),
                              textDecoration: isShadowedDefault ? 'line-through' : 'none',
                            }}
                          >
                            {!isReplacingThis && isPen ? <PenTool size={11} /> : null}
                            {!isReplacingThis && isPointer && !isPen ? <Mouse size={11} /> : null}
                            <span>{isReplacingThis ? t('settings.kb.press') : formatBindingLabel(binding)}</span>
                          </button>
                          <button
                            type="button"
                            data-kb-recorder-control="true"
                            aria-label={t('chrB.kb.aria.removeBinding', { binding: formatBindingLabel(binding), label: row.label })}
                            title={t('chrB.kb.tip.removeBinding', { binding: formatBindingLabel(binding) })}
                            onClick={() => {
                              removeKeybinding(row.id, binding, bindings);
                              setNotice(t('chrB.kb.notice.removed', { binding: formatBindingLabel(binding), label: row.label }));
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: 20,
                              height: '100%',
                              padding: 0,
                              border: 'none',
                              borderLeft: `1px solid ${cssVar('border')}`,
                              background: 'transparent',
                              color: isReplacingThis ? cssVar('accent-contrast') : cssVar('text-faint'),
                              cursor: 'pointer',
                            }}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      );
                    })}

                    {/* Add another binding pill */}
                    <button
                      type="button"
                      data-kb-recorder-control="true"
                      aria-label={t('chrB.kb.aria.addBinding', { label: row.label })}
                      title={t('chrB.kb.tip.addBinding', { label: row.label })}
                      onClick={() =>
                        setRecording(
                          isRecordingRow && recording.replaceIndex === null
                            ? null
                            : {
                                actionId: row.id,
                                label: row.label,
                                replaceIndex: null,
                                currentBindings: bindings,
                              },
                        )
                      }
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 3,
                        height: 26,
                        padding: bindings.length === 0 ? '0 9px' : '0 7px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        fontSize: 11.5,
                        fontWeight: 600,
                        border: `1px dashed ${
                          isRecordingRow && recording.replaceIndex === null
                            ? cssVar('accent')
                            : cssVar('border-strong')
                        }`,
                        background:
                          isRecordingRow && recording.replaceIndex === null
                            ? cssVar('accent')
                            : 'transparent',
                        color:
                          isRecordingRow && recording.replaceIndex === null
                            ? cssVar('accent-contrast')
                            : cssVar('text-muted'),
                      }}
                    >
                      <Plus size={12} />
                      {isRecordingRow && recording.replaceIndex === null ? (
                        <span>{t('settings.kb.press')}</span>
                      ) : bindings.length === 0 ? (
                        <span>{t('settings.kb.add')}</span>
                      ) : null}
                    </button>

                    {isOverridden ? (
                      <button
                        type="button"
                        title={t('chrB.kb.tip.resetDefault', { defaults: row.defaults.map(formatBindingLabel).join(', ') || t('chrB.kb.noneLower') })}
                        aria-label={t('chrB.kb.aria.resetShortcut', { label: row.label })}
                        onClick={() => {
                          resetKeybinding(row.id);
                          setNotice(t('chrB.kb.notice.resetOne', { label: row.label }));
                        }}
                        style={{
                          width: 24,
                          height: 24,
                          padding: 0,
                          borderRadius: 6,
                          border: `1px solid ${cssVar('border')}`,
                          background: 'transparent',
                          color: cssVar('text-muted'),
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <RotateCcw size={12} />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

const cardStyle: CSSProperties = {
  padding: '14px 16px',
  borderRadius: 11,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface'),
};

const cardTitleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: cssVar('text'),
};

const cardSubStyle: CSSProperties = {
  fontSize: 12,
  color: cssVar('text-muted'),
  marginTop: 2,
  lineHeight: 1.45,
};

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 30,
  padding: '0 11px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const chipBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 24,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface'),
  color: cssVar('text'),
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
};
