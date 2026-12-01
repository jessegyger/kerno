/**
 * Lightweight thumbnail and image-metadata helpers for the Asset Library.
 * Works purely with Canvas2D / Image elements in the browser.
 */
import type { SvgPolyline } from './svgImport';

export async function readImageDimensions(
  blob: Blob,
): Promise<{ width: number; height: number; dataUrl: string }> {
  if (typeof FileReader === 'undefined' || typeof Image === 'undefined') {
    return { width: 0, height: 0, dataUrl: '' };
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(blob);
  });
  const dims = await new Promise<{ width: number; height: number }>((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || img.width, height: img.naturalHeight || img.height });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = dataUrl;
  });
  return { ...dims, dataUrl };
}

export async function imageBlobToThumbnail(blob: Blob, maxSize = 360): Promise<Blob | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = url;
    });
    const w = img.naturalWidth || img.width || maxSize;
    const h = img.naturalHeight || img.height || maxSize;
    const scale = Math.min(maxSize / w, maxSize / h, 1);
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, tw, th);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function svgPathsToThumbnail(
  paths: readonly SvgPolyline[],
  widthMm: number,
  heightMm: number,
  size = 360,
): Promise<Blob | null> {
  if (typeof document === 'undefined' || paths.length === 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#14161b';
  ctx.fillRect(0, 0, size, size);

  const pad = size * 0.12;
  const avail = size - pad * 2;
  const w = Math.max(widthMm, 1e-4);
  const h = Math.max(heightMm, 1e-4);
  const scale = Math.min(avail / w, avail / h);
  const ox = (size - w * scale) * 0.5;
  const oy = (size - h * scale) * 0.5;

  ctx.strokeStyle = '#7dd3fc';
  ctx.lineWidth = Math.max(2.6, size / 95);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const path of paths) {
    if (path.points.length < 2) continue;
    for (let i = 0; i < path.points.length; i += 1) {
      const [px, py] = path.points[i];
      const sx = ox + px * scale;
      const sy = oy + (h - py) * scale;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    if (path.closed) ctx.closePath();
  }
  ctx.stroke();

  return await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}
