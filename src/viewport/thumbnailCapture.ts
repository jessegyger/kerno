/**
 * The viewport registers how to photograph itself, and the design library asks for it.
 * Kept dependency-free so the worker, the store, and the viewport can all import it.
 */
import type { PersistedCameraState } from '../session/viewPersistence';

export type ThumbnailCapture = () => Promise<Blob | null>;
export type BodyThumbnailsCapture = () => Promise<Record<string, string>>;
export type AiViewportView = 'current' | 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
export interface AiViewportSnapshot {
  mimeType: 'image/jpeg';
  data: string;
  width: number;
  height: number;
  view: AiViewportView;
}
export type AiViewportCapture = (view?: AiViewportView) => Promise<AiViewportSnapshot | null>;
export interface LiveViewportCaptureOptions {
  /** Keep 3D gizmos, drag arrows, sketch overlays, and grids visible. */
  includeOverlays?: boolean;
  /** Maximum pixel dimension (width or height). Defaults to 1600. */
  maxDim?: number;
}
export interface LiveViewportSnapshot {
  mimeType: 'image/jpeg';
  data: string;
  width: number;
  height: number;
}
export type LiveViewportCapture = (
  opts?: LiveViewportCaptureOptions,
) => Promise<LiveViewportSnapshot | null>;
export type AiCameraView = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'fit';
export interface AiCameraRequest {
  view?: AiCameraView;
  orbitYawDeg?: number;
  orbitPitchDeg?: number;
  zoom?: number;
  fit?: boolean;
}
export interface AiCameraResult {
  ok: boolean;
  summary: string;
}
export type AiCameraControl = (req: AiCameraRequest) => Promise<AiCameraResult>;

let capture: ThumbnailCapture | null = null;
let captureBodies: BodyThumbnailsCapture | null = null;
let captureAiView: AiViewportCapture | null = null;
let captureLiveView: LiveViewportCapture | null = null;
let controlAiCam: AiCameraControl | null = null;

export function registerThumbnailCapture(fn: ThumbnailCapture | null): void {
  capture = fn;
}

export function captureThumbnail(): Promise<Blob | null> {
  if (!capture) return Promise.resolve(null);
  return capture().catch(() => null);
}

export function registerAiViewportCapture(fn: AiViewportCapture | null): void {
  captureAiView = fn;
}

export function captureAiViewport(view: AiViewportView = 'current'): Promise<AiViewportSnapshot | null> {
  if (!captureAiView) return Promise.resolve(null);
  return captureAiView(view).catch(() => null);
}

export function registerLiveViewportCapture(fn: LiveViewportCapture | null): void {
  captureLiveView = fn;
}

export function captureLiveViewport(
  opts?: LiveViewportCaptureOptions,
): Promise<LiveViewportSnapshot | null> {
  if (!captureLiveView) return Promise.resolve(null);
  return captureLiveView(opts).catch(() => null);
}

export function registerAiCameraControl(fn: AiCameraControl | null): void {
  controlAiCam = fn;
}

export function controlAiCamera(req: AiCameraRequest): Promise<AiCameraResult> {
  if (!controlAiCam) {
    return Promise.resolve({ ok: false, summary: 'Viewport camera control is currently unavailable.' });
  }
  return controlAiCam(req).catch((err) => ({
    ok: false,
    summary: err instanceof Error ? err.message : 'Viewport camera control failed.',
  }));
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
