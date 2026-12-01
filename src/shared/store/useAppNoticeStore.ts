import { create } from "zustand";

export type AppNoticeKind = "user-banned" | "ip-banned" | "room-closed";

export interface AppNotice {
  kind: AppNoticeKind;
  message: string;
}

interface AppNoticeState {
  notice: AppNotice | null;
  showNotice: (notice: AppNotice) => void;
  clearNotice: () => void;
}

export const useAppNoticeStore = create<AppNoticeState>()((set) => ({
  notice: null,
  showNotice: (notice) => set({ notice }),
  clearNotice: () => set({ notice: null }),
}));
