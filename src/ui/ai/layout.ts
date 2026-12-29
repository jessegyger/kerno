/**
 * Where the lower-left AI button and panel sit.
 * They stay above the timeline and off the browser, the toolbar, and any other obstacle.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GAP = 8;
const BUTTON = 36;
const MIN_PANEL_W = 160;
const MIN_PANEL_H = 148;
const PREFERRED_W = 480;
const PREFERRED_H = 300;

function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function fits(box: Box, width: number, timelineTop: number, obstacles: Box[]): boolean {
  if (box.w < 1 || box.h < 1) return false;
  if (box.x < GAP || box.y < GAP) return false;
  if (box.x + box.w > width - GAP) return false;
  if (box.y + box.h > timelineTop - GAP) return false;
  return obstacles.every((obstacle) => !intersects(box, obstacle));
}

function anchorsFor(obstacles: Box[]): number[] {
  const xs = [GAP];
  for (const obstacle of obstacles) xs.push(obstacle.x + obstacle.w + GAP);
  xs.sort((a, b) => a - b);
  return xs;
}

export function placeAiButton(width: number, timelineTop: number, obstacles: Box[]): Box {
  const bottom = timelineTop - GAP - BUTTON;
  for (let y = bottom; y >= GAP; y -= 12) {
    for (const x of anchorsFor(obstacles)) {
      const box = { x, y, w: BUTTON, h: BUTTON };
      if (fits(box, width, timelineTop, obstacles)) return box;
    }
    for (let x = GAP; x + BUTTON <= width - GAP; x += 12) {
      const box = { x, y, w: BUTTON, h: BUTTON };
      if (fits(box, width, timelineTop, obstacles)) return box;
    }
  }
  return { x: GAP, y: Math.max(GAP, bottom), w: BUTTON, h: BUTTON };
}

export function placeAiPanel(width: number, timelineTop: number, obstacles: Box[]): Box {
  const bottom = timelineTop - GAP;
  const heights = [PREFERRED_H, 180, MIN_PANEL_H];
  const xs = anchorsFor(obstacles);
  for (const h of heights) {
    const y = bottom - h;
    for (const x of xs) {
      const room = width - GAP - x;
      let w = Math.min(PREFERRED_W, room);
      while (w >= MIN_PANEL_W) {
        const box = { x, y, w, h };
        if (fits(box, width, timelineTop, obstacles)) return box;
        w -= 8;
      }
    }
  }
  return placeAiButton(width, timelineTop, obstacles);
}

export function placeAiActivity(
  width: number,
  timelineTop: number,
  obstacles: Box[],
  panel: Box | null,
): Box {
  // The kernel status and the build stamp already own the lower right.
  const reserved: Box = { x: Math.max(GAP, width - 210), y: timelineTop - GAP - 52, w: 202, h: 52 };
  const blocked = panel ? [...obstacles, panel, reserved] : [...obstacles, reserved];
  const h = 28;
  const w = Math.min(220, Math.max(120, width - GAP * 2));
  const candidates: Box[] = [
    { x: Math.max(GAP, (width - w) / 2), y: timelineTop - GAP - h, w, h },
    { x: GAP, y: timelineTop - GAP - h, w, h },
    { x: Math.max(GAP, (width - w) / 2), y: GAP + 4, w, h },
  ];
  for (const box of candidates) {
    if (fits(box, width, timelineTop, blocked)) return box;
  }
  return candidates[2];
}

/**
 * Keeps the lower-left error line off the AI button or the open panel.
 * While the closed chat is showing its reply, the error sits to the right of that line.
 */
export function placeAiError(
  block: Box,
  width: number,
  height: number,
  timelineTop: number,
  reply: Box | null = null,
  minLeft = 10,
): { left: number; bottom: number } {
  const bottom = Math.max(8, height - timelineTop + 8);
  const startX = Math.max(10, minLeft);
  if (reply && reply.w > 24) {
    const left = Math.max(startX, reply.x + reply.w + 8);
    if (left + 80 <= width - 8) return { left, bottom };
    return { left: Math.max(startX, reply.x), bottom: Math.max(bottom, height - reply.y + 8) };
  }
  const line: Box = {
    x: startX,
    y: height - bottom - 18,
    w: Math.min(260, Math.max(40, width - startX - 10)),
    h: 18,
  };
  if (!intersects(line, block)) return { left: startX, bottom };
  const shifted = block.x + block.w + 8;
  const moved: Box = { ...line, x: shifted, w: Math.min(260, width - shifted - 8) };
  if (moved.w >= 80 && !intersects(moved, block)) return { left: shifted, bottom };
  return { left: startX, bottom: Math.max(bottom, height - block.y + 8) };
}

/** Applies a drag on the right edge, the bottom edge, or the corner, then keeps the window on screen. */
export function resizedChatFrame(
  origin: Box,
  dx: number,
  dy: number,
  width: number,
  height: number,
  edges: { right: boolean; bottom: boolean },
  timelineTop = height,
): Box {
  return clampChatFrame(
    {
      ...origin,
      w: edges.right ? origin.w + dx : origin.w,
      h: edges.bottom ? origin.h + dy : origin.h,
    },
    width,
    height,
    timelineTop,
  );
}

/** Keeps a dragged or resized window on screen, above the timeline, free to overlap the browser. */
export function clampChatFrame(frame: Box, width: number, height: number, timelineTop = height): Box {
  const limit = Math.min(height, timelineTop);
  const maxW = Math.max(120, width - GAP * 2);
  const maxH = Math.max(120, limit - GAP * 2);
  const w = Math.min(Math.max(frame.w, Math.min(MIN_PANEL_W, maxW)), maxW);
  const h = Math.min(Math.max(frame.h, Math.min(MIN_PANEL_H, maxH)), maxH);
  const maxX = Math.max(GAP, width - w - GAP);
  const maxY = Math.max(GAP, limit - h - GAP);
  const x = Math.min(Math.max(frame.x, GAP), maxX);
  const y = Math.min(Math.max(frame.y, GAP), maxY);
  return { x, y, w, h };
}

export function boxesOverlap(a: Box, b: Box): boolean {
  return intersects(a, b);
}

/** Closed sparkle. Always the lower-left corner, above the timeline. */
export function placeAiSparkle(timelineTop: number): Box {
  return {
    x: GAP,
    y: Math.max(GAP, timelineTop - GAP - BUTTON),
    w: BUTTON,
    h: BUTTON,
  };
}

/**
 * One reply line beside the sparkle. The sparkle does not move.
 * Always sits immediately to the right of the AI button (even when bumped right
 * to clear a tall Browser or drawer), only falling back to the left if there is
 * no room on the right.
 */
export function placeAiReplyLine(button: Box, width: number): { line: Box; button: Box } {
  const gap = 8;
  const h = 28;
  const y = button.y + Math.max(0, (button.h - h) / 2);
  const rightRoom = Math.max(0, width - GAP - (button.x + button.w + gap));
  if (rightRoom >= 48) {
    const w = Math.min(180, rightRoom);
    return { line: { x: button.x + button.w + gap, y, w, h }, button };
  }
  const leftRoom = Math.max(0, button.x - GAP - gap);
  const w = Math.min(180, leftRoom);
  return { line: { x: button.x - gap - w, y, w, h }, button };
}

/** Minutes and seconds for a response that is still running, such as 0:42. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Closed chat. The sparkle stays where it was passed in.
 * A reply sits beside it. Elapsed time and Stop sit above the sparkle.
 */
export function placeAiClosed(
  button: Box,
  width: number,
  opts: { reply: boolean; working: boolean },
): { line: Box | null; timer: Box | null; stop: Box | null; button: Box } {
  const gap = 8;
  const h = 28;
  const reply = opts.reply ? placeAiReplyLine(button, width) : null;
  const line = reply && reply.line.w > 24 ? reply.line : null;
  if (!opts.working) return { line, timer: null, stop: null, button };
  const top = Math.max(GAP, button.y - gap - h);
  const stopW = 28;
  let timerX = button.x;
  let stopX = timerX + 48 + gap;
  if (stopX + stopW > width - GAP) {
    stopX = Math.max(GAP, width - GAP - stopW);
    timerX = Math.max(GAP, stopX - gap - 48);
  }
  return {
    line,
    timer: { x: timerX, y: top, w: 48, h },
    stop: { x: stopX, y: top, w: stopW, h },
    button,
  };
}

/** The transcript sticks to the bottom until the reader scrolls up, and sticks again at the bottom. */
export function chatSticks(scrollTop: number, scrollHeight: number, clientHeight: number): boolean {
  return scrollHeight - scrollTop - clientHeight < 24;
}

/** How far a collapsed thinking window shifts so the newest line stays in view. */
export function thinkingTailOffset(scrollHeight: number, clientHeight: number): number {
  const hidden = Math.round(scrollHeight - clientHeight);
  return hidden > 1 ? hidden : 0;
}
