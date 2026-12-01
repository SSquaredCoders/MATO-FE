// Real-backend integration check for the admin page. No REST mocking: every request
// hits MATO_API_URL, and disposable fixtures are created through the public API.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const requiredEnv = [
  "MATO_API_URL",
  "MATO_ADMIN_USER_ID",
  "MATO_ADMIN_PASSWORD",
  "MATO_USER_ID",
  "MATO_USER_PASSWORD",
];
const missingEnv = requiredEnv.filter((name) => !process.env[name]);
if (missingEnv.length) {
  throw new Error(`verify-admin needs a real backend and accounts. Missing: ${missingEnv.join(", ")}`);
}

const origin = (process.env.MATO_FE_URL || "http://127.0.0.1:5173").replace(/\/$/, "");
const apiBase = process.env.MATO_API_URL.replace(/\/$/, "");
const screenshotDir = process.env.MATO_TEST_SCREENSHOTS;
const desktop = { width: 1440, height: 1000 };
const mobile = { width: 375, height: 812 };
const suffix = Date.now().toString(36).slice(-6);
const log = (message) => console.log(`[verify-admin] ${message}`);

if (screenshotDir) {
  await mkdir(screenshotDir, { recursive: true });
}

async function api(pathname, { method = "GET", token, body, ip } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (ip) headers["CF-Connecting-IP"] = ip;
  const response = await fetch(`${apiBase}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, headers: response.headers };
}

async function apiLogin(userId, password, ip) {
  const response = await api("/api/users/login", { method: "POST", body: { userId, password }, ip });
  assert.equal(response.status, 200, `API login for ${userId} failed with ${response.status}`);
  const token = response.headers.get("authorization")?.replace("Bearer ", "");
  assert.ok(token, `API login for ${userId} returned no access token`);
  return { user: response.json, token };
}

async function pickUnusedIp(adminToken, prefix) {
  const response = await api("/api/admin/ip-bans?page=0&size=100", { token: adminToken });
  assert.equal(response.status, 200, "admin IP ban list should load");
  const used = new Set(response.json.items.map((item) => item.ip));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = `${prefix}.${10 + Math.floor(Math.random() * 240)}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error(`no unused ${prefix}.x address`);
}

const pageErrors = [];
const browser = await chromium.launch({
  headless: true,
  channel: process.env.MATO_BROWSER_CHANNEL || "chrome",
});

async function openPage({ viewport = desktop, session, ip, name }) {
  const context = await browser.newContext({
    viewport,
    extraHTTPHeaders: ip ? { "CF-Connecting-IP": ip } : undefined,
  });
  context.setDefaultTimeout(15_000);
  if (session) {
    // Seed once per tab so a reload after a ban does not restore the revoked session.
    await context.addInitScript((seed) => {
      if (sessionStorage.getItem("mato-verify-seeded")) return;
      localStorage.setItem("mato-auth-session", JSON.stringify({
        state: { user: seed.user, accessToken: seed.token },
        version: 0,
      }));
      sessionStorage.setItem("mato-verify-seeded", "1");
    }, session);
  }
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(`${name}: ${error.message}`));
  return page;
}

async function screenshot(page, name) {
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, `admin-${name}.png`), fullPage: true });
  }
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    Math.max(metrics.documentWidth, metrics.bodyWidth) <= metrics.viewportWidth + 1,
    `${label}: horizontal overflow ${JSON.stringify(metrics)}`,
  );
}

function adminNavLink(page) {
  return page.getByRole("navigation", { name: "주 메뉴" }).getByRole("link", { name: "관리자" });
}

async function storedAccessToken(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("mato-auth-session") || "{}")?.state?.accessToken ?? null);
}

async function uiLogin(page, userId, password) {
  await page.goto(`${origin}/login`);
  await page.getByLabel("아이디").fill(userId);
  await page.getByLabel("비밀번호").fill(password);
  await page.locator("form").getByRole("button", { name: "로그인" }).click();
}

async function openTab(page, label) {
  await page.getByRole("tab", { name: label }).click();
  await assert.doesNotReject(page.getByRole("tab", { name: label, selected: true }).waitFor());
}

function row(page, text) {
  return page.locator(".admin-table tbody tr", { hasText: text });
}

async function confirmDialog(page, label) {
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: label }).click();
  await dialog.waitFor({ state: "detached" });
}

// --- Disposable fixtures through the real API ---------------------------------
const admin = await apiLogin(process.env.MATO_ADMIN_USER_ID, process.env.MATO_ADMIN_PASSWORD);
assert.equal(admin.user.role, "ADMIN", "admin fixture must have role ADMIN");
const member = await apiLogin(process.env.MATO_USER_ID, process.env.MATO_USER_PASSWORD);
assert.notEqual(member.user.role, "ADMIN", "ordinary fixture must not be an admin");

const targetIp = await pickUnusedIp(admin.token, "198.51.100");
const bannedIp = await pickUnusedIp(admin.token, "203.0.113");
const target = {
  userId: `fxban${suffix}`,
  nickname: `차단검증${suffix}`,
  password: `Fx-${randomUUID().slice(0, 12)}`,
};
const registered = await api("/api/users/register", {
  method: "POST",
  ip: targetIp,
  body: { userId: target.userId, password: target.password, confirmPassword: target.password, nickname: target.nickname },
});
assert.ok([200, 201].includes(registered.status), `register fixture failed: ${registered.status} ${JSON.stringify(registered.json)}`);
const targetSession = await apiLogin(target.userId, target.password, targetIp);
log(`fixture user ${target.userId} (${target.nickname}) from ${targetIp}`);

const v2MapName = `관리검증맵 ${suffix}`;
const v2Map = await api("/api/v2/maps", {
  method: "POST",
  token: targetSession.token,
  body: {
    name: v2MapName,
    description: "관리자 페이지 검증용 임시 맵",
    createdBy: target.nickname,
    difficulty: "normal",
    visibility: "private",
    showMediaControls: false,
    songOrderMode: "author-order",
    answerMode: "single-lock",
    roundFlowMode: "advance-on-correct",
    roundTimeLimitSeconds: 30,
    skipVotesRequired: 2,
    hintRevealDelaySeconds: 10,
    songs: [{
      clue: "검증 단서",
      title: "검증곡",
      artist: "검증가수",
      answers: ["검증곡"],
      audioSourceType: null,
      audioSourceValue: null,
      audioSourceLabel: null,
      clipStartSeconds: 0,
      clipEndSeconds: null,
    }],
  },
});
assert.equal(v2Map.status, 201, `v2 map fixture failed: ${v2Map.status} ${JSON.stringify(v2Map.json)}`);
const legacyMapName = `관리검증구맵${suffix}`;
const legacyMap = await api("/api/maps", {
  method: "POST",
  token: targetSession.token,
  body: { userId: target.userId, name: legacyMapName, description: "관리자 페이지 검증용 이전 버전 맵", isPublic: false },
});
assert.equal(legacyMap.status, 201, `legacy map fixture failed: ${legacyMap.status} ${JSON.stringify(legacyMap.json)}`);
log(`fixture maps v2#${v2Map.json.id} legacy#${legacyMap.json.id}`);

const nonAdminApi = await api("/api/admin/users", { token: member.token });
assert.equal(nonAdminApi.status, 403);
assert.equal(nonAdminApi.json?.errorCode, "ADMIN_REQUIRED");
const anonymousApi = await api("/api/admin/users");
assert.equal(anonymousApi.status, 403);
assert.equal(anonymousApi.json?.errorCode, "ADMIN_REQUIRED");

// --- Gating -------------------------------------------------------------------
const guestPage = await openPage({ name: "guest" });
await guestPage.goto(`${origin}/admin`);
await guestPage.getByRole("heading", { name: "관리자 로그인이 필요합니다." }).waitFor();
assert.equal(await adminNavLink(guestPage).count(), 0, "guest must not see admin nav link");
await screenshot(guestPage, "gate-guest-1440");
await guestPage.context().close();

const memberPage = await openPage({ name: "member" });
await uiLogin(memberPage, process.env.MATO_USER_ID, process.env.MATO_USER_PASSWORD);
await memberPage.waitForURL(`${origin}/maps`);
assert.equal(await adminNavLink(memberPage).count(), 0, "ordinary user must not see admin nav link");
await memberPage.goto(`${origin}/admin`);
await memberPage.getByRole("heading", { name: "관리자 권한이 없습니다." }).waitFor();
assert.equal(await memberPage.locator(".admin-table").count(), 0);
await screenshot(memberPage, "gate-member-1440");
await memberPage.context().close();

const adminPage = await openPage({ name: "admin" });
await uiLogin(adminPage, process.env.MATO_ADMIN_USER_ID, process.env.MATO_ADMIN_PASSWORD);
await adminPage.waitForURL(`${origin}/maps`);
await adminNavLink(adminPage).click();
await adminPage.waitForURL(`${origin}/admin`);
await adminPage.getByRole("heading", { name: "운영 관리" }).waitFor();
assert.equal(await adminPage.title(), "MATO · 관리자");
log("gating: guest/member blocked, admin link + console visible");

// --- Users: search, protected admin, IP prefill, ban, banned login, unban ----
await adminPage.getByLabel("회원 검색").fill(process.env.MATO_ADMIN_USER_ID);
await adminPage.getByRole("button", { name: "검색" }).click();
await row(adminPage, process.env.MATO_ADMIN_USER_ID).getByText("차단 불가").waitFor();
const protectedBan = await api(`/api/admin/users/${admin.user.id}/ban`, { method: "PUT", token: admin.token, body: {} });
assert.equal(protectedBan.status, 403);
assert.equal(protectedBan.json?.errorCode, "ADMIN_PROTECTED");

await adminPage.getByLabel("회원 검색").fill(target.userId);
await adminPage.getByRole("button", { name: "검색" }).click();
const targetRow = row(adminPage, target.userId);
await targetRow.getByText(target.nickname).waitFor();
await targetRow.getByText(`가입 ${targetIp}`).waitFor();
await targetRow.getByText(`최근 ${targetIp}`).waitFor();
await screenshot(adminPage, "users-1440");
await assertNoHorizontalOverflow(adminPage, "users 1440");

await targetRow.getByRole("button", { name: "IP 차단" }).click();
await adminPage.getByRole("tab", { name: "IP 차단", selected: true }).waitFor();
assert.equal(await adminPage.getByLabel("IP 주소").inputValue(), targetIp, "user IP shortcut should prefill the IP form");
assert.equal(await adminPage.getByLabel("사유 (선택)").inputValue(), `${target.userId} 회원 관련 차단`);
await adminPage.getByLabel("IP 주소").fill("");
await openTab(adminPage, "회원");

const bannedMemberPage = await openPage({ name: "target-session", session: targetSession });
await bannedMemberPage.goto(`${origin}/`);
await bannedMemberPage.waitForLoadState("networkidle");

await adminPage.getByLabel("회원 검색").fill(target.userId);
await adminPage.getByRole("button", { name: "검색" }).click();
await row(adminPage, target.userId).getByRole("button", { name: "회원 차단" }).click();
await adminPage.getByRole("dialog").getByLabel("차단 사유 (선택)").fill("관리자 페이지 검증");
await screenshot(adminPage, "users-ban-dialog-1440");
await confirmDialog(adminPage, "차단하기");
await adminPage.getByRole("status").getByText(`${target.nickname}(${target.userId}) 회원을 차단했습니다.`).waitFor();
await row(adminPage, target.userId).getByText("차단됨").waitFor();
await row(adminPage, target.userId).getByText("사유: 관리자 페이지 검증").waitFor();
await screenshot(adminPage, "users-banned-1440");

await bannedMemberPage.reload();
const userBannedNotice = bannedMemberPage.locator(".app-notice--user-banned");
await userBannedNotice.getByText("이용이 제한된 계정입니다.", { exact: false }).waitFor();
assert.equal(await storedAccessToken(bannedMemberPage), null, "banned session should be cleared");
await screenshot(bannedMemberPage, "notice-user-banned-active-session-1440");
await bannedMemberPage.context().close();

const bannedLoginPage = await openPage({ name: "banned-login" });
await uiLogin(bannedLoginPage, target.userId, target.password);
await bannedLoginPage.getByRole("alert").getByText("이용이 제한된 계정입니다.", { exact: false }).waitFor();
assert.equal(new URL(bannedLoginPage.url()).pathname, "/login");
await screenshot(bannedLoginPage, "login-user-banned-1440");

await row(adminPage, target.userId).getByRole("button", { name: "차단 해제" }).click();
await confirmDialog(adminPage, "해제하기");
await adminPage.getByRole("status").getByText(`${target.nickname}(${target.userId}) 회원의 차단을 해제했습니다.`).waitFor();
await row(adminPage, target.userId).getByText("정상").waitFor();

await uiLogin(bannedLoginPage, target.userId, target.password);
await bannedLoginPage.waitForURL(`${origin}/maps`);
await bannedLoginPage.context().close();
log("users: search, admin protected, IP shortcut, ban (active session + login), unban OK");

// --- IP bans: validation, add, banned client, remove --------------------------
await openTab(adminPage, "IP 차단");
await adminPage.getByRole("button", { name: "IP 차단", exact: true }).click();
await adminPage.getByRole("alert").getByText("차단할 IP 주소를 입력해 주세요.").waitFor();
await adminPage.getByLabel("IP 주소").fill("999.1.1.1");
await adminPage.getByRole("button", { name: "IP 차단", exact: true }).click();
await adminPage.getByRole("alert").getByText("유효한 IP 주소", { exact: false }).waitFor();

await adminPage.getByLabel("IP 주소").fill(bannedIp);
await adminPage.getByLabel("사유 (선택)").fill("관리자 페이지 검증");
await adminPage.getByRole("button", { name: "IP 차단", exact: true }).click();
await adminPage.getByRole("status").getByText(`${bannedIp} 접속을 차단했습니다.`).waitFor();
await row(adminPage, bannedIp).getByText("관리자 페이지 검증").waitFor();
await screenshot(adminPage, "ip-bans-1440");
await assertNoHorizontalOverflow(adminPage, "ip bans 1440");

const ipBannedPage = await openPage({ name: "ip-banned", ip: bannedIp });
await uiLogin(ipBannedPage, process.env.MATO_USER_ID, process.env.MATO_USER_PASSWORD);
const ipNotice = ipBannedPage.locator(".app-notice--ip-banned");
await ipNotice.getByText("차단된 IP", { exact: false }).waitFor();
assert.equal(new URL(ipBannedPage.url()).pathname, "/login");
assert.equal(
  await ipBannedPage.locator(".account-page__error").count(),
  0,
  "IP ban should appear once in the app notice, not duplicated inline",
);
await screenshot(ipBannedPage, "notice-ip-banned-1440");

await row(adminPage, bannedIp).getByRole("button", { name: "차단 해제" }).click();
await confirmDialog(adminPage, "해제하기");
await adminPage.getByRole("status").getByText(`${bannedIp} 차단을 해제했습니다.`).waitFor();
await row(adminPage, bannedIp).waitFor({ state: "detached", timeout: 5_000 });

await ipNotice.getByRole("button", { name: "닫기" }).click();
await ipBannedPage.locator("form").getByRole("button", { name: "로그인" }).click();
await ipBannedPage.waitForURL(`${origin}/maps`);
await ipBannedPage.context().close();
log(`ip bans: validation, add ${bannedIp}, rejected client, remove, client recovered OK`);

// --- Maps: v2 (private) + legacy delete ----------------------------------------
await openTab(adminPage, "맵");
await adminPage.getByLabel("맵 검색").fill(v2MapName);
await adminPage.getByRole("button", { name: "검색" }).click();
const v2Row = row(adminPage, v2MapName);
await v2Row.getByText(target.nickname).waitFor();
await screenshot(adminPage, "maps-v2-1440");
await assertNoHorizontalOverflow(adminPage, "maps 1440");
await v2Row.getByRole("button", { name: "삭제" }).click();
await confirmDialog(adminPage, "삭제하기");
await adminPage.getByRole("status").getByText(`"${v2MapName}" 맵을 삭제했습니다.`).waitFor();
await adminPage.getByText("검색 결과가 없습니다.").waitFor();
const deletedV2 = await api(`/api/v2/maps/${v2Map.json.id}`, { token: targetSession.token });
assert.equal(deletedV2.status, 404, `deleted v2 map should be gone, got ${deletedV2.status}`);

await adminPage.getByRole("button", { name: "이전 버전 맵" }).click();
await adminPage.getByLabel("맵 검색").fill(legacyMapName);
await adminPage.getByRole("button", { name: "검색" }).click();
const legacyRow = row(adminPage, legacyMapName);
await legacyRow.waitFor();
await screenshot(adminPage, "maps-legacy-1440");
await legacyRow.getByRole("button", { name: "삭제" }).click();
await confirmDialog(adminPage, "삭제하기");
await adminPage.getByRole("status").getByText(`"${legacyMapName}" 맵을 삭제했습니다.`).waitFor();
const legacyAfter = await api(`/api/admin/maps?version=legacy&q=${encodeURIComponent(legacyMapName)}&page=0&size=20`, { token: admin.token });
assert.equal(legacyAfter.json.items.length, 0, "deleted legacy map should be gone");
log("maps: private v2 + legacy listed and deleted OK");

// --- Rooms: force close while a participant is inside --------------------------
async function createRoomWithParticipant(requestedRoomName) {
  const created = await api("/api/v2/rooms", {
    method: "POST",
    token: targetSession.token,
    body: { roomName: requestedRoomName, hostNickname: target.nickname },
  });
  assert.equal(created.status, 201, `room fixture failed: ${created.status} ${JSON.stringify(created.json)}`);
  // The backend normalizes room names (e.g. spaces become hyphens); use the canonical one.
  const roomName = created.json.roomName;
  const page = await openPage({ name: `participant:${roomName}`, session: targetSession });
  const stompErrors = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", (frame) => {
      const payload = String(frame.payload);
      if (payload.startsWith("ERROR")) stompErrors.push(payload);
    });
  });
  await page.goto(`${origin}/room/${encodeURIComponent(roomName)}`);
  await assert.doesNotReject(page.locator("#room-answer:enabled").waitFor({ timeout: 20_000 }));
  return { page, stompErrors, roomName };
}

const participant = await createRoomWithParticipant(`관리검증방 ${suffix}`);
const roomName = participant.roomName;
await openTab(adminPage, "방");
await adminPage.getByRole("button", { name: "새로고침" }).click();
const roomRow = row(adminPage, roomName);
await roomRow.getByText(target.nickname).waitFor();
await roomRow.getByText("1 /", { exact: false }).waitFor();
await screenshot(adminPage, "rooms-1440");
await assertNoHorizontalOverflow(adminPage, "rooms 1440");
await roomRow.getByRole("button", { name: "강제 종료" }).click();
await screenshot(adminPage, "rooms-close-dialog-1440");
await confirmDialog(adminPage, "종료하기");
await adminPage.getByRole("status").getByText(`"${roomName}" 방을 종료했습니다.`).waitFor();
await participant.page.waitForURL(`${origin}/`);
await participant.page.locator(".app-notice--room-closed").waitFor();
const roomClosedText = await participant.page.locator(".app-notice--room-closed p").innerText();
await screenshot(participant.page, "notice-room-closed-1440");
const roomsAfter = await api("/api/admin/rooms", { token: admin.token });
assert.ok(!roomsAfter.json.some((room) => room.name === roomName), "closed room should disappear");
await participant.page.context().close();
log(`rooms: listed, force-closed, participant returned to lobby with notice "${roomClosedText}"`);

// --- Ban while connected: STOMP rejection reaches the client ------------------
const stompParticipant = await createRoomWithParticipant(`관리검증방B ${suffix}`);
const stompRoomName = stompParticipant.roomName;
const stompBan = await api(`/api/admin/users/${targetSession.user.id}/ban`, {
  method: "PUT",
  token: admin.token,
  body: { reason: "STOMP 검증" },
});
assert.equal(stompBan.status, 200);
await stompParticipant.page.locator("#room-answer").fill("차단 확인");
await stompParticipant.page.getByRole("button", { name: "전송" }).click();
await stompParticipant.page.locator(".app-notice--user-banned").waitFor();
assert.equal(await storedAccessToken(stompParticipant.page), null, "STOMP ban should clear the session");
assert.ok(
  stompParticipant.stompErrors.some((frame) => frame.includes("USER_BANNED")),
  `expected a STOMP ERROR frame with USER_BANNED, got ${JSON.stringify(stompParticipant.stompErrors)}`,
);
await screenshot(stompParticipant.page, "notice-user-banned-stomp-1440");
await stompParticipant.page.context().close();
const stompUnban = await api(`/api/admin/users/${targetSession.user.id}/ban`, { method: "DELETE", token: admin.token });
assert.equal(stompUnban.status, 200);
const closeStompRoom = await api(`/api/admin/rooms/${encodeURIComponent(stompRoomName)}`, { method: "DELETE", token: admin.token });
assert.ok([204, 404].includes(closeStompRoom.status), `cleanup room close returned ${closeStompRoom.status}`);
log("stomp: ban while in room -> ERROR USER_BANNED -> session cleared + notice OK");

// --- Responsive: every tab at 1440 and 375 -----------------------------------
const tabs = [["회원", "users"], ["IP 차단", "ips"], ["맵", "maps"], ["방", "rooms"]];
for (const [label, slug] of tabs) {
  await openTab(adminPage, label);
  await adminPage.locator(".admin-section").waitFor();
  await assertNoHorizontalOverflow(adminPage, `${slug} 1440`);
}
await adminPage.context().close();

const mobileAdmin = await openPage({ viewport: mobile, session: admin, name: "admin-mobile" });
await mobileAdmin.goto(`${origin}/admin`);
await mobileAdmin.getByRole("heading", { name: "운영 관리" }).waitFor();
assert.equal(await adminNavLink(mobileAdmin).count(), 1, "admin nav link should exist on mobile");
for (const [label, slug] of tabs) {
  await openTab(mobileAdmin, label);
  await mobileAdmin.locator(".admin-section").waitFor();
  await mobileAdmin.waitForLoadState("networkidle");
  await assertNoHorizontalOverflow(mobileAdmin, `${slug} 375`);
  await screenshot(mobileAdmin, `${slug}-375`);
}
await openTab(mobileAdmin, "회원");
await mobileAdmin.getByLabel("회원 검색").fill(target.userId);
await mobileAdmin.getByRole("button", { name: "검색" }).click();
await row(mobileAdmin, target.userId).getByRole("button", { name: "회원 차단" }).click();
await mobileAdmin.getByRole("dialog").waitFor();
await assertNoHorizontalOverflow(mobileAdmin, "ban dialog 375");
await screenshot(mobileAdmin, "users-ban-dialog-375");
await mobileAdmin.keyboard.press("Escape");
await mobileAdmin.getByRole("dialog").waitFor({ state: "detached" });
await mobileAdmin.context().close();
log("responsive: all tabs at 1440 and 375 without horizontal overflow");

await browser.close();
assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("\n")}`);
log(`PASS against ${apiBase} (fixture suffix ${suffix})`);
