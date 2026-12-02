import { describe, expect, it } from 'vitest';
import { initialPenBarrelState, stepPenBarrel, type PenBarrelInput, type PenBarrelState } from './penBarrel';

function run(events: PenBarrelInput[]): { opens: number; consumed: number; state: PenBarrelState } {
  let state = initialPenBarrelState;
  let opens = 0;
  let consumed = 0;
  for (const event of events) {
    const step = stepPenBarrel(state, event);
    state = step.state;
    if (step.open) opens += 1;
    if (step.consume) consumed += 1;
  }
  return { opens, consumed, state };
}

describe('S Pen barrel button', () => {
  it('opens from a pen contextmenu and a pen auxclick, including after pointerup', () => {
    const menu = run([
      { type: 'pointerdown', pointerType: 'pen', button: 2, buttons: 2, pressure: 0 },
      { type: 'pointerup', pointerType: 'pen', button: 2, buttons: 0, pressure: 0 },
      { type: 'contextmenu', pointerType: 'pen', button: 2, buttons: 0 },
    ]);
    expect(menu.opens).toBe(1);
    expect(menu.consumed).toBe(1);

    const aux = run([{ type: 'auxclick', pointerType: 'pen', button: 2, buttons: 2 }]);
    expect(aux.opens).toBe(1);
    expect(aux.consumed).toBe(1);
  });

  it('opens once when the hovering side button is the primary bit at pressure 0', () => {
    let state = initialPenBarrelState;
    const first = stepPenBarrel(state, {
      type: 'pointermove',
      pointerType: 'pen',
      button: -1,
      buttons: 1,
      pressure: 0,
    });
    expect(first.open).toBe(true);
    expect(first.consume).toBe(true);
    state = first.state;
    const held = stepPenBarrel(state, {
      type: 'pointermove',
      pointerType: 'pen',
      button: -1,
      buttons: 1,
      pressure: 0,
    });
    expect(held.open).toBe(false);
    expect(held.consume).toBe(false);

    const down = stepPenBarrel(initialPenBarrelState, {
      type: 'pointerdown',
      pointerType: 'pen',
      button: 0,
      buttons: 1,
      pressure: 0,
    });
    expect(down.open).toBe(true);
    expect(down.consume).toBe(true);
  });

  it('opens from the eraser bit, button 5 or buttons 32, without repeating', () => {
    const down = stepPenBarrel(initialPenBarrelState, {
      type: 'pointerdown',
      pointerType: 'pen',
      button: 5,
      buttons: 32,
      pressure: 0,
    });
    expect(down.open).toBe(true);
    expect(down.consume).toBe(true);
    const again = stepPenBarrel(down.state, {
      type: 'pointermove',
      pointerType: 'pen',
      button: -1,
      buttons: 32,
      pressure: 0,
    });
    expect(again.open).toBe(false);

    const bit = stepPenBarrel(initialPenBarrelState, {
      type: 'pointermove',
      pointerType: 'pen',
      button: -1,
      buttons: 32,
      pressure: 0.4,
    });
    expect(bit.open).toBe(true);
    expect(bit.consume).toBe(true);
  });

  it('leaves finger long-press, mouse right-click, pen orbit, and pen drawing alone', () => {
    expect(
      run([{ type: 'contextmenu', pointerType: 'touch', button: 0, buttons: 1 }]),
    ).toMatchObject({ opens: 0, consumed: 0 });
    expect(
      run([{ type: 'contextmenu', pointerType: 'mouse', button: 2, buttons: 2 }]),
    ).toMatchObject({ opens: 0, consumed: 0 });
    expect(
      run([{ type: 'auxclick', pointerType: 'mouse', button: 2, buttons: 2 }]),
    ).toMatchObject({ opens: 0, consumed: 0 });
    expect(
      run([{ type: 'pointerdown', pointerType: 'mouse', button: 2, buttons: 2, pressure: 0 }]),
    ).toMatchObject({ opens: 0, consumed: 0 });
    expect(
      run([{ type: 'pointerdown', pointerType: 'pen', button: 2, buttons: 2, pressure: 0 }]),
    ).toMatchObject({ opens: 0, consumed: 0 });
    expect(
      run([{ type: 'pointerdown', pointerType: 'mouse', button: 5, buttons: 32, pressure: 0 }]),
    ).toMatchObject({ opens: 0, consumed: 0 });
    expect(
      run([{ type: 'pointerdown', pointerType: 'touch', button: 5, buttons: 32, pressure: 0 }]),
    ).toMatchObject({ opens: 0, consumed: 0 });

    const drawing = run([
      { type: 'pointerdown', pointerType: 'pen', button: 0, buttons: 1, pressure: 0.2 },
      { type: 'pointermove', pointerType: 'pen', button: -1, buttons: 1, pressure: 0.5 },
      { type: 'pointermove', pointerType: 'pen', button: -1, buttons: 1, pressure: 0 },
      { type: 'pointerup', pointerType: 'pen', button: 0, buttons: 0, pressure: 0 },
    ]);
    expect(drawing.opens).toBe(0);
    expect(drawing.consumed).toBe(0);
  });

  it('opens again on the next press after the button is released', () => {
    const twice = run([
      { type: 'pointermove', pointerType: 'pen', button: -1, buttons: 1, pressure: 0 },
      { type: 'pointermove', pointerType: 'pen', button: -1, buttons: 0, pressure: 0 },
      { type: 'pointermove', pointerType: 'pen', button: -1, buttons: 1, pressure: 0 },
    ]);
    expect(twice.opens).toBe(2);
    expect(twice.consumed).toBe(2);
  });

  it('lets pen tip click-and-hold open the right-click context menu instead of the S menu', () => {
    // Android Chrome: pen tip held down, contextmenu arrives while still in contact
    const androidHold = run([
      { type: 'pointerdown', pointerType: 'pen', button: 0, buttons: 1, pressure: 0.4 },
      { type: 'contextmenu', pointerType: 'pen', button: 0, buttons: 1 },
      { type: 'pointercancel', pointerType: 'pen', button: 0, buttons: 0, pressure: 0 },
    ]);
    expect(androidHold.opens).toBe(0);
    expect(androidHold.consumed).toBe(0);

    // Android Chrome: pointercancel fires just before contextmenu
    const cancelFirst = run([
      { type: 'pointerdown', pointerType: 'pen', button: 0, buttons: 1, pressure: 0.35 },
      { type: 'pointercancel', pointerType: 'pen', button: 0, buttons: 0, pressure: 0 },
      { type: 'contextmenu', pointerType: 'pen', button: 0, buttons: 0 },
    ]);
    expect(cancelFirst.opens).toBe(0);
    expect(cancelFirst.consumed).toBe(0);

    // Windows/tablet press-and-hold: pointerup then contextmenu with button: 2
    const windowsHold = run([
      { type: 'pointerdown', pointerType: 'pen', button: 0, buttons: 1, pressure: 0.5 },
      { type: 'pointerup', pointerType: 'pen', button: 0, buttons: 0, pressure: 0 },
      { type: 'contextmenu', pointerType: 'pen', button: 2, buttons: 0 },
    ]);
    expect(windowsHold.opens).toBe(0);
    expect(windowsHold.consumed).toBe(0);
  });
});
