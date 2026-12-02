/**
 * Samsung S Pen barrel (side) button.
 *
 * Chrome on Android does not hand that button to the page as button 5.
 * Android's BUTTON_STYLUS_PRIMARY (bit 32) is mapped onto the primary pointer
 * button, so a press while the pen is hovering arrives as a pen pointer whose
 * `buttons` bit 1 is set and whose pressure stays 0. A press with the tip on
 * the glass often suppresses those pointer events and arrives as `contextmenu`
 * or `auxclick` with `pointerType` "pen". A user agent that follows the eraser
 * bit instead reports button 5 or `buttons` bit 32; that is the same button.
 *
 * A finger long-press is a touch contextmenu. A mouse right-click is a mouse
 * contextmenu or button 2. A pen tip is a pen pointer with pressure. Pen button
 * 2 stays the orbit gesture. None of those open the S menu.
 */

export interface PenBarrelInput {
  type: string;
  pointerType?: string;
  button?: number;
  buttons?: number;
  /** Missing pressure is not hover. Hover is pressure 0. */
  pressure?: number;
}

export interface PenBarrelState {
  /** Tip is on the glass, so a primary bit is drawing, not the side button. */
  contact: boolean;
  /** The most recent pen gesture had tip pressure on the glass (used to ignore post-pointerup/cancel long-press contextmenu). */
  hadTipContact: boolean;
  /** Primary bit was down on the previous pen sample. */
  primary: boolean;
  /** This hold already asked to open the menu. */
  fired: boolean;
}

export interface PenBarrelStep {
  state: PenBarrelState;
  /** Ask the S menu to open. Stays false for the rest of the same hold. */
  open: boolean;
  /** Swallow the event so it does not also click, draw, or open the browser menu. */
  consume: boolean;
}

export const initialPenBarrelState: PenBarrelState = {
  contact: false,
  hadTipContact: false,
  primary: false,
  fired: false,
};

/** DOM pen eraser button. Android's stylus-primary bit is the same value, 32. */
const ERASER_BUTTON = 5;
const ERASER_BIT = 32;

export function stepPenBarrel(state: PenBarrelState, event: PenBarrelInput): PenBarrelStep {
  if (event.pointerType !== 'pen') return { state, open: false, consume: false };

  if (event.type === 'pointerup' || event.type === 'pointercancel') {
    return {
      state: {
        ...initialPenBarrelState,
        hadTipContact: state.contact || state.hadTipContact,
      },
      open: false,
      consume: false,
    };
  }

  // Barrel-button contextmenu/auxclick path.
  // A pen click-and-hold (long-press with tip on the glass) fires `contextmenu`
  // while `state.contact` is true, or right after pointerup/pointercancel with
  // `hadTipContact`, or with `button === 0`. Never hijack those — let them open
  // the app's real right-click context menu.
  if (event.type === 'contextmenu' || event.type === 'auxclick') {
    const isBarrelButton =
      event.button === 2 ||
      event.button === ERASER_BUTTON ||
      ((event.buttons ?? 0) & ERASER_BIT) !== 0;
    if (state.contact || state.hadTipContact || !isBarrelButton) {
      return {
        state: state.contact ? state : initialPenBarrelState,
        open: false,
        consume: false,
      };
    }
    return {
      state: { ...state, fired: true },
      open: !state.fired,
      consume: true,
    };
  }

  if (event.type !== 'pointerdown' && event.type !== 'pointermove') {
    return { state, open: false, consume: false };
  }

  const buttons = event.buttons ?? 0;
  if (event.button === ERASER_BUTTON || (buttons & ERASER_BIT) !== 0) {
    const changed = event.type === 'pointerdown' || event.button === ERASER_BUTTON;
    if (!changed && state.fired) return { state, open: false, consume: false };
    return {
      state: { ...state, hadTipContact: false, fired: true },
      open: !state.fired,
      consume: true,
    };
  }

  const primary = (buttons & 1) !== 0;
  const pressure = event.pressure;
  if (pressure === undefined) return { state, open: false, consume: false };

  if (pressure > 0 && (primary || event.type === 'pointerdown')) {
    return {
      state: { contact: true, hadTipContact: true, primary, fired: false },
      open: false,
      consume: false,
    };
  }

  // Hover path: the side button raises the primary bit while pressure stays 0.
  // The next sample of the same hold is still primary, so it does not open again.
  if (primary && pressure === 0 && !state.contact && !state.primary && !state.fired) {
    return {
      state: { contact: false, hadTipContact: false, primary: true, fired: true },
      open: true,
      consume: true,
    };
  }

  if (!primary && pressure === 0) {
    return { state: initialPenBarrelState, open: false, consume: false };
  }

  return { state: { ...state, primary }, open: false, consume: false };
}
