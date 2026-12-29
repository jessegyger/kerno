/**
 * A numeric input that offers a variable while its name is being typed.
 * Enter accepts the offer. The field keeps the name, so a later edit follows.
 * The ref is the real input, so a drag arrow can still focus and select it.
 */
import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { useDocumentStore } from '../core/commands/store';
import { useT } from '../i18n';
import {
  acceptVariableName,
  contextForParameters,
  variableOffer,
  variableValueLabel,
  rewriteIdentifier,
} from '../core/expressions/variables';
import { cssVar } from './theme';
import { subscribeVariableRenames } from './variableRename';
import {
  handleSelectAllFocus,
  handleSelectAllMouseDown,
  handleSelectAllMouseUp,
} from './dragInput';
import { useTouchKeysStore } from './touchKeysStore';

type OfferProps = InputHTMLAttributes<HTMLInputElement>;

function assignRef(ref: Ref<HTMLInputElement> | undefined, node: HTMLInputElement | null) {
  if (!ref) return;
  if (typeof ref === 'function') ref(node);
  else ref.current = node;
}

export const VariableOfferInput = forwardRef<HTMLInputElement, OfferProps>(function VariableOfferInput(
  { onChange, onKeyDown, onKeyUp, onBlur, onFocus, onMouseDown, onMouseUp, value, inputMode, ...rest },
  ref,
) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const soloShiftRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<{ left: number; top: number; width: number; above: boolean } | null>(null);
  const numpadOpen = useTouchKeysStore((s) => s.numpadOpen);
  const parameters = useDocumentStore((s) => s.document.parameters);
  const units = useDocumentStore((s) => s.document.units);
  const t = useT();
  const names = useMemo(() => Object.values(parameters).map((param) => param.name), [parameters]);
  const text = typeof value === 'string' ? value : '';
  const caret = () => inputRef.current?.selectionStart ?? text.length;
  const offer = open ? variableOffer(text, caret(), names) : null;
  const matches = offer?.names ?? [];
  const matchKey = matches.join('\n');

  useEffect(() => {
    setIndex(0);
  }, [matchKey]);

  useEffect(() => {
    if (typeof value !== 'string') return;
    return subscribeVariableRenames((from, to) => {
      const next = rewriteIdentifier(value, from, to);
      if (next === value) return;
      onChange?.({ target: { value: next }, currentTarget: { value: next } } as ChangeEvent<HTMLInputElement>);
    });
  }, [value, onChange]);

  const place = () => {
    const field = inputRef.current;
    if (!field) return;
    const rect = field.getBoundingClientRect();
    const above = window.innerHeight - rect.bottom < 96 && rect.top > 120;
    setBox({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 180)),
      top: above ? rect.top - 4 : rect.bottom + 4,
      width: Math.max(rect.width, 168),
      above,
    });
  };

  useLayoutEffect(() => {
    const field = inputRef.current;
    const next = pendingCaret.current;
    if (!field || next == null) return;
    pendingCaret.current = null;
    field.setSelectionRange(next, next);
  });

  useLayoutEffect(() => {
    if (!open) return;
    place();
    const onPlace = () => place();
    window.addEventListener('resize', onPlace);
    window.addEventListener('scroll', onPlace, true);
    return () => {
      window.removeEventListener('resize', onPlace);
      window.removeEventListener('scroll', onPlace, true);
    };
  }, [open, text, matchKey]);

  const emit = (next: string, nextCaret: number | null) => {
    pendingCaret.current = nextCaret;
    onChange?.({ target: { value: next }, currentTarget: { value: next } } as ChangeEvent<HTMLInputElement>);
  };

  const accept = (name: string) => {
    const field = inputRef.current;
    const at = field?.selectionStart ?? text.length;
    const next = acceptVariableName(text, at, name);
    setOpen(false);
    if (!next) return;
    if (next.text !== text) {
      emit(next.text, next.caret);
    } else if (field) {
      pendingCaret.current = next.caret;
    }
    field?.focus();
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Shift') {
      if (!event.repeat && matches.length > 0 && offer) {
        soloShiftRef.current = true;
      }
      onKeyDown?.(event);
      return;
    }
    soloShiftRef.current = false;
    if (matches.length > 0 && offer) {
      const chosen = matches[Math.min(index, matches.length - 1)];
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        setIndex((current) => {
          const count = matches.length;
          return event.key === 'ArrowDown' ? (current + 1) % count : (current - 1 + count) % count;
        });
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && chosen && offer.prefix !== chosen) {
        event.preventDefault();
        event.stopPropagation();
        accept(chosen);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        return;
      }
    }
    onKeyDown?.(event);
  };

  const onKeyRelease = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Shift' && soloShiftRef.current) {
      soloShiftRef.current = false;
      if (matches.length > 0 && offer) {
        const chosen = matches[Math.min(index, matches.length - 1)];
        if (chosen && offer.prefix !== chosen) {
          event.preventDefault();
          event.stopPropagation();
          accept(chosen);
          return;
        }
      }
    }
    onKeyUp?.(event);
  };

  const list =
    open && matches.length > 0 && box && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="listbox"
            aria-label={t('ws.varOffer.variables')}
            onMouseDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            style={{
              ...listStyle,
              left: box.left,
              width: box.width,
              top: box.above ? undefined : box.top,
              bottom: box.above ? window.innerHeight - box.top : undefined,
            }}
          >
            {matches.map((name, item) => {
              const param = Object.values(parameters).find((entry) => entry.name === name);
              const label = param
                ? variableValueLabel(param, contextForParameters(parameters), units).label
                : '';
              const on = item === Math.min(index, matches.length - 1);
              return (
                <button
                  key={name}
                  type="button"
                  role="option"
                  aria-selected={on}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onMouseEnter={() => setIndex(item)}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    accept(name);
                  }}
                  style={optionStyle(on)}
                >
                  <span>{name}</span>
                  <span style={{ color: cssVar('text-muted'), fontVariantNumeric: 'tabular-nums' }}>{label}</span>
                </button>
              );
            })}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <input
        {...rest}
        ref={(node) => {
          inputRef.current = node;
          assignRef(ref, node);
        }}
        value={value}
        inputMode={numpadOpen ? 'none' : inputMode}
        autoComplete="off"
        spellCheck={false}
        onMouseDown={(event) => {
          handleSelectAllMouseDown(event.currentTarget);
          onMouseDown?.(event);
        }}
        onFocus={(event) => {
          setOpen(true);
          handleSelectAllFocus(event.currentTarget);
          onFocus?.(event);
        }}
        onMouseUp={(event) => {
          handleSelectAllMouseUp(event.currentTarget, () => event.preventDefault());
          onMouseUp?.(event);
        }}
        onBlur={(event) => {
          setOpen(false);
          onBlur?.(event);
        }}
        onChange={(event) => {
          setOpen(true);
          onChange?.(event);
        }}
        onKeyDown={onKey}
        onKeyUp={onKeyRelease}
      />
      {list}
    </>
  );
});

const listStyle: CSSProperties = {
  position: 'fixed',
  zIndex: 220,
  display: 'flex',
  flexDirection: 'column',
  maxHeight: 180,
  overflow: 'auto',
  padding: 4,
  borderRadius: 8,
  background: cssVar('chrome-inset'),
  border: `1px solid ${cssVar('border')}`,
  boxShadow: cssVar('shadow'),
};

function optionStyle(on: boolean): CSSProperties {
  return {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 12,
    width: '100%',
    padding: '5px 8px',
    border: 'none',
    borderRadius: 5,
    background: on ? cssVar('hover-fill') : 'transparent',
    color: cssVar('text'),
    font: 'inherit',
    fontSize: 12,
    textAlign: 'left',
    cursor: 'pointer',
  };
}
