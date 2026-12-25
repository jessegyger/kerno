import { create } from 'zustand';

interface BugReportWindowState {
  open: boolean;
  /** Temporarily hides the bug window for ~2 frames while capturing a tab screenshot. */
  hiddenForCapture: boolean;
  openBugReport: () => void;
  closeBugReport: () => void;
  toggleBugReport: () => void;
  setHiddenForCapture: (hidden: boolean) => void;
}

export const useBugReportStore = create<BugReportWindowState>((set) => ({
  open: false,
  hiddenForCapture: false,
  openBugReport: () => set({ open: true, hiddenForCapture: false }),
  closeBugReport: () => set({ open: false, hiddenForCapture: false }),
  toggleBugReport: () => set((s) => ({ open: !s.open, hiddenForCapture: false })),
  setHiddenForCapture: (hidden) => set({ hiddenForCapture: hidden }),
}));
