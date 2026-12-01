import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

interface SessionState {
  currentNickname: string;
  setCurrentNickname: (nickname: string) => void;
  initialHintPreferences: Record<string, boolean>;
  setInitialHintPreference: (roomName: string, nickname: string, enabled: boolean) => void;
}

export const useSessionStore = create<SessionState>()(
  persist(
    (set) => ({
      currentNickname: "",
      setCurrentNickname: (nickname) => set({ currentNickname: nickname.trim() }),
      initialHintPreferences: {},
      setInitialHintPreference: (roomName, nickname, enabled) => set((state) => ({
        initialHintPreferences: {
          ...state.initialHintPreferences,
          [JSON.stringify([roomName, nickname.trim()])]: enabled,
        },
      })),
    }),
    {
      name: "mato-room-preferences",
      storage: createJSONStorage(() => sessionStorage),
      partialize: ({ initialHintPreferences }) => ({ initialHintPreferences }),
    },
  ),
);
