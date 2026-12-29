/**
 * Lower-right bug icon button rendered next to the build timestamp in `BuildStamp.tsx`.
 *
 * In open-source Kerno, clicking it opens the in-app Report a Bug window.
 * In `mycad.space`, Vite's `cloudOverlayPlugin` overrides this module so non-admins
 * get the same subtle Report a Bug icon while the signed-in admin gets a live open-bug
 * count badge that opens the private in-app Bug Triage window.
 */
import React from 'react';
import { Bug } from 'lucide-react';
import { useBugReportStore } from '../ui/bugReportStore';
import { cssVar } from '../ui/theme';

/**
 * Optional embedded Admin Bug Triage tab body rendered inside `BugReportWindow`.
 * Overridden by `mycad.space/src/cloud/adminBugsSlot.tsx` for signed-in admins.
 */
export const AdminTriagePanel: React.FC<{ onClose: () => void }> | null = null;

export const AdminBugsSlot: React.FC = () => {
  const open = useBugReportStore((s) => s.open);
  const toggleBugReport = useBugReportStore((s) => s.toggleBugReport);

  return (
    <button
      type="button"
      title="Report a Bug"
      aria-label="Report a Bug"
      aria-expanded={open}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => toggleBugReport()}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 20,
        height: 20,
        padding: 0,
        borderRadius: 5,
        border: 'none',
        outline: 'none',
        background: open ? cssVar('section-bg') : 'transparent',
        color: open ? cssVar('accent') : cssVar('text-muted'),
        opacity: open ? 1 : 0.78,
        cursor: 'pointer',
      }}
    >
      <Bug size={12.5} />
    </button>
  );
};
