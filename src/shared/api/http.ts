import { API_BASE_URL } from "../config/env";
import { handleAccessRejection } from "../auth/accessRejection";
import { useAuthStore } from "../auth/useAuthStore";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const errorGuidance: Record<string, { fallback: string; next: string }> = {
  USER_NOT_FOUND: { fallback: "사용자를 찾을 수 없습니다.", next: "아이디를 확인해 주세요." },
  INVALID_PASSWORD: { fallback: "비밀번호가 일치하지 않습니다.", next: "비밀번호를 다시 확인해 주세요." },
  ID_ALREADY_EXISTS: { fallback: "이미 사용 중인 아이디입니다.", next: "다른 아이디를 입력해 주세요." },
  INVALID_PASSWORD_CONFIRMATION: { fallback: "비밀번호가 일치하지 않습니다.", next: "비밀번호와 확인란을 다시 확인해 주세요." },
  USER_ALREADY_DELETED: { fallback: "이미 탈퇴한 사용자입니다.", next: "다른 계정으로 로그인해 주세요." },
  UNAUTHORIZED: { fallback: "로그인이 필요합니다.", next: "로그인 후 다시 시도해 주세요." },
  INVALID_REQUEST: { fallback: "요청이 유효하지 않습니다.", next: "입력한 내용을 확인해 주세요." },
  VALIDATION_FAILED: { fallback: "입력한 내용을 확인해 주세요.", next: "" },
  ROOM_NOT_FOUND: { fallback: "방을 찾을 수 없습니다.", next: "로비에서 방 목록을 다시 확인해 주세요." },
  MAP_NOT_FOUND: { fallback: "맵을 찾을 수 없습니다.", next: "맵 목록을 다시 확인해 주세요." },
  ROOM_ALREADY_EXISTS: { fallback: "이미 존재하는 방 이름입니다.", next: "다른 방 이름을 입력해 주세요." },
  ROOM_FULL: { fallback: "방이 가득 찼습니다.", next: "다른 방을 선택해 주세요." },
  USER_BANNED: { fallback: "이용이 제한된 계정입니다.", next: "문의가 필요하면 운영자에게 연락해 주세요." },
  IP_BANNED: { fallback: "현재 접속한 IP에서는 서비스를 이용할 수 없습니다.", next: "문의가 필요하면 운영자에게 연락해 주세요." },
  ADMIN_REQUIRED: { fallback: "관리자 권한이 필요합니다.", next: "관리자 계정으로 로그인해 주세요." },
  ADMIN_PROTECTED: { fallback: "관리자 계정은 차단할 수 없습니다.", next: "" },
};

export function isReadableMessage(message: unknown): message is string {
  return typeof message === "string" && message.trim().length > 0 &&
    message.length <= 300 && /[가-힣]/u.test(message) &&
    !/[{}<>]|[A-Z]{2,}_[A-Z_]+|\b(?:Exception|stack trace|SQL|SELECT)\b/iu.test(message);
}

export function resolveErrorMessage(status: number, code: string | undefined, rawMessage: unknown) {
  const hint = code && Object.prototype.hasOwnProperty.call(errorGuidance, code)
    ? errorGuidance[code]
    : undefined;
  return status >= 500
    ? "서버에 문제가 발생했습니다. 잠시 후 다시 시도해 주세요."
    : hint
        ? `${isReadableMessage(rawMessage) ? rawMessage.trim() : hint.fallback}${hint.next ? ` ${hint.next}` : ""}`
        : isReadableMessage(rawMessage)
          ? rawMessage.trim()
          : "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
}

export async function throwApiError(response: Response): Promise<never> {
  const raw = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = null;
  }
  const data = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as { errorCode?: unknown; message?: unknown }
    : null;
  const code = typeof data?.errorCode === "string" ? data.errorCode : undefined;
  const message = resolveErrorMessage(response.status, code, data?.message);
  handleAccessRejection(code, message);
  throw new ApiError(response.status, message, code);
}

function buildHeaders(init?: RequestInit) {
  const headers = new Headers(init?.headers ?? {});
  const token = useAuthStore.getState().accessToken;

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  if (!(init?.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return headers;
}

function syncAuthorizationHeader(response: Response) {
  const authorization = response.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return;
  }

  useAuthStore.getState().setAccessToken(authorization.replace("Bearer ", ""));
}

export async function apiFetch(path: string, init?: RequestInit) {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: buildHeaders(init),
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new ApiError(0, "서버에 연결할 수 없습니다. 연결 상태를 확인한 후 다시 시도해 주세요.");
    }
    throw error;
  }

  syncAuthorizationHeader(response);
  return response;
}

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init);

  if (!response.ok) {
    await throwApiError(response);
  }

  return (await response.json()) as T;
}

export async function requestVoid(path: string, init?: RequestInit): Promise<void> {
  const response = await apiFetch(path, init);

  if (!response.ok) {
    await throwApiError(response);
  }
}
