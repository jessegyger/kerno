import { create } from 'zustand';

export type BugReportTab = 'new' | 'mine';

interface BugReportWindowState {
  open: boolean;
  activeTab: BugReportTab;
  /** Temporarily hides the bug window for ~2 frames while capturing a screenshot or clip. */
  hiddenForCapture: boolean;
  openBugReport: (tab?: BugReportTab) => void;
  setActiveTab: (tab: BugReportTab) => void;
  closeBugReport: () => void;
  toggleBugReport: (tab?: BugReportTab) => void;
  setHiddenForCapture: (hidden: boolean) => void;
}

export const useBugReportStore = create<BugReportWindowState>((set) => ({
  open: false,
  activeTab: 'new',
  hiddenForCapture: false,
  openBugReport: (tab = 'new') => set({ open: true, activeTab: tab, hiddenForCapture: false }),
  setActiveTab: (activeTab) => set({ activeTab }),
  closeBugReport: () => set({ open: false, hiddenForCapture: false }),
  toggleBugReport: (tab) =>
    set((s) =>
      s.open
        ? { open: false, hiddenForCapture: false }
        : { open: true, activeTab: tab ?? 'new', hiddenForCapture: false },
    ),
  setHiddenForCapture: (hidden) => set({ hiddenForCapture: hidden }),
}));
