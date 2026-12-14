/**
 * Image attachment helpers for the AI chat composer and viewport screenshot tool.
 * Downscales and compresses images in the browser so payloads stay fast across all
 * vision-capable providers (Claude, Gemini, ChatGPT, Grok).
 */
import type { AiProviderId } from '../../cloud/aiRelay';

export type AiImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export interface AiImageAttachment {
  id: string;
  mimeType: AiImageMime;
  /** Raw base64 payload without the `data:...;base64,` prefix. */
  data: string;
  name?: string;
  width?: number;
  height?: number;
}

export const MAX_AI_IMAGES = 4;
export const MAX_AI_IMAGE_EDGE = 1568;
const JPEG_QUALITY = 0.86;

let imgCounter = 0;
export function nextAiImageId(): string {
  imgCounter += 1;
  return `ai_img_${Date.now().toString(36)}_${imgCounter}`;
}

/** Claude, Gemini, ChatGPT, and Grok all accept vision inputs; DeepSeek chat API is text-only. */
export function providerSupportsImages(provider: AiProviderId): boolean {
  return provider !== 'deepseek';
}

export function toImageDataUrl(image: Pick<AiImageAttachment, 'mimeType' | 'data'>): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

export function splitDataUrl(dataUrl: string): { mimeType: AiImageMime; data: string } | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const rawMime = match[1]!.toLowerCase();
  const mimeType: AiImageMime =
    rawMime === 'image/png' ? 'image/png' : rawMime === 'image/webp' ? 'image/webp' : 'image/jpeg';
  return { mimeType, data: match[2]! };
}

export function clampImageDimensions(
  width: number,
  height: number,
  maxEdge = MAX_AI_IMAGE_EDGE,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: w, height: h };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read image data.'));
    };
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.readAsDataURL(blob);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image.'));
    img.src = src;
  });
}

/**
 * Decode a dropped/pasted/picked image File or Blob, resize to <= 1568px on the longest edge,
 * and return a compact base64 AiImageAttachment ready for provider requests.
 */
export async function prepareImageBlob(blob: Blob, name?: string): Promise<AiImageAttachment> {
  if (!blob.type.startsWith('image/')) {
    throw new Error('Only image files (PNG, JPEG, WebP, GIF) can be attached.');
  }
  const rawDataUrl = await blobToDataUrl(blob);
  if (typeof document === 'undefined') {
    const parsed = splitDataUrl(rawDataUrl);
    if (!parsed) throw new Error('Unsupported image format.');
    return { id: nextAiImageId(), ...parsed, ...(name ? { name } : {}) };
  }

  const img = await loadHtmlImage(rawDataUrl);
  const srcW = img.naturalWidth || img.width || 1;
  const srcH = img.naturalHeight || img.height || 1;
  const { width, height } = clampImageDimensions(srcW, srcH, MAX_AI_IMAGE_EDGE);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not prepare image canvas.');

  // Fill white behind transparent PNGs when encoding as JPEG so technical drawings/line art stay legible.
  const keepPng = blob.type === 'image/png' && width * height <= 900_000 && blob.size <= 450_000;
  if (!keepPng) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(img, 0, 0, width, height);

  const encodedUrl = keepPng
    ? canvas.toDataURL('image/png')
    : canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  const parsed = splitDataUrl(encodedUrl);
  if (!parsed) throw new Error('Could not encode image.');

  return {
    id: nextAiImageId(),
    mimeType: parsed.mimeType,
    data: parsed.data,
    width,
    height,
    ...(name ? { name } : {}),
  };
}

function isDataTransferItem(entry: DataTransferItem | File | undefined): entry is DataTransferItem {
  return !!entry && 'getAsFile' in entry && typeof entry.getAsFile === 'function';
}

export function extractImageFiles(list: DataTransferItemList | FileList | null | undefined): File[] {
  if (!list || list.length === 0) return [];
  const files: File[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    if (isDataTransferItem(entry)) {
      if (entry.kind !== 'file') continue;
      const file = entry.getAsFile();
      if (file && file.type.startsWith('image/')) files.push(file);
    } else if (entry && entry.type.startsWith('image/')) {
      files.push(entry);
    }
  }
  return files;
}
