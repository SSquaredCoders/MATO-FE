import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";

const origin = process.env.MATO_FE_URL || "http://localhost:5173";
const screenshots = process.env.MATO_TEST_SCREENSHOTS;
const browser = await chromium.launch({ channel: process.env.MATO_BROWSER_CHANNEL || "msedge" });
const user = { id: 1, userId: "test", nickname: "테스트", role: "USER" };
const map = {
  id: 1, name: "테스트 맵", description: "설명", createdBy: user.nickname,
  songCount: 1, difficulty: "normal", visibility: "private", showMediaControls: false,
  songOrderMode: "author-order", answerMode: "single-lock", roundFlowMode: "advance-on-correct",
  roundTimeLimitSeconds: 30, skipVotesRequired: 2, hintRevealDelaySeconds: 8,
  songs: [{ clue: "힌트", title: "노래", artist: "가수", answers: ["노래"], audioSourceType: "youtube",
    audioSourceValue: "https://youtu.be/dQw4w9WgXcQ", audioSourceLabel: "음원",
    clipStartSeconds: 0, clipEndSeconds: 30 }],
};
const room = {
  roomName: "테스트방", hostNickname: "테스트", phase: "LOBBY", map, maxParticipants: 6,
  round: 1, totalRounds: 1, songOrderMode: "author-order", answerMode: "single-lock",
  roundFlowMode: "advance-on-correct", roundTimeLimitSeconds: 30, skipVotesRequired: 2,
  configuredSkipVotesRequired: 2, hintRevealDelaySeconds: 8, currentSkipVotes: 0,
  skipVoterNicknames: [], currentPrompt: "", currentHint: "힌트", hintRevealAt: null,
  roundEndsAt: null, currentReveal: null, showMediaControls: false,
  currentAudioSourceType: null, currentAudioSourceValue: null, currentAudioSourceLabel: null,
  currentClipStartSeconds: null, currentClipEndSeconds: null,
  participants: [{ id: "1", nickname: "테스트", score: 1, ready: true, connected: true }],
};
const ratio = (foreground, background) => {
  const luminance = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number)
    .map((x) => x / 255).map((x) => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
    .reduce((a, x, i) => a + x * [.2126, .7152, .0722][i], 0);
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (values[0] + .05) / (values[1] + .05);
};

async function check(width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block" });
  const page = await context.newPage();
  let phase = "LOBBY";
  await page.routeWebSocket("**/ws/game", () => {});
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/v2/lobby/rooms") return route.fulfill({ json: [] });
    if (url.pathname.startsWith("/api/v2/rooms/")) return route.fulfill({ json: { ...room, phase } });
    if (url.pathname === "/api/v2/maps/1") return route.fulfill({ json: map });
    if (url.pathname === "/api/v2/maps") return route.fulfill({ json: [map] });
    return route.fulfill({ status: 404, json: {} });
  });
  const capture = async (label) => {
    const measures = await page.evaluate(() => {
      const shell = document.querySelector(".qp-shell");
      const topbar = document.querySelector(".qp-topbar");
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        shell: getComputedStyle(shell).backgroundColor,
        header: getComputedStyle(topbar).backgroundColor,
        tabs: [...document.querySelectorAll(".qp-tab")].map((tab) => tab.textContent.trim()),
        accent: getComputedStyle(shell).getPropertyValue("--lobby-accent").trim(),
      };
    });
    assert.equal(measures.overflow, false, `${label} ${width}px overflow`);
    assert.equal(measures.shell, "rgb(16, 17, 20)");
    assert.equal(measures.header, "rgb(21, 22, 26)");
    assert.deepEqual(measures.tabs, ["게임 로비", "맵 만들기", "내 정보", "캐릭터 준비 중"]);
    assert.equal(measures.accent, "#a8c7fa");
    if (screenshots) await page.screenshot({ path: path.join(screenshots, `app-theme-${width}-${label}.png`), fullPage: true });
  };
  let releaseModule;
  await page.route("**/features/account/AccountPage.tsx*", async (route) => {
    await new Promise((resolve) => { releaseModule = resolve; });
    await route.continue();
  });
  await page.goto(`${origin}/account`, { waitUntil: "domcontentloaded" });
  await page.locator(".page-loading").waitFor();
  await capture("loading");
  assert.ok(releaseModule);
  releaseModule();
  await page.getByPlaceholder("로그인 아이디").waitFor();
  await page.unroute("**/features/account/AccountPage.tsx*");
  const colors = await page.locator(".account-page .field span").first().evaluate((el) => ({
    fg: getComputedStyle(el).color, bg: getComputedStyle(document.querySelector(".qp-shell")).backgroundColor,
  }));
  assert.ok(ratio(colors.fg, colors.bg) >= 4.5, "account labels must be readable");
  await capture("login");
  await page.getByRole("button", { name: "회원가입", exact: true }).click();
  await page.getByPlaceholder("새 아이디").waitFor();
  await capture("signup");
  await page.goto(`${origin}/maps`);
  await page.getByRole("link", { name: "로그인하러 가기" }).waitFor();
  await capture("maps-guest");
  for (const route of ["/map-list", "/my-maps"]) {
    await page.goto(`${origin}${route}`);
    await page.getByRole("link", { name: "로그인하러 가기" }).waitFor();
    assert.ok(await page.locator(".qp-shell--workbench").count(), `${route} uses workbench theme`);
    await capture(route.slice(1));
  }
  await page.goto(`${origin}/roadmap`);
  await page.waitForURL(`${origin}/`);
  assert.equal(await page.getByRole("link", { name: "게임 방법" }).count(), 0);
  await page.evaluate((sessionUser) => localStorage.setItem("mato-auth-session",
    JSON.stringify({ state: { user: sessionUser, accessToken: null }, version: 0 })), user);
  await page.goto(`${origin}/account`);
  await page.getByRole("button", { name: "로그아웃" }).waitFor();
  await capture("account");
  await page.goto(`${origin}/maps`);
  await page.getByText("테스트 맵", { exact: true }).first().waitFor();
  await capture("maps");
  for (const route of ["/map-list", "/my-maps"]) {
    await page.goto(`${origin}${route}`);
    await page.getByText("테스트 맵", { exact: true }).first().waitFor();
    assert.ok(await page.locator(".qp-shell--workbench").count(), `${route} uses workbench theme`);
    assert.match(await page.title(), /맵 만들기/);
    await capture(`${route.slice(1)}-signed-in`);
  }
  await page.goto(`${origin}/create-map/basics`);
  await page.locator(".map-wizard").waitFor();
  await capture("wizard");
  for (const [state, expected] of [["LOBBY", "대기실"], ["PLAYING", "힌트"], ["FINISHED", "최종 순위"]]) {
    phase = state;
    await page.goto(`${origin}/room/${encodeURIComponent(room.roomName)}`);
    await page.getByRole("heading", { name: expected, exact: true }).waitFor();
    await capture(`room-${state.toLowerCase()}`);
  }
  console.log(`${width}px: all routes, shared navigation, overflow and account label contrast ${ratio(colors.fg, colors.bg).toFixed(2)}:1 passed`);
  await context.close();
}

try {
  await check(1440);
  await check(375);
} finally {
  await browser.close();
}
