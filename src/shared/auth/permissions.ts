import type { AuthUser } from "./types";

export function isAdminRole(role: string | null | undefined) {
  return role?.trim().toUpperCase().replace(/^ROLE_/, "") === "ADMIN";
}

export function isAdminUser(user: AuthUser | null | undefined) {
  return isAdminRole(user?.role);
}
