/**
 * Open-source local stub for in-app bug reporting.
 *
 * In `mycad.space`, Vite's `cloudOverlayPlugin` transparently overrides this module
 * with `mycad.space/src/cloud/bugReport.ts` to submit reports to `POST /api/bugs`.
 */
import type { BugDiagnosticsSnapshot } from '../core/diagnostics/bugLogs';

export const BUG_REPORT_CLOUD_ENABLED = false;

export const BUG_DESCRIPTION_MAX_CHARS = 4000;
export const BUG_MAX_SCREENSHOTS = 5;
export const BUG_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
export const BUG_VIDEO_MAX_BYTES = 8 * 1024 * 1024;
export const BUG_KRNO_MAX_BYTES = 5 * 1024 * 1024;

export type BugStatus = 'open' | 'fixed' | 'archived' | 'ignored';

export interface BugScreenshotUpload {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  dataBase64: string;
  label?: string;
}

export interface BugVideoUpload {
  mimeType: 'video/webm' | 'video/mp4' | 'video/quicktime';
  dataBase64: string;
}

export interface BugReportSubmission {
  description: string;
  contactEmail?: string;
  /** Hidden anti-bot honeypot field — must remain empty for real users. */
  website?: string;
  diagnostics: BugDiagnosticsSnapshot;
  /** Up to 5 screenshots (preferred). */
  screenshots?: BugScreenshotUpload[];
  /** Legacy single screenshot field (kept for compatibility). */
  screenshot?: BugScreenshotUpload | null;
  /** Optional short low-bitrate screen/viewport recording (<= 8 MB). */
  video?: BugVideoUpload | null;
  krno?: {
    filename: string;
    json: string;
  } | null;
}

export interface BugReportSubmitResult {
  ok: boolean;
  id?: string;
  error?: string;
  code?: string;
}

export async function submitBugReport(_payload: BugReportSubmission): Promise<BugReportSubmitResult> {
  return {
    ok: false,
    code: 'LOCAL_ONLY',
    error: 'Cloud bug reporting is only available on mycad.space. Download the diagnostic bundle or open a GitHub issue instead.',
  };
}

/** No-op in open-source Kerno; overridden in mycad.space to refresh the admin badge count. */
export function notifyBugReportSubmitted(): void {
  // no-op
}
