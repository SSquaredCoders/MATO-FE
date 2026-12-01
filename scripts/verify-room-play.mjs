import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright";

const api = "http://localhost:8080";
const app = process.env.MATO_FE_URL || "http://localhost:5173";
const artifactDir = process.env.ROOM_SCREENSHOTS;
const fixture = process.env.ROOM_PLAYER_FIXTURE === "1";
const hintsFixture = process.env.ROOM_HINT_FIXTURE === "1";
const channel = process.env.PLAYWRIGHT_CHROMIUM_CHANNEL;
const browser = await chromium.launch(channel ? { channel } : {});
const roomName = `플레이검증-${randomUUID().slice(0, 8)}`;
const host = "xxx";
const roomUrl = `${app}/room/${encodeURIComponent(roomName)}`;

async function verifyInitialHints() {
  const nicknames = ["초성방장", "초성참가자"];
  const contexts = await Promise.all([
    browser.newContext({ viewport: { width: 1440, height: 900 } }),
    browser.newContext({ viewport: { width: 375, height: 812 } }),
  ]);
  const pages = await Promise.all(contexts.map((context) => context.newPage()));
  const [hostPage, guestPage] = pages;
  const peers = new Set();
  const sent = [];
  let messageId = 0;
  let snapshot = {
    roomName, hostNickname: nicknames[0], phase: "LOBBY",
    map: { id: 1, name: "별도 초성 힌트 검증", songCount: 4, difficulty: "normal", visibility: "private" },
    maxParticipants: 6, round: 0, totalRounds: 4,
    songOrderMode: "author-order", answerMode: "single-lock", roundFlowMode: "advance-on-correct",
    roundTimeLimitSeconds: 30, skipVotesRequired: 2, configuredSkipVotesRequired: 2,
    hintRevealDelaySeconds: 8, currentSkipVotes: 0, skipVoterNicknames: [],
    currentPrompt: "", currentHint: null, currentInitialHint: null, hintRevealAt: null,
    roundEndsAt: null, lastEvent: "", currentReveal: null, showMediaControls: false,
    currentAudioSourceType: null, currentAudioSourceValue: null, currentAudioSourceLabel: null,
    currentClipStartSeconds: null, currentClipEndSeconds: null,
    participants: nicknames.map((nickname, index) => ({
      id: String(index + 1), nickname, ready: false, score: 0, connected: true,
    })),
  };
  const broadcast = (type = "room.snapshot") => {
    const body = JSON.stringify({
      type, roomName, serverTimestamp: new Date().toISOString(),
      payload: { snapshot, message: "", actorNickname: null, accepted: null, chatMessage: null },
    });
    for (const peer of peers) {
      if (peer.subscription) peer.socket.send(
        `MESSAGE\nsubscription:${peer.subscription}\nmessage-id:${++messageId}\ncontent-type:application/json\n\n${body}\0`,
      );
    }
  };
  const update = (patch, type) => {
    snapshot = { ...snapshot, ...patch };
    broadcast(type);
  };
  const both = (fn) => Promise.all(pages.map(fn));
  const checkbox = (page) => page.getByRole("checkbox", { name: "초성 힌트 보기", exact: true });
  const hint = (page) => page.getByRole("region", { name: "초성 힌트", exact: true });
  const joined = async (page) => {
    try {
      await page.waitForFunction(() => {
        const input = document.querySelector("#room-answer");
        return input && !input.disabled;
      }, null, { timeout: 10000 });
    } catch (error) {
      throw new Error(`${error.message}\n${await page.locator("body").innerText()}\nSent: ${JSON.stringify(sent)}`, { cause: error });
    }
  };
  const capture = async (label) => {
    await both(async (page) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      if (artifactDir) await page.screenshot({
        path: join(artifactDir, `room-initial-${page.viewportSize().width}-${label}.png`), fullPage: true,
      });
    });
  };
  for (const [index, page] of pages.entries()) {
    await page.addInitScript((user) => {
      localStorage.setItem("mato-auth-session", JSON.stringify({
        state: { user, accessToken: null }, version: 0,
      }));
    }, { id: index + 1, userId: `initial-hint-${index}`, nickname: nicknames[index], role: "USER" });
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (!path.startsWith("/api/")) return route.continue();
      assert.equal(route.request().method(), "GET", "personal preferences must not write to the API");
      if (path.startsWith("/api/v2/rooms/")) return route.fulfill({ json: snapshot });
      if (path === "/api/v2/lobby/rooms") return route.fulfill({ json: [] });
      return route.fulfill({ status: 404, json: {} });
    });
    await page.routeWebSocket("**/ws/game", (socket) => {
      const peer = { socket, subscription: null };
      peers.add(peer);
      socket.onClose(() => peers.delete(peer));
      socket.onMessage((data) => {
        if (process.env.ROOM_TRACE === "1") console.log("Hint fixture frame:", String(data));
        for (const raw of String(data).split("\0")) {
          const frame = raw.trimStart();
          if (frame.startsWith("CONNECT") || frame.startsWith("STOMP")) {
            socket.send("CONNECTED\nversion:1.2\nheart-beat:0,0\n\n\0");
          } else if (frame.startsWith("SUBSCRIBE")) {
            peer.subscription = frame.match(/\nid:([^\n]+)/)[1];
          } else if (frame.startsWith("SEND")) {
            const event = JSON.parse(frame.slice(frame.indexOf("\n\n") + 2));
            sent.push(event);
            if (event.type === "room.ready.set") {
              snapshot = { ...snapshot, participants: snapshot.participants.map((player) =>
                player.nickname === event.payload.nickname ? { ...player, ready: event.payload.ready } : player) };
            } else if (event.type === "game.start") {
              snapshot = { ...snapshot, phase: "COUNTDOWN" };
            }
            broadcast();
          } else if (frame.startsWith("DISCONNECT")) {
            const receipt = frame.match(/\nreceipt:([^\n]+)/)?.[1];
            if (receipt) socket.send(`RECEIPT\nreceipt-id:${receipt}\n\n\0`);
          }
        }
      });
    });
  }
  try {
    await both((page) => page.goto(roomUrl));
    await both(joined);
    for (const page of pages) assert.equal(await checkbox(page).isChecked(), false, "default off for every player");
    await checkbox(guestPage).check();
    assert.equal(await checkbox(hostPage).isChecked(), false, "the guest does not change the host preference");
    await both((page) => page.reload());
    await both(joined);
    assert.equal(await checkbox(hostPage).isChecked(), false);
    assert.equal(await checkbox(guestPage).isChecked(), true, "waiting-room refresh keeps the guest choice");
    await capture("waiting");
    await guestPage.getByRole("button", { name: "준비 완료", exact: true }).click();
    await hostPage.getByRole("button", { name: "게임 시작", exact: true }).click();
    await both((page) => page.getByRole("heading", { name: "곧 시작합니다", exact: true }).waitFor());
    for (const page of pages) assert.equal(await checkbox(page).isDisabled(), true);

    update({
      phase: "PLAYING", round: 1, currentHint: "직접 작성한 일반 힌트",
      currentInitialHint: null, hintRevealAt: new Date(Date.now() + 60000).toISOString(),
    }, "game.round.started");
    await both((page) => page.getByText(/^힌트 공개까지/).waitFor());
    await both((page) => hint(page).waitFor({ state: "hidden" }));
    for (const page of pages) assert.equal(await checkbox(page).count(), 0, "choices are pregame-only");
    await capture("before-reveal");

    update({ hintRevealAt: new Date(Date.now() - 1000).toISOString() });
    await both((page) => page.getByText("직접 작성한 일반 힌트", { exact: true }).waitFor());
    await both((page) => hint(page).waitFor({ state: "hidden" }));
    update({ currentInitialHint: "ㄹㅁ" });
    await hint(guestPage).getByText("ㄹㅁ", { exact: true }).waitFor();
    assert.equal(await hint(hostPage).count(), 0);
    await capture("guest-on");
    await both((page) => page.reload());
    await both(joined);
    await hint(guestPage).getByText("ㄹㅁ", { exact: true }).waitFor();
    assert.equal(await hint(hostPage).count(), 0, "playing refresh preserves each player's choice");

    update({ round: 2, currentInitialHint: null, currentHint: "한국어 정답이 없는 문제의 일반 힌트" }, "game.round.started");
    await both((page) => page.getByText("한국어 정답이 없는 문제의 일반 힌트", { exact: true }).waitFor());
    await both((page) => hint(page).waitFor({ state: "hidden" }));
    delete snapshot.currentInitialHint;
    update({ round: 3, currentHint: "구 서버의 일반 힌트" }, "game.round.started");
    await both((page) => page.getByText("구 서버의 일반 힌트", { exact: true }).waitFor());
    await both((page) => hint(page).waitFor({ state: "hidden" }));
    update({
      round: 4, currentHint: null, currentInitialHint: "ㅅㅋㄹ",
      hintRevealAt: new Date(Date.now() + 60000).toISOString(),
    }, "game.round.started");
    await both((page) => page.getByText("라운드 4/4", { exact: true }).waitFor());
    await hint(guestPage).getByText("ㅅㅋㄹ", { exact: true }).waitFor();
    assert.equal(await hint(hostPage).count(), 0);
    await both((page) => page.getByText("공개된 힌트가 없습니다.", { exact: true }).waitFor());

    update({ phase: "LOBBY", currentHint: null, currentInitialHint: null, hintRevealAt: null });
    await both((page) => checkbox(page).waitFor());
    await checkbox(hostPage).check();
    await checkbox(guestPage).uncheck();
    await both((page) => page.reload());
    await both(joined);
    assert.equal(await checkbox(hostPage).isChecked(), true);
    assert.equal(await checkbox(guestPage).isChecked(), false);
    await hostPage.getByRole("button", { name: "게임 시작", exact: true }).click();
    await both((page) => page.getByRole("heading", { name: "곧 시작합니다", exact: true }).waitFor());
    update({
      phase: "PLAYING", round: 1, currentHint: "다시 시작한 일반 힌트",
      currentInitialHint: "ㅂㄴ", hintRevealAt: new Date(Date.now() - 1000).toISOString(),
    }, "game.round.started");
    await hint(hostPage).getByText("ㅂㄴ", { exact: true }).waitFor();
    await guestPage.getByText("다시 시작한 일반 힌트", { exact: true }).waitFor();
    assert.equal(await hint(guestPage).count(), 0);
    await capture("host-on");
    for (const event of sent) {
      assert.ok(["room.join", "room.ready.set", "game.start"].includes(event.type), `unexpected broadcast: ${event.type}`);
      assert.deepEqual(Object.keys(event.payload).sort(), event.type === "room.ready.set" ? ["nickname", "ready"] : ["nickname"]);
    }
    console.log("Passed two-player initial hints: default off, independent host/guest choices, pregame-only toggle, refresh persistence, server-authoritative reveal, null/legacy fields and ordinary hints unchanged.");
    console.log("Passed privacy checks: no preference API writes or WebSocket broadcasts; desktop/mobile have no horizontal overflow.");
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
}

async function verifyLiveRoom() {
  const map = await fetch(`${api}/api/v2/maps/5?includeSongs=true&viewer=${host}`).then((res) => res.json());
  const created = await fetch(`${api}/api/v2/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomName, hostNickname: host, mapId: map.id }),
  });
  assert.ok(created.ok, await created.text());

  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const mobile = await browser.newPage({ viewport: { width: 375, height: 812 }, hasTouch: true });
  const pages = [desktop, mobile];
  if (process.env.ROOM_TRACE === "1") {
    desktop.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
      for (const match of String(payload).matchAll(/\n\n(\{[^\0]+\})\0/g)) {
        const event = JSON.parse(match[1]);
        const { snapshot, accepted, message } = event.payload;
        console.log(event.type, accepted, message, snapshot?.phase, snapshot?.round, snapshot?.currentReveal);
      }
    }));
  }
  if (fixture) {
    for (const page of pages) {
      await page.route("https://www.youtube.com/iframe_api", (route) => route.fulfill({
        contentType: "application/javascript",
        body: `window.roomFixture = { plays: 0, stops: 0, volumes: [] };
          window.YT = { Player: function(frame, {events}) {
            const fixture = window.roomFixture;
            fixture.error = () => events.onError({target:this,data:5});
            this.setVolume = n => fixture.volumes.push(n);
            this.playVideo = () => {
              fixture.plays++;
              events.onStateChange({target:this,data:3});
              setTimeout(() => fixture.plays === 1 ? events.onAutoplayBlocked() :
                events.onStateChange({target:this,data:1}), 100);
            };
            this.pauseVideo = () => events.onStateChange({target:this,data:2});
            this.stopVideo = () => fixture.stops++;
            this.getCurrentTime = () => 0;
            this.seekTo = () => {};
            setTimeout(() => events.onReady({target:this}), 0);
          }};
          window.onYouTubeIframeAPIReady();`,
      }));
      await page.route("https://www.youtube.com/embed/**", (route) => route.fulfill({ body: "" }));
    }
  }
  const snap = (label) => artifactDir && Promise.all(pages.map((page) => page.screenshot({
    path: join(artifactDir, `room-${fixture ? "fixture" : "real"}-${page.viewportSize().width}-${label}.png`),
  })));
  const heading = (page, name) => page.getByRole("heading", { name, exact: true });
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const status = (page, value) => page.locator(`.room-playback[data-playback="${value}"]`);
  const both = (fn) => Promise.all(pages.map(fn));
  const animation = (page) => page.locator(".room-playback__signal i").first().evaluate((el) => getComputedStyle(el).animationName);
  const submit = async (page, text) => {
    const input = page.locator("#room-answer");
    await input.fill(text);
    await input.press("Enter");
    await page.waitForFunction(() => document.querySelector("#room-answer").value === "");
  };
  await both((page) => page.goto(roomUrl));
  await desktop.getByLabel("입장할 닉네임").fill(host);
  await button(desktop, "입장").click();
  await mobile.getByLabel("입장할 닉네임").fill("모바일검증참가자");
  await button(mobile, "입장").click();
  await button(mobile, "준비 완료").click();
  await desktop.waitForFunction(() => [...document.querySelectorAll("button")]
    .some((button) => button.textContent === "게임 시작" && !button.disabled));
  await submit(mobile, "가나다라마바사아자차카타파하".repeat(12));
  await snap("waiting");
  await button(desktop, "게임 시작").click();
  await both((page) => page.getByText(/^힌트 공개까지/).waitFor());
  await snap("play-before-hint");

  for (const [page, widths] of [[desktop, [1440]], [mobile, [375, 500]]]) {
    for (const width of widths) {
      const height = page.viewportSize().height;
      await page.setViewportSize({ width, height });
      const metrics = await page.locator(".room-play").evaluate((root) => {
        const row = root.querySelector(".room-play__ranking li");
        const input = root.querySelector("#room-answer");
        const box = input.getBoundingClientRect();
        const bg = getComputedStyle(root).backgroundColor;
        const contrast = (fg, background) => {
          const light = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number)
            .map((n) => n / 255).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
            .reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
          const values = [light(fg), light(background)].sort((a, b) => b - a);
          return (values[0] + .05) / (values[1] + .05);
        };
        const colors = [".room-play__header > span", ".room-play__timer strong", ".room-playback strong", ".room-play__composer label"];
        return {
          font: getComputedStyle(root).fontSize, row: row.getBoundingClientRect().height,
          border: getComputedStyle(row).borderBottomWidth,
          radius: Math.max(...[...root.querySelectorAll("button,input,section")].map((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius))),
          documentOverflow: document.documentElement.scrollWidth > innerWidth, inputTop: box.top, inputBottom: box.bottom,
          contrast: Math.min(...colors.map((target) => contrast(getComputedStyle(root.querySelector(target)).color, bg))),
        };
      });
      assert.equal(metrics.font, "14px");
      assert.equal(metrics.row, 42);
      assert.equal(metrics.border, "1px");
      assert.ok(metrics.radius <= 6);
      assert.equal(metrics.documentOverflow, false);
      assert.ok(metrics.inputTop >= 0 && metrics.inputBottom <= height);
      assert.ok(metrics.contrast >= 4.5);
      console.log(width, metrics);
    }
    await page.setViewportSize({ width: widths[0], height: page.viewportSize().height });
  }
  if (fixture) {
    await both((page) => status(page, "blocked").waitFor());
    await snap("autoplay-blocked");
    assert.equal(await animation(desktop), "none");
    await both((page) => button(page, "눌러서 재생").click());
    await both((page) => status(page, "playing").waitFor());
    assert.notEqual(await animation(desktop), "none");
    await mobile.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await animation(mobile), "none");
    await desktop.getByRole("slider", { name: "볼륨" }).press("Home");
    await desktop.waitForFunction(() => window.roomFixture.volumes.at(-1) === 0);
    await button(desktop, "일시정지").click();
    await status(desktop, "paused").waitFor();
    assert.equal(await animation(desktop), "none");
    await button(desktop, "재생").click();
    await status(desktop, "playing").waitFor();
  } else {
    await both((page) => page.locator('.room-playback:not([data-playback="loading"])').waitFor({ timeout: 18000 }));
    console.log("Actual provider states:", await both((page) => page.locator(".room-playback").getAttribute("data-playback")));
  }
  await both((page) => page.getByText(/^힌트 공개까지/).waitFor({ state: "hidden" }));
  await snap("play-after-hint");
  if (fixture) {
    await desktop.evaluate(() => window.roomFixture.error());
    await status(desktop, "error").waitFor();
    assert.equal(await animation(desktop), "none");
  }
  for (const [index, song] of map.songs.entries()) {
    await desktop.getByText(`라운드 ${index + 1}/${map.songs.length}`, { exact: true }).waitFor();
    await desktop.locator(".room-play__timer").waitFor();
    if (index === 0) {
      await submit(mobile, "확실한 오답 테스트");
      await mobile.locator(".room-play__message").filter({ hasText: "확실한 오답 테스트" })
        .getByText("오답", { exact: true }).waitFor();
    }
    await submit(desktop, song.answers[0]);
    if (index === 0) {
      await both((page) => page.getByText("직전 정답", { exact: true }).waitFor());
      await snap("reveal");
      if (fixture) await desktop.waitForFunction(() => window.roomFixture.stops >= 1);
    }
  }
  await both((page) => heading(page, "최종 순위").waitFor());
  await desktop.locator(".room-play__ranking li").first().getByText("10점", { exact: true }).waitFor();
  await snap("result");
  assert.equal(await desktop.locator(".room-playback").count(), 0);
  console.log("Real Spring: Korean room direct guest join, ready, start, 10 rounds, answer reveal and final results passed.");
  for (const page of pages) await button(page, "나가기").click();
}

try {
  if (hintsFixture) await verifyInitialHints();
  else await verifyLiveRoom();
} finally {
  await browser.close();
}
