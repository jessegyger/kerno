/**
 * The viewport registers how to photograph itself, and the design library asks for it.
 * Kept dependency-free so the worker, the store, and the viewport can all import it.
 */
import type { PersistedCameraState } from '../session/viewPersistence';

export type ThumbnailCapture = () => Promise<Blob | null>;
export type BodyThumbnailsCapture = () => Promise<Record<string, string>>;

let capture: ThumbnailCapture | null = null;
let captureBodies: BodyThumbnailsCapture | null = null;

export function registerThumbnailCapture(fn: ThumbnailCapture | null): void {
  capture = fn;
}

export function captureThumbnail(): Promise<Blob | null> {
  if (!capture) return Promise.resolve(null);
  return capture().catch(() => null);
}

export function registerBodyThumbnailCapture(fn: BodyThumbnailsCapture | null): void {
  captureBodies = fn;
}

export function captureBodyThumbnails(): Promise<Record<string, string>> {
  if (!captureBodies) return Promise.resolve({});
  return captureBodies().catch(() => ({}));
}

let cameraMoved: (() => void) | null = null;

export function registerCameraMovedListener(fn: (() => void) | null): void {
  cameraMoved = fn;
}

/** The camera settled on a new view. Not every frame: the viewport throttles this. */
export function noteCameraMoved(): void {
  cameraMoved?.();
}

export type { PersistedCameraState };
