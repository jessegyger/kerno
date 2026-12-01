/**
 * Arrow drags are a delta from the grab.
 * The glyph tip sits about a centimeter off the face, so reading the
 * pointer's absolute position jumps the extrude on the first move.
 */
export function dragSigned(grabAlong: number, along: number, valueAtGrab: number): number {
  return valueAtGrab + (along - grabAlong);
}

/**
 * Clicking the face a sketch already sits on is not a length snap.
 * That click used to set the distance to zero and the extrude vanished.
 */
export function faceSnapDistance(signed: number): number | null {
  if (Math.abs(signed) <= 0.5) return null;
  return signed;
}

/**
 * A click during extrude sets the distance.
 * A parallel face in the middle of the body is that face: a pocket wall
 * stops there. A parallel face on the near skin of a body that continues
 * past it can go out the far side, so a cut does not stop on the next solid.
 * That jump through the body is for cuts only. A join stops on the face that was clicked.
 * A side wall has no depth: the click height on it is not a length, and
 * the snap goes through the body instead.
 */
export function extrudeFaceSnap(
  signed: number,
  faceAlign: number,
  bodyMin: number,
  bodyMax: number,
  throughSkin = true,
): number | null {
  if (Math.abs(signed) <= 0.5) return null;
  if (faceAlign >= 0.7) {
    const skin = 0.5;
    if (signed > bodyMin + skin && signed < bodyMax - skin) return signed;
    if (throughSkin && signed > skin && Math.abs(signed - bodyMin) <= skin && bodyMax > signed + skin) return bodyMax;
    if (throughSkin && signed < -skin && Math.abs(signed - bodyMax) <= skin && bodyMin < signed - skin) return bodyMin;
    return signed;
  }
  const through =
    signed < -0.5 ? bodyMin : signed > 0.5 ? bodyMax : Math.abs(bodyMin) >= Math.abs(bodyMax) ? bodyMin : bodyMax;
  return faceSnapDistance(through);
}

/** Side 2 grows when the pointer moves opposite side 1. */
export function secondSideDistance(
  valueAtGrab: number,
  sideSign: 1 | -1,
  grabAlong: number,
  along: number,
): number {
  return Math.max(0, valueAtGrab - sideSign * (along - grabAlong));
}
