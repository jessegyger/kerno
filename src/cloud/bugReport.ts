/**
 * Open-source local stub for in-app bug reporting and reporter status updates.
 *
 * In `mycad.space`, Vite's `cloudOverlayPlugin` transparently overrides this module
 * with `mycad.space/src/cloud/bugReport.ts` to submit reports to `POST /api/bugs`
 * and fetch status updates / replies from `POST /api/bugs/mine`.
 */
import type { BugDiagnosticsSnapshot } from '../core/diagnostics/bugLogs';

export const BUG_REPORT_CLOUD_ENABLED = false;

export const BUG_DESCRIPTION_MAX_CHARS = 4000;
export const BUG_MAX_SCREENSHOTS = 5;
export const BUG_MAX_VIDEOS = 3;
export const BUG_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
export const BUG_VIDEO_MAX_BYTES = 8 * 1024 * 1024;
export const BUG_KRNO_MAX_BYTES = 5 * 1024 * 1024;

export type BugStatus = 'open' | 'fixed' | 'archived' | 'ignored';
export type BugReportKind = 'bug' | 'feature';
export type ReporterVisibleStatus = 'open' | 'fixed' | 'closed';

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
  kind?: BugReportKind;
  description: string;
  contactEmail?: string;
  /** Hidden anti-bot honeypot field — must remain empty for real users. */
  website?: string;
  diagnostics: BugDiagnosticsSnapshot;
  /** Up to 5 screenshots (preferred). */
  screenshots?: BugScreenshotUpload[];
  /** Legacy single screenshot field (kept for compatibility). */
  screenshot?: BugScreenshotUpload | null;
  /** Up to 3 short low-bitrate screen/viewport recordings (<= 8 MB each, preferred). */
  videos?: BugVideoUpload[];
  /** Legacy single video clip field (kept for compatibility). */
  video?: BugVideoUpload | null;
  krno?: {
    filename: string;
    json: string;
  } | null;
  /** Explicit opt-in allowing an anonymized copy of the attached .krno in public regression tests. Defaults to false (private). */
  allowPublicTest?: boolean;
}

export interface BugReportSubmitResult {
  ok: boolean;
  id?: string;
  reporterToken?: string;
  error?: string;
  code?: string;
}

export interface BugFollowupEntry {
  createdAt: string;
  message: string;
  addedScreenshots?: number;
  addedVideos?: number;
}

export interface BugFollowupSubmission {
  message?: string;
  screenshots?: BugScreenshotUpload[];
  videos?: BugVideoUpload[];
}

export interface BugFollowupResult {
  ok: boolean;
  report?: MyBugReportItem;
  error?: string;
}

export interface MyBugReportItem {
  id: string;
  kind?: BugReportKind;
  status: ReporterVisibleStatus;
  createdAt: string;
  updatedAt: string;
  description: string;
  publicReply: string | null;
  publicUpdatedAt: string | null;
  reporterSeenAt: string | null;
  unread: boolean;
  screenshotCount: number;
  hasVideo: boolean;
  videoCount?: number;
  hasKrno: boolean;
  krnoName: string | null;
  allowPublicTest?: boolean;
  followups?: BugFollowupEntry[];
}

export interface MyBugReportsResponse {
  unreadCount: number;
  latestPublicUpdateAt: string | null;
  reports: MyBugReportItem[];
}

export async function submitBugReport(_payload: BugReportSubmission): Promise<BugReportSubmitResult> {
  return {
    ok: false,
    code: 'LOCAL_ONLY',
    error: 'Cloud bug reporting is only available on mycad.space. Download the diagnostic bundle or open a GitHub issue instead.',
  };
}

export function hasLocalReporterTokens(): boolean {
  return false;
}

export async function fetchMyBugReports(): Promise<MyBugReportsResponse | null> {
  return null;
}

export async function markMyBugReportsSeen(_ids?: string[]): Promise<boolean> {
  return false;
}

export async function submitBugFollowup(
  _bugId: string,
  _payload: BugFollowupSubmission,
): Promise<BugFollowupResult> {
  return { ok: false, error: 'Follow-ups are only available on mycad.space.' };
}

export function onMyBugReportsChanged(_listener: () => void): () => void {
  return () => {};
}

/** No-op in open-source Kerno; overridden in mycad.space to refresh badges. */
export function notifyBugReportSubmitted(): void {
  // no-op
}
