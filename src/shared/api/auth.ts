import type { AuthUser, LoginRequest, RegisterRequest } from "../auth/types";
import { apiFetch, requestJson, requestVoid, throwApiError } from "./http";

export function fetchCurrentUser() {
  return requestJson<AuthUser>("/api/users/me");
}

export async function loginUser(payload: LoginRequest) {
  const response = await apiFetch("/api/users/login", {
    method: "POST",
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    await throwApiError(response);
  }

  const user = (await response.json()) as AuthUser;
  const authorization = response.headers.get("Authorization");

  if (!authorization?.startsWith("Bearer ")) {
    throw new Error("로그인 정보를 확인할 수 없습니다. 다시 로그인해 주세요.");
  }

  return {
    user,
    accessToken: authorization.replace("Bearer ", ""),
  };
}

export function registerUser(payload: RegisterRequest) {
  return requestJson<AuthUser>("/api/users/register", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function logoutUser() {
  return requestVoid("/api/users/logout", {
    method: "POST",
  });
}
