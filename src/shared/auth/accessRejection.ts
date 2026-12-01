import { useAppNoticeStore } from "../store/useAppNoticeStore";
import { useSessionStore } from "../store/useSessionStore";
import { useAuthStore } from "./useAuthStore";

export const ACCESS_REJECTION_CODES = ["USER_BANNED", "IP_BANNED"] as const;

export function isAccessRejectionCode(code: string | null | undefined) {
  return ACCESS_REJECTION_CODES.some((candidate) => candidate === code);
}

/**
 * Surfaces account/IP bans app-wide. A banned account's session is dropped so the
 * client stops retrying with a token the server will keep rejecting; a login form
 * without a session shows the error inline instead.
 */
export function handleAccessRejection(code: string | null | undefined, message: string) {
  if (code === "USER_BANNED") {
    const { accessToken, user, clearSession } = useAuthStore.getState();
    if (!accessToken && !user) {
      return false;
    }
    clearSession();
    useSessionStore.getState().setCurrentNickname("");
    useAppNoticeStore.getState().showNotice({ kind: "user-banned", message });
    return true;
  }

  if (code === "IP_BANNED") {
    useAppNoticeStore.getState().showNotice({ kind: "ip-banned", message });
    return true;
  }

  return false;
}
