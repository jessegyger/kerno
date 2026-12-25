import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bug,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Loader2,
  Monitor,
  Paperclip,
  Send,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  BUG_DESCRIPTION_MAX_CHARS,
  BUG_KRNO_MAX_BYTES,
  BUG_REPORT_CLOUD_ENABLED,
  BUG_SCREENSHOT_MAX_BYTES,
  notifyBugReportSubmitted,
  submitBugReport,
} from '../cloud/bugReport';
import { formatBytes } from '../cloud/plans';
import { useCloudStore } from '../cloud/cloudStore';
import { useDocumentStore } from '../core/commands/store';
import {
  collectBugDiagnostics,
  type BugDiagnosticsSnapshot,
} from '../core/diagnostics/bugLogs';
import { serializeGcad } from '../core/document/format';
import { sanitizeFileName } from '../core/io/fileActions';
import { useKernelStore } from '../kernel/client';
import { GEOMETRY_EPOCH } from '../kernel/geometryVersion';
import { usePerfLogStore } from '../session/perfLogStore';
import { useToolCoordinator } from '../session/toolCoordinator';
import { useSketchStore } from '../sketch/store';
import { captureAiViewport } from '../viewport/thumbnailCapture';
import { APP_VERSION, KERNEL_VERSION } from './BuildStamp';
import { useBugReportStore } from './bugReportStore';
import { cssVar } from './theme';
import { useToastStore } from './Toast';
import { ToolHudShell } from './ToolHudShell';

interface CapturedScreenshot {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  dataBase64: string;
  dataUrl: string;
  width: number;
  height: number;
  bytes: number;
  source: 'tab' | 'viewport' | 'paste';
}

const MAX_SCREENSHOT_DIM = 1600;
const JPEG_QUALITY = 0.85;

function waitFrames(count = 2): Promise<void> {
  return new Promise((resolve) => {
    let left = count;
    const tick = () => {
      left -= 1;
      if (left <= 0) {
        window.setTimeout(resolve, 40);
      } else {
        window.requestAnimationFrame(tick);
      }
    };
    window.requestAnimationFrame(tick);
  });
}

function estimateBase64Bytes(b64: string): number {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  return Math.floor((clean.length * 3) / 4);
}

function reencodeCanvasToJpeg(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  sourceKind: 'tab' | 'viewport' | 'paste',
): CapturedScreenshot | null {
  if (srcW <= 0 || srcH <= 0) return null;
  const scale = Math.min(1, MAX_SCREENSHOT_DIM / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#101114';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);

  let quality = JPEG_QUALITY;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  let bytes = estimateBase64Bytes(dataBase64);

  while (bytes > BUG_SCREENSHOT_MAX_BYTES && quality > 0.35) {
    quality = Math.max(0.35, quality - 0.15);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    bytes = estimateBase64Bytes(dataBase64);
  }
  if (bytes > BUG_SCREENSHOT_MAX_BYTES) return null;

  return {
    mimeType: 'image/jpeg',
    dataBase64,
    dataUrl,
    width: w,
    height: h,
    bytes,
    source: sourceKind,
  };
}

async function captureImageBlobToScreenshot(
  blob: Blob,
  sourceKind: 'tab' | 'viewport' | 'paste',
): Promise<CapturedScreenshot | null> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode pasted image.'));
      el.src = objectUrl;
    });
    return reencodeCanvasToJpeg(img, img.naturalWidth, img.naturalHeight, sourceKind);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function captureCurrentTabScreenshot(): Promise<CapturedScreenshot | null> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
    return null;
  }
  const constraints: MediaStreamConstraints & { preferCurrentTab?: boolean } = {
    video: { displaySurface: 'browser' } as MediaTrackConstraints,
    audio: false,
    preferCurrentTab: true,
  };
  const stream = await navigator.mediaDevices.getDisplayMedia(constraints);
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => {
        void video.play().then(() => resolve()).catch(reject);
      };
      video.onerror = () => reject(new Error('Video capture failed.'));
    });
    await waitFrames(1);
    return reencodeCanvasToJpeg(video, video.videoWidth, video.videoHeight, 'tab');
  } finally {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  }
}

function buildDiagnosticsSnapshot(): BugDiagnosticsSnapshot {
  const doc = useDocumentStore.getState().document;
  const kernel = useKernelStore.getState();
  const perfEntries = usePerfLogStore.getState().entries;
  const activeTool = useToolCoordinator.getState().activeToolId;
  const sketchState = useSketchStore.getState();
  const featureById = new Map(doc.features.map((f) => [f.id, f]));
  const featureIssues = kernel.features
    .filter((f) => f.status === 'error' || f.status === 'warning')
    .map((f) => {
      const node = featureById.get(f.id);
      return {
        id: f.id,
        name: node?.name ?? f.id,
        type: node?.type ?? 'unknown',
        status: f.status,
        message: f.statusMessage,
      };
    });
  const sketchCount = doc.features.filter((f) => f.type === 'sketch').length;
  const activeSketchId = sketchState.sketchId ?? null;

  return collectBugDiagnostics({
    appVersion: APP_VERSION,
    kernelVersion: KERNEL_VERSION,
    geometryEpoch: GEOMETRY_EPOCH,
    designName: doc.name,
    featureCount: doc.features.length,
    bodyCount: kernel.solids.length,
    sketchCount,
    activeTool,
    kernelStatus: kernel.status,
    kernelError: kernel.errorMessage,
    kernelMemoryMb: kernel.memoryUsedMb > 0 ? kernel.memoryUsedMb : null,
    computeBackend: kernel.computeBackend,
    activeSketchId,
    featureIssues,
    recentPerf: perfEntries.slice(0, 12).map((e) => ({
      engine: e.engine,
      op: e.op,
      ms: e.ms,
      detail: e.detail,
    })),
  });
}

function downloadJsonFile(obj: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const BugReportWindow: React.FC = () => {
  const open = useBugReportStore((s) => s.open);
  const hiddenForCapture = useBugReportStore((s) => s.hiddenForCapture);
  const closeBugReport = useBugReportStore((s) => s.closeBugReport);
  const setHiddenForCapture = useBugReportStore((s) => s.setHiddenForCapture);

  const user = useCloudStore((s) => s.user);
  const doc = useDocumentStore((s) => s.document);
  const showToast = useToastStore((s) => s.show);

  const [description, setDescription] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [attachKrno, setAttachKrno] = useState(false);
  const [screenshot, setScreenshot] = useState<CapturedScreenshot | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [confirmNoKrno, setConfirmNoKrno] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [diagSnapshot, setDiagSnapshot] = useState<BugDiagnosticsSnapshot | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Refresh diagnostics snapshot whenever window opens
  useEffect(() => {
    if (!open) return;
    setDiagSnapshot(buildDiagnosticsSnapshot());
    setSubmitError(null);
    setConfirmNoKrno(false);
  }, [open]);

  // Compute serialized .krno size only while window is open
  const krnoInfo = useMemo(() => {
    if (!open) {
      return { filename: 'design.krno', json: '', bytes: 0, hasContent: false, tooLarge: false };
    }
    const json = serializeGcad(doc);
    const bytes = new TextEncoder().encode(json).byteLength;
    const stem = sanitizeFileName(doc.name, 'design');
    const filename = stem.toLowerCase().endsWith('.krno') ? stem : `${stem}.krno`;
    return {
      filename,
      json,
      bytes,
      hasContent: doc.features.length > 0,
      tooLarge: bytes > BUG_KRNO_MAX_BYTES,
    };
  }, [open, doc]);

  // Support Ctrl+V image paste while the Bug Report window is open
  useEffect(() => {
    if (!open) return;
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (!file) continue;
          event.preventDefault();
          void captureImageBlobToScreenshot(file, 'paste')
            .then((shot) => {
              if (shot) {
                setScreenshot(shot);
                setSubmitError(null);
                showToast('Screenshot pasted');
              } else {
                setSubmitError('Pasted image is too large (max 2 MB).');
              }
            })
            .catch(() => {
              setSubmitError('Could not read pasted image.');
            });
          return;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, showToast]);

  const handleCaptureViewport = useCallback(async () => {
    setCapturing(true);
    setSubmitError(null);
    try {
      const snap = await captureAiViewport('current');
      if (!snap) {
        setSubmitError('3D viewport snapshot is not available right now.');
        return;
      }
      const dataUrl = `data:${snap.mimeType};base64,${snap.data}`;
      const bytes = estimateBase64Bytes(snap.data);
      if (bytes > BUG_SCREENSHOT_MAX_BYTES) {
        const res = await fetch(dataUrl);
        const reencoded = await captureImageBlobToScreenshot(await res.blob(), 'viewport');
        if (!reencoded) {
          setSubmitError('Captured viewport image exceeded 2 MB limit.');
          return;
        }
        setScreenshot(reencoded);
      } else {
        setScreenshot({
          mimeType: snap.mimeType,
          dataBase64: snap.data,
          dataUrl,
          width: snap.width,
          height: snap.height,
          bytes,
          source: 'viewport',
        });
      }
    } catch {
      setSubmitError('Could not capture 3D viewport.');
    } finally {
      setCapturing(false);
    }
  }, []);

  const handleCaptureTab = useCallback(async () => {
    setCapturing(true);
    setSubmitError(null);
    setLightboxOpen(false);
    setHiddenForCapture(true);
    try {
      await waitFrames(2);
      const tabShot = await captureCurrentTabScreenshot();
      if (tabShot) {
        setScreenshot(tabShot);
        return;
      }
      // Browser does not support getDisplayMedia (e.g. mobile Safari): fall back to 3D viewport
      const snap = await captureAiViewport('current');
      if (snap) {
        const dataUrl = `data:${snap.mimeType};base64,${snap.data}`;
        setScreenshot({
          mimeType: snap.mimeType,
          dataBase64: snap.data,
          dataUrl,
          width: snap.width,
          height: snap.height,
          bytes: estimateBase64Bytes(snap.data),
          source: 'viewport',
        });
        showToast('Captured 3D viewport (tab capture unavailable in this browser)');
      } else {
        setSubmitError('Screen capture is unavailable in this browser. Try pasting a screenshot (Ctrl+V).');
      }
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        setSubmitError('Screen capture was cancelled. You can also capture the 3D viewport or paste (Ctrl+V).');
      } else {
        setSubmitError('Screen capture failed. Try "3D Viewport" or paste a screenshot (Ctrl+V).');
      }
    } finally {
      setHiddenForCapture(false);
      setCapturing(false);
    }
  }, [setHiddenForCapture, showToast]);

  const executeSubmit = useCallback(
    async (includeKrno: boolean) => {
      const trimmed = description.trim();
      if (!trimmed) {
        setSubmitError('Please describe what went wrong before submitting.');
        textareaRef.current?.focus();
        return;
      }
      if (trimmed.length > BUG_DESCRIPTION_MAX_CHARS) {
        setSubmitError(`Description must be ${BUG_DESCRIPTION_MAX_CHARS} characters or fewer.`);
        return;
      }
      const trimmedEmail = contactEmail.trim();
      if (!user && trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        setSubmitError('Please enter a valid email address or leave it blank.');
        return;
      }
      if (includeKrno && krnoInfo.tooLarge) {
        setSubmitError(`This .krno file (${formatBytes(krnoInfo.bytes)}) exceeds the 5 MB attachment limit.`);
        return;
      }

      setSubmitting(true);
      setSubmitError(null);
      setConfirmNoKrno(false);
      const freshDiag = buildDiagnosticsSnapshot();
      setDiagSnapshot(freshDiag);

      try {
        const res = await submitBugReport({
          description: trimmed,
          contactEmail: !user && trimmedEmail ? trimmedEmail : undefined,
          website: honeypot || undefined,
          diagnostics: freshDiag,
          screenshot: screenshot
            ? { mimeType: screenshot.mimeType, dataBase64: screenshot.dataBase64 }
            : null,
          krno: includeKrno ? { filename: krnoInfo.filename, json: krnoInfo.json } : null,
        });
        if (!res.ok) {
          setSubmitError(res.error || 'Could not submit bug report. Please try again.');
          return;
        }
        setSubmittedId(res.id ?? 'submitted');
        notifyBugReportSubmitted();
        showToast('Bug report submitted — thank you!');
      } catch {
        setSubmitError('Network error while submitting bug report.');
      } finally {
        setSubmitting(false);
      }
    },
    [description, contactEmail, user, honeypot, screenshot, krnoInfo, showToast],
  );

  const handleSubmitClick = () => {
    const trimmed = description.trim();
    if (!trimmed) {
      setSubmitError('Please describe what went wrong before submitting.');
      textareaRef.current?.focus();
      return;
    }
    // Remind the user if they didn't attach the .krno file so nobody forgets
    if (!attachKrno && krnoInfo.hasContent && !krnoInfo.tooLarge && !confirmNoKrno) {
      setSubmitError(null);
      setConfirmNoKrno(true);
      return;
    }
    void executeSubmit(attachKrno);
  };

  const handleReset = () => {
    setDescription('');
    setScreenshot(null);
    setAttachKrno(false);
    setConfirmNoKrno(false);
    setSubmitError(null);
    setSubmittedId(null);
    setDiagSnapshot(buildDiagnosticsSnapshot());
  };

  const handleDownloadBundle = () => {
    const freshDiag = buildDiagnosticsSnapshot();
    setDiagSnapshot(freshDiag);
    downloadJsonFile(
      {
        description: description.trim(),
        contactEmail: user ? user.email : contactEmail.trim() || null,
        diagnostics: freshDiag,
        ...(attachKrno && !krnoInfo.tooLarge ? { krnoFilename: krnoInfo.filename, krnoJson: krnoInfo.json } : {}),
        ...(screenshot ? { screenshotDataUrl: screenshot.dataUrl } : {}),
      },
      `kerno-bug-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`,
    );
    showToast('Downloaded diagnostic bundle');
  };

  const handleOpenGithubIssue = () => {
    const d = diagSnapshot ?? buildDiagnosticsSnapshot();
    const body = [
      '### What happened',
      description.trim() || '_Describe the issue here_',
      '',
      '### Environment',
      `- **Kerno:** ${d.appVersion} (${d.kernelVersion}, epoch ${d.geometryEpoch})`,
      `- **OS / Browser:** ${d.os} · ${d.browser}`,
      `- **Viewport:** ${d.viewport.width}×${d.viewport.height} @${d.viewport.dpr}x`,
      d.hardware.deviceMemoryGb ? `- **Memory:** ${d.hardware.deviceMemoryGb} GB` : null,
      d.hardware.webglRenderer ? `- **GPU:** ${d.hardware.webglRenderer}` : null,
      `- **Design:** ${d.cad.featureCount} features, ${d.cad.bodyCount} bodies`,
      '',
      '_Tip: Drag-and-drop your `.krno` file or diagnostic bundle here if helpful._',
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
    const url = `https://github.com/jessegyger/Kerno/issues/new?title=${encodeURIComponent(
      description.trim().slice(0, 80) || 'Bug report',
    )}&body=${encodeURIComponent(body)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleCopyDiag = () => {
    const d = diagSnapshot ?? buildDiagnosticsSnapshot();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(JSON.stringify(d, null, 2)).then(() => {
        setCopiedDiag(true);
        window.setTimeout(() => setCopiedDiag(false), 1500);
      });
    }
  };

  if (!open) return null;

  const diag = diagSnapshot;
  const issueCount = diag?.cad.featureIssues.length ?? 0;
  const logCount = (diag?.recentLogs.length ?? 0) + (diag?.recentToasts.length ?? 0);

  return (
    <>
      <div style={{ display: hiddenForCapture ? 'none' : 'contents' }}>
        <ToolHudShell
          category="solid"
          title="Report a Bug"
          toolId="bug-report"
          icon={<Bug size={13} />}
          as="div"
          variant="panel"
          verticalWidth={388}
          defaultHeight={540}
          minWidth={300}
          minHeight={320}
          hideNumpad
          minimizedSummary={submittedId ? 'Sent' : screenshot ? '1 screenshot' : 'Draft'}
          onClose={closeBugReport}
          closeLabel="Close bug reporter"
          closeTitle="Close bug reporter"
          dataTestId="bug-report-window"
        >
          <div
            className="gcad-tool-hud-scroll"
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') e.stopPropagation();
            }}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              paddingRight: 2,
              scrollbarWidth: 'thin',
              scrollbarColor: `${cssVar('border-strong')} transparent`,
            }}
          >
            {/* Anti-bot honeypot (invisible to real users) */}
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: -9999,
                top: -9999,
                width: 1,
                height: 1,
                overflow: 'hidden',
              }}
            >
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>

            {submittedId ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  gap: 10,
                  padding: '28px 14px',
                }}
              >
                <CheckCircle2 size={32} style={{ color: '#4ade80' }} />
                <div style={{ fontSize: 14, fontWeight: 700, color: cssVar('text') }}>
                  Bug report submitted
                </div>
                <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                  Thanks for helping improve Kerno! Your report has been saved for review.
                </div>
                <div
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 11,
                    padding: '3px 8px',
                    borderRadius: 6,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${cssVar('border')}`,
                    color: cssVar('text-muted'),
                  }}
                >
                  ID: {submittedId}
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button
                    type="button"
                    onClick={handleReset}
                    style={secondaryBtnStyle()}
                  >
                    Report Another
                  </button>
                  <button
                    type="button"
                    onClick={closeBugReport}
                    style={primaryBtnStyle()}
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Reporter identity */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${cssVar('border')}`,
                  }}
                >
                  {user ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 11, color: cssVar('text-muted') }}>Reporting as</span>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: cssVar('text'),
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={`${user.name} (${user.email})`}
                      >
                        {user.name ? `${user.name} · ` : ''}
                        {user.email}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: cssVar('text-muted') }}>
                          Not signed in
                        </span>
                        <span style={{ fontSize: 10.5, color: cssVar('text-faint') }}>
                          Anonymous reports welcome
                        </span>
                      </div>
                      <input
                        type="email"
                        value={contactEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                        placeholder="Email for follow-up (optional)"
                        maxLength={254}
                        style={{
                          width: '100%',
                          boxSizing: 'border-box',
                          padding: '6px 8px',
                          borderRadius: 6,
                          border: `1px solid ${cssVar('border-strong')}`,
                          background: cssVar('surface-solid'),
                          color: cssVar('text'),
                          fontSize: 12,
                          outline: 'none',
                          fontFamily: 'inherit',
                        }}
                      />
                    </>
                  )}
                </div>

                {/* Problem description */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <label
                      htmlFor="kerno-bug-description"
                      style={{ fontSize: 11.5, fontWeight: 600, color: cssVar('text') }}
                    >
                      What went wrong?
                    </label>
                    <span
                      style={{
                        fontSize: 10.5,
                        color:
                          description.length > BUG_DESCRIPTION_MAX_CHARS - 200
                            ? '#fbbf24'
                            : cssVar('text-faint'),
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {description.length} / {BUG_DESCRIPTION_MAX_CHARS}
                    </span>
                  </div>
                  <textarea
                    id="kerno-bug-description"
                    ref={textareaRef}
                    rows={4}
                    maxLength={BUG_DESCRIPTION_MAX_CHARS}
                    value={description}
                    onChange={(e) => {
                      setDescription(e.target.value);
                      if (submitError) setSubmitError(null);
                    }}
                    placeholder="Steps to reproduce, what you expected, and what actually happened..."
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      resize: 'vertical',
                      minHeight: 84,
                      maxHeight: 220,
                      padding: '8px 9px',
                      borderRadius: 8,
                      border: `1px solid ${cssVar('border-strong')}`,
                      background: cssVar('surface-solid'),
                      color: cssVar('text'),
                      fontSize: 12,
                      lineHeight: 1.45,
                      outline: 'none',
                      fontFamily: 'inherit',
                      scrollbarWidth: 'thin',
                      scrollbarColor: `${cssVar('border-strong')} transparent`,
                    }}
                  />
                </div>

                {/* Screenshot section */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${cssVar('border')}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: cssVar('text') }}>
                      Screenshot
                    </span>
                    <span style={{ fontSize: 10, color: cssVar('text-faint'), display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <ClipboardPaste size={10} />
                      or Ctrl+V to paste
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    <button
                      type="button"
                      disabled={capturing}
                      onClick={() => void handleCaptureTab()}
                      title="Hides this window briefly and captures the whole Kerno tab (including HUDs and error messages)"
                      style={secondaryBtnStyle(capturing)}
                    >
                      {capturing ? <Loader2 size={12} /> : <Monitor size={12} />}
                      <span>{screenshot ? 'Retake Tab' : 'Capture Tab'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={capturing}
                      onClick={() => void handleCaptureViewport()}
                      title="Captures just the 3D viewport (no browser prompt)"
                      style={secondaryBtnStyle(capturing)}
                    >
                      <Camera size={12} />
                      <span>3D Viewport</span>
                    </button>
                  </div>
                  {screenshot ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        marginTop: 2,
                        padding: 6,
                        borderRadius: 7,
                        background: cssVar('surface-solid'),
                        border: `1px solid ${cssVar('border')}`,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setLightboxOpen(true)}
                        title="Click to inspect full screenshot"
                        style={{
                          position: 'relative',
                          padding: 0,
                          border: `1px solid ${cssVar('border-strong')}`,
                          borderRadius: 5,
                          overflow: 'hidden',
                          cursor: 'pointer',
                          background: '#101114',
                          flexShrink: 0,
                        }}
                      >
                        <img
                          src={screenshot.dataUrl}
                          alt="Attached bug screenshot preview"
                          style={{ display: 'block', width: 76, height: 48, objectFit: 'cover' }}
                        />
                        <span
                          style={{
                            position: 'absolute',
                            right: 3,
                            bottom: 3,
                            width: 16,
                            height: 16,
                            borderRadius: 4,
                            background: 'rgba(0,0,0,0.65)',
                            color: '#fff',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <ZoomIn size={10} />
                        </span>
                      </button>
                      <div style={{ flex: 1, minWidth: 0, fontSize: 11, color: cssVar('text-muted') }}>
                        <div style={{ color: cssVar('text'), fontWeight: 600 }}>
                          {screenshot.source === 'tab'
                            ? 'Full tab screenshot'
                            : screenshot.source === 'viewport'
                              ? '3D viewport snapshot'
                              : 'Pasted screenshot'}
                        </div>
                        <div style={{ fontSize: 10.5 }}>
                          {screenshot.width}×{screenshot.height} · {formatBytes(screenshot.bytes)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setScreenshot(null)}
                        title="Remove screenshot"
                        aria-label="Remove screenshot"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 24,
                          height: 24,
                          borderRadius: 6,
                          border: `1px solid ${cssVar('border')}`,
                          background: 'transparent',
                          color: cssVar('text-muted'),
                          cursor: 'pointer',
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ) : null}
                </div>

                {/* Opt-in .krno attachment */}
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${attachKrno ? cssVar('accent-border') : cssVar('border')}`,
                    cursor: krnoInfo.tooLarge ? 'not-allowed' : 'pointer',
                    opacity: krnoInfo.tooLarge ? 0.6 : 1,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={attachKrno}
                    disabled={krnoInfo.tooLarge}
                    onChange={(e) => {
                      setAttachKrno(e.target.checked);
                      if (e.target.checked) setConfirmNoKrno(false);
                    }}
                    style={{ marginTop: 2, accentColor: cssVar('accent') }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: cssVar('text'),
                      }}
                    >
                      <Paperclip size={11.5} style={{ color: cssVar('accent'), flexShrink: 0 }} />
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Attach {krnoInfo.filename}
                      </span>
                      <span style={{ fontSize: 10.5, fontWeight: 500, color: cssVar('text-muted'), flexShrink: 0 }}>
                        ({formatBytes(krnoInfo.bytes)})
                      </span>
                    </div>
                    <div style={{ fontSize: 10.5, color: cssVar('text-muted'), marginTop: 2, lineHeight: 1.35 }}>
                      {krnoInfo.tooLarge
                        ? 'Exceeds the 5 MB limit — please simplify or share a smaller repro.'
                        : 'Optional. Visible only to the site admin to reproduce your issue.'}
                    </div>
                  </div>
                </label>

                {/* Diagnostics & logs collapsible preview */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    borderRadius: 8,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${cssVar('border')}`,
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setShowDiagnostics((v) => !v)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      width: '100%',
                      padding: '7px 10px',
                      border: 'none',
                      background: 'transparent',
                      color: cssVar('text-muted'),
                      fontSize: 11,
                      cursor: 'pointer',
                      textAlign: 'left',
                      fontFamily: 'inherit',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      {showDiagnostics ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <FileCode2 size={11.5} />
                      <span style={{ fontWeight: 600, color: cssVar('text') }}>Diagnostics &amp; logs</span>
                    </span>
                    <span
                      style={{
                        fontSize: 10,
                        color: cssVar('text-faint'),
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {diag
                        ? `${diag.os} · ${diag.browser.split(' ')[0]} · ${issueCount} err · ${logCount} logs`
                        : 'Auto-attached'}
                    </span>
                  </button>
                  {showDiagnostics && diag ? (
                    <div
                      style={{
                        borderTop: `1px solid ${cssVar('border')}`,
                        padding: '8px 10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 4,
                          fontSize: 10,
                          color: cssVar('text-muted'),
                        }}
                      >
                        <span style={diagChipStyle()}>Kerno {diag.appVersion}</span>
                        <span style={diagChipStyle()}>{diag.kernelVersion}</span>
                        <span style={diagChipStyle()}>Epoch {diag.geometryEpoch}</span>
                        <span style={diagChipStyle()}>{diag.os}</span>
                        <span style={diagChipStyle()}>{diag.browser}</span>
                        {diag.hardware.deviceMemoryGb ? (
                          <span style={diagChipStyle()}>{diag.hardware.deviceMemoryGb} GB RAM</span>
                        ) : null}
                        {diag.hardware.jsHeapUsedMb !== null ? (
                          <span style={diagChipStyle()}>
                            Heap {diag.hardware.jsHeapUsedMb}
                            {diag.hardware.jsHeapLimitMb ? `/${diag.hardware.jsHeapLimitMb}` : ''} MB
                          </span>
                        ) : null}
                        {diag.hardware.cpuCores ? (
                          <span style={diagChipStyle()}>{diag.hardware.cpuCores} cores</span>
                        ) : null}
                        {diag.hardware.webglRenderer ? (
                          <span style={diagChipStyle()}>{diag.hardware.webglRenderer}</span>
                        ) : null}
                        <span style={diagChipStyle()}>
                          {diag.viewport.width}×{diag.viewport.height} @{diag.viewport.dpr}x
                        </span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          onClick={handleCopyDiag}
                          style={{
                            ...secondaryBtnStyle(),
                            padding: '3px 7px',
                            fontSize: 10.5,
                          }}
                        >
                          <Copy size={10.5} />
                          <span>{copiedDiag ? 'Copied' : 'Copy JSON'}</span>
                        </button>
                      </div>
                      <pre
                        style={{
                          margin: 0,
                          maxHeight: 140,
                          overflow: 'auto',
                          padding: 7,
                          borderRadius: 6,
                          background: cssVar('surface-solid'),
                          border: `1px solid ${cssVar('border')}`,
                          color: cssVar('text-muted'),
                          fontSize: 10,
                          lineHeight: 1.35,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          scrollbarWidth: 'thin',
                          scrollbarColor: `${cssVar('border-strong')} transparent`,
                        }}
                      >
                        {JSON.stringify(diag, null, 2)}
                      </pre>
                    </div>
                  ) : null}
                </div>

                {/* Inline reminder if submitting without .krno attached */}
                {confirmNoKrno ? (
                  <div
                    role="alert"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: '9px 10px',
                      borderRadius: 8,
                      background: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.42)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                      <AlertTriangle size={14} style={{ color: '#fbbf24', flexShrink: 0, marginTop: 1 }} />
                      <div style={{ fontSize: 11.5, color: cssVar('text'), lineHeight: 1.4 }}>
                        <strong>Attach {krnoInfo.filename}?</strong> Including your design (
                        {formatBytes(krnoInfo.bytes)}) makes bugs much faster to reproduce and fix.
                        Only the site admin can view it.
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setConfirmNoKrno(false)}
                        style={secondaryBtnStyle(submitting)}
                      >
                        Back
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void executeSubmit(false)}
                        style={secondaryBtnStyle(submitting)}
                      >
                        Submit Without File
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          setAttachKrno(true);
                          void executeSubmit(true);
                        }}
                        style={primaryBtnStyle(submitting)}
                      >
                        <Paperclip size={12} />
                        <span>Attach &amp; Submit</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {submitError ? (
                  <div
                    role="alert"
                    style={{
                      padding: '7px 10px',
                      borderRadius: 7,
                      background: 'rgba(239, 68, 68, 0.12)',
                      border: `1px solid ${cssVar('danger-border')}`,
                      color: cssVar('danger'),
                      fontSize: 11.5,
                      lineHeight: 1.35,
                    }}
                  >
                    {submitError}
                  </div>
                ) : null}

                {/* Footer actions */}
                {!confirmNoKrno ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      paddingTop: 2,
                    }}
                  >
                    {BUG_REPORT_CLOUD_ENABLED ? (
                      <>
                        <button
                          type="button"
                          onClick={handleDownloadBundle}
                          title="Save a local copy of this diagnostic report"
                          style={secondaryBtnStyle(submitting)}
                        >
                          <Download size={12} />
                          <span>Save JSON</span>
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={handleSubmitClick}
                          style={primaryBtnStyle(submitting)}
                        >
                          {submitting ? <Loader2 size={12} /> : <Send size={12} />}
                          <span>{submitting ? 'Submitting…' : 'Submit Bug Report'}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={handleDownloadBundle}
                          style={secondaryBtnStyle()}
                        >
                          <Download size={12} />
                          <span>Download Bundle</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenGithubIssue}
                          style={primaryBtnStyle()}
                        >
                          <ExternalLink size={12} />
                          <span>Open GitHub Issue</span>
                        </button>
                      </>
                    )}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </ToolHudShell>
      </div>

      {/* Full-screen screenshot lightbox */}
      {lightboxOpen && screenshot ? (
        <div
          role="dialog"
          aria-label="Screenshot preview"
          onClick={() => setLightboxOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10050,
            background: 'rgba(10, 11, 14, 0.86)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            gap: 12,
          }}
        >
          <img
            src={screenshot.dataUrl}
            alt="Full bug report screenshot"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '92vw',
              maxHeight: '80vh',
              borderRadius: 10,
              border: `1px solid ${cssVar('border-strong')}`,
              boxShadow: '0 24px 64px rgba(0,0,0,0.65)',
              objectFit: 'contain',
              background: '#101114',
            }}
          />
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ display: 'flex', alignItems: 'center', gap: 8 }}
          >
            <button
              type="button"
              onClick={() => void handleCaptureTab()}
              style={secondaryBtnStyle()}
            >
              <Monitor size={12} />
              <span>Retake Tab</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setScreenshot(null);
                setLightboxOpen(false);
              }}
              style={secondaryBtnStyle()}
            >
              <Trash2 size={12} />
              <span>Remove</span>
            </button>
            <button
              type="button"
              onClick={() => setLightboxOpen(false)}
              style={primaryBtnStyle()}
            >
              <X size={12} />
              <span>Close</span>
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
};

function primaryBtnStyle(disabled = false): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    padding: '6px 11px',
    borderRadius: 7,
    border: `1px solid ${cssVar('accent')}`,
    background: cssVar('accent'),
    color: cssVar('accent-text'),
    fontSize: 11.5,
    fontWeight: 600,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.55 : 1,
    fontFamily: 'inherit',
  };
}

function secondaryBtnStyle(disabled = false): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    padding: '5px 9px',
    borderRadius: 7,
    border: `1px solid ${cssVar('border-strong')}`,
    background: cssVar('surface-solid'),
    color: cssVar('text'),
    fontSize: 11.5,
    fontWeight: 500,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.55 : 1,
    fontFamily: 'inherit',
  };
}

function diagChipStyle(): React.CSSProperties {
  return {
    padding: '2px 6px',
    borderRadius: 5,
    background: cssVar('surface-solid'),
    border: `1px solid ${cssVar('border')}`,
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  };
}
