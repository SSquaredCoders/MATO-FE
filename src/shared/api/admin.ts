import { requestJson, requestVoid } from "./http";
import type {
  AdminBanRequest,
  AdminIpBan,
  AdminIpBanRequest,
  AdminMap,
  AdminMapVersion,
  AdminPage,
  AdminUser,
  RoomSummary,
} from "../types/contracts";

interface PageOptions {
  page: number;
  size: number;
}

function pageQuery({ page, size }: PageOptions, extra: Record<string, string | undefined> = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(extra)) {
    if (value?.trim()) {
      query.set(key, value.trim());
    }
  }
  query.set("page", String(page));
  query.set("size", String(size));
  return query.toString();
}

export function fetchAdminUsers(options: PageOptions & { q?: string }) {
  return requestJson<AdminPage<AdminUser>>(`/api/admin/users?${pageQuery(options, { q: options.q })}`);
}

export function banAdminUser(userId: number, request: AdminBanRequest) {
  return requestJson<AdminUser>(`/api/admin/users/${userId}/ban`, {
    method: "PUT",
    body: JSON.stringify(request),
  });
}

export function unbanAdminUser(userId: number) {
  return requestJson<AdminUser>(`/api/admin/users/${userId}/ban`, {
    method: "DELETE",
  });
}

export function fetchAdminIpBans(options: PageOptions) {
  return requestJson<AdminPage<AdminIpBan>>(`/api/admin/ip-bans?${pageQuery(options)}`);
}

export function createAdminIpBan(request: AdminIpBanRequest) {
  return requestJson<AdminIpBan>("/api/admin/ip-bans", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

export function deleteAdminIpBan(banId: number) {
  return requestVoid(`/api/admin/ip-bans/${banId}`, {
    method: "DELETE",
  });
}

export function fetchAdminMaps(options: PageOptions & { version: AdminMapVersion; q?: string }) {
  return requestJson<AdminPage<AdminMap>>(
    `/api/admin/maps?${pageQuery(options, { version: options.version, q: options.q })}`,
  );
}

export function deleteAdminMap(mapId: number, version: AdminMapVersion) {
  return requestVoid(`/api/admin/maps/${mapId}?version=${version}`, {
    method: "DELETE",
  });
}

export function fetchAdminRooms() {
  return requestJson<RoomSummary[]>("/api/admin/rooms");
}

export function closeAdminRoom(roomName: string) {
  return requestVoid(`/api/admin/rooms/${encodeURIComponent(roomName)}`, {
    method: "DELETE",
  });
}
