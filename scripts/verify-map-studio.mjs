import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright";

const real = process.env.MATO_TEST_REAL === "1";
const origin = process.env.MATO_FE_URL || "http://localhost:5173";
const api = "http://localhost:8080";
const screenshotDir = process.env.MATO_TEST_SCREENSHOTS;
const user = { id: 1, userId: "map-studio-test", nickname: "테스트 제작자", role: "USER" };
const longMapName = "아주 긴 한국어 맵 이름으로 좁은 화면에서도 제목과 입력 흐름이 읽히는지 확인";
const makeSong = (index) => ({
  clue: `${index + 1}번째 곡의 힌트`,
  title: index === 0 ? "긴 제목의 한국어 테스트 곡 이름 확인용" : `테스트 곡 ${index + 1}`,
  artist: `테스트 가수 ${index + 1}`,
  answers: [`정답 ${index + 1}`, `별칭 ${index + 1}`],
  audioSourceType: "youtube",
  audioSourceValue: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  audioSourceLabel: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  clipStartSeconds: 5,
  clipEndSeconds: 25,
});
const songs = Array.from({ length: 12 }, (_, index) => makeSong(index));
const mapDetail = {
  id: 1,
  name: longMapName,
  description: "맵 소개와 곡 정보가 포함된 편집 테스트 맵입니다.",
  createdBy: user.nickname,
  difficulty: "normal",
  visibility: "public",
  songCount: songs.length,
  showMediaControls: true,
  songOrderMode: "author-order",
  answerMode: "single-lock",
  roundFlowMode: "advance-on-correct",
  roundTimeLimitSeconds: 30,
  skipVotesRequired: 2,
  hintRevealDelaySeconds: 8,
  songs,
};
const mapSummary = {
  id: mapDetail.id,
  name: mapDetail.name,
  songCount: mapDetail.songCount,
  difficulty: mapDetail.difficulty,
  visibility: mapDetail.visibility,
  createdBy: mapDetail.createdBy,
};

function contrastRatio(foreground, background) {
  const luminance = (color) => {
    const values = color.match(/[\d.]+/g).slice(0, 3).map(Number).map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
  };
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

async function preparePage(browser, viewport, initialMaps) {
  const page = await browser.newPage({ viewport });
  const writes = [];
  await page.addInitScript((sessionUser) => {
    localStorage.setItem(
      "mato-auth-session",
      JSON.stringify({ state: { user: sessionUser, accessToken: null }, version: 0 }),
    );
  }, user);
  await page.route(/youtube\.com|youtu\.be|ytimg\.com/, (route) =>
    route.fulfill({ contentType: "text/html", body: "<html><body></body></html>" }),
  );
  await page.route("**/api/v2/maps**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    if (request.method() === "POST" && pathname === "/api/v2/maps") {
      const body = request.postDataJSON();
      writes.push({ method: "POST", body });
      return route.fulfill({
        json: {
          ...body,
          id: 55,
          songCount: body.songs.length,
          songs: body.songs.map((song, index) => ({ ...song, id: index + 1, songOrder: index })),
        },
      });
    }
    if (request.method() === "PUT" && pathname === "/api/v2/maps/1") {
      const body = request.postDataJSON();
      writes.push({ method: "PUT", body });
      return route.fulfill({
        json: {
          ...mapDetail,
          ...body,
          id: 1,
          songCount: body.songs.length,
          songs: body.songs.map((song, index) => ({ ...song, id: index + 1, songOrder: index })),
        },
      });
    }
    if (pathname.endsWith("/songs")) {
      const pageIndex = Number(url.searchParams.get("page") || 0);
      const size = Number(url.searchParams.get("size") || 25);
      const items = mapDetail.songs.map((song, index) => ({
        id: index + 1,
        songOrder: index,
        clue: song.clue,
        title: song.title,
        artist: song.artist,
        audioSourceType: song.audioSourceType,
        audioSourceLabel: song.audioSourceLabel,
        clipStartSeconds: song.clipStartSeconds,
        clipEndSeconds: song.clipEndSeconds,
        answerCount: song.answers.length,
      }));
      return route.fulfill({
        json: {
          page: pageIndex,
          size,
          totalElements: items.length,
          totalPages: Math.ceil(items.length / size),
          query: null,
          items: items.slice(pageIndex * size, pageIndex * size + size),
        },
      });
    }
    if (/\/api\/v2\/maps\/1$/.test(pathname)) {
      return route.fulfill({ json: mapDetail });
    }
    return route.fulfill({ json: initialMaps });
  });
  return { page, writes };
}

async function localPage(browser, viewport) {
  assert.equal(new URL(origin).origin, "http://localhost:5173", "real writes are local only");
  const page = await browser.newPage({ viewport, serviceWorkers: "block" });
  const nonce = randomBytes(4).toString("hex");
  const userId = `mw${nonce}`;
  const nickname = `MW${nonce}`;
  const password = `A9a!${randomBytes(4).toString("hex")}`;
  const registration = await page.request.post(`${api}/api/users/register`, {
    data: { userId, nickname, password, confirmPassword: password },
  });
  assert.ok(registration.ok(), `local test account: ${registration.status()}`);
  await page.goto(`${origin}/account`);
  const form = page.locator("form");
  await form.locator("input").nth(0).fill(userId);
  await form.locator("input").nth(1).fill(password);
  await form.locator("button[type=submit]").click();
  await page.waitForURL("**/maps");
  return { page, nonce };
}

async function measure(page, name, inputCount) {
  const metrics = await page.locator(".map-wizard").evaluate((root) => {
    const row = root.querySelector(".map-wizard__song-row");
    const body = root.querySelector(".map-wizard__body");
    const visible = (el) => !!el.getClientRects().length && getComputedStyle(el).visibility === "visible";
    const text = body.querySelector("label span") ?? body.querySelector("p") ?? body;
    return {
      inputs: [...body.querySelectorAll("input, select, textarea")].filter(visible).length,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      font: getComputedStyle(root).fontSize,
      color: getComputedStyle(text).color,
      background: getComputedStyle(document.body).backgroundColor,
      row: row && row.getBoundingClientRect().height,
      line: row && getComputedStyle(row).borderBottomWidth,
    };
  });
  assert.equal(metrics.overflow, false, `${name} no horizontal overflow`);
  assert.equal(metrics.inputs, inputCount, `${name} visible form inputs`);
  assert.equal(metrics.font, "14px");
  assert.ok(contrastRatio(metrics.color, metrics.background) >= 4.5, `${name} sampled text contrast`);
  if (metrics.row) {
    assert.ok(metrics.row >= 40 && metrics.row <= 44, `${name} song row height`);
    assert.equal(metrics.line, "1px");
  }
  if (screenshotDir) {
    await fs.mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: path.join(screenshotDir, `map-wizard-${page.viewportSize().width}-${name}.png`), fullPage: true });
  }
  console.log(`${page.viewportSize().width}px ${name}: ${JSON.stringify(metrics)}`);
}

async function fillSong(page, index) {
  const song = makeSong(index);
  await page.locator("#song-field-title").fill(song.title);
  await page.locator("#song-field-artist").fill(song.artist);
  await page.locator("#song-field-clue").fill(song.clue);
  await page.locator("#song-field-answers").fill(song.answers.join(", "));
}

async function verifyRulesContrast(page, name) {
  const samples = await page.locator(".map-wizard__rules").evaluate((root) => {
    const rgba = (color) => {
      const values = color.match(/[\d.]+/g).map(Number);
      return [...values.slice(0, 3), values[3] ?? 1];
    };
    const blend = (front, back) => front.slice(0, 3).map((value, i) =>
      value * front[3] + back[i] * (1 - front[3]));
    return [...root.querySelectorAll("strong, p, .toggle-card__switch span, .field > span, select, option, input:not([type=checkbox])")].map((element) => {
      const ancestors = [];
      for (let node = element; node; node = node.parentElement) ancestors.unshift(node);
      let background = [255, 255, 255];
      let opacity = 1;
      for (const node of ancestors) {
        const style = getComputedStyle(node);
        background = blend(rgba(style.backgroundColor), background);
        opacity *= Number(style.opacity);
      }
      const style = getComputedStyle(element);
      const color = rgba(style.color);
      color[3] *= opacity;
      const rgb = (values) => `rgb(${values.join(", ")})`;
      return {
        text: element.value || element.textContent.trim(),
        color: rgb(blend(color, background)),
        background: rgb(background),
      };
    });
  });
  assert.ok(samples.length > 0, `${name} contains settings text`);
  const ratios = samples.map((sample) => ({ ...sample, ratio: contrastRatio(sample.color, sample.background) }));
  const lowest = ratios.reduce((a, b) => a.ratio < b.ratio ? a : b);
  console.log(`${page.viewportSize().width}px ${name} contrast: minimum ${lowest.ratio.toFixed(2)}:1 across ${samples.length} text/control samples`);
  for (const sample of ratios) {
    assert.ok(sample.ratio >= 4.5, `${name} "${sample.text}" contrast ${sample.ratio.toFixed(2)}:1 (${sample.color} on ${sample.background})`);
  }
}

async function verifyYoutubeTitles(browser, viewport) {
  const { page, writes } = await preparePage(browser, viewport, []);
  const cases = [
    {
      title: " , You Are My Everything , 유아마이에브리띵, You Are My Everything, , ",
      artist: "Artist A, Artist B",
      work: " Work A, Work B ",
      sources: ["artist", "work"],
      expectedTitle: "You Are My Everything",
      expectedAnswersText: "You Are My Everything, 유아마이에브리띵, Artist A, Artist B, Work A, Work B",
      expectedInitialHint: "ㅇㅇㅁㅇㅇㅂㄹㄸ",
    },
    {
      title: " First title, Second title ",
      artist: "Artist only",
      sources: ["title", "artist"],
      expectedTitle: "First title",
      expectedAnswersText: "Artist only",
      expectedInitialHint: "",
    },
    {
      title: " Single title ",
      artist: "Solo artist",
      sources: [],
      expectedTitle: "Single title",
      expectedAnswersText: "Single title",
      expectedInitialHint: "",
    },
    {
      title: " , , ",
      artist: "Empty title artist",
      sources: ["artist"],
      expectedTitle: "",
      expectedAnswersText: "Empty title artist",
      expectedInitialHint: "",
      editedTitle: "Manual, title",
    },
    {
      title: " , 봄날, Spring Day, 봄날 ",
      artist: "테스트 가수",
      sources: [],
      expectedTitle: "봄날",
      expectedAnswersText: "봄날, Spring Day",
      expectedInitialHint: "ㅂㄴ",
    },
  ];
  await page.route("**/api/songs/bulk-meta", (route) => route.fulfill({
    json: cases.map(() => ({
      youtubeUrl: makeSong(0).audioSourceValue, title: "Fetched title", artist: "Fetched artist", success: true,
    })),
  }));
  await page.goto(`${origin}/create-map/basics`);
  const wizard = page.locator(".map-wizard");
  const button = (name) => wizard.getByRole("button", { name, exact: true });
  const next = () => button("다음").click();
  await page.locator("#map-field-name").fill("YouTube title aliases");
  await page.locator("#map-field-description").fill("Comma-separated title verification");
  await next();
  await wizard.getByLabel("유튜브 URL (한 줄에 하나씩)").fill(
    cases.map(() => makeSong(0).audioSourceValue).join("\n"),
  );
  await button("메타데이터 자동 조회").click();
  const results = wizard.getByRole("region", { name: "유튜브 조회 결과" });
  const titleInput = results.getByRole("textbox").nth(0);
  const sourceLabels = { title: "제목", artist: "가수", work: "작품" };
  for (const [index, testCase] of cases.entries()) {
    await titleInput.fill(testCase.title);
    await results.getByRole("textbox", { name: "가수", exact: true }).fill(testCase.artist);
    if (testCase.work) await results.getByRole("textbox", { name: "작품", exact: true }).fill(testCase.work);
    for (const source of testCase.sources) await button(`${sourceLabels[source]}을 정답에 포함`).click();
    if (index === 0) {
      await page.locator("#youtube-title-hint").waitFor({ state: "visible" });
      assert.equal(await titleInput.getAttribute("aria-describedby"), "youtube-title-hint");
      await measure(page, "02-youtube-titles", 3);
    }
    if (index < cases.length - 1) await button("다음 결과").click();
  }
  await button(`${cases.length}곡 담기`).click();
  const displayedTitles = await wizard.locator(".map-wizard__song-title").allTextContents();
  assert.equal(displayedTitles[0], "1. You Are My Everything");
  assert.equal(displayedTitles[1], "2. First title");
  await next();
  for (const [index, testCase] of cases.entries()) {
    assert.equal(await page.locator("#song-field-title").inputValue(), testCase.expectedTitle);
    assert.equal(await page.locator("#song-field-answers").inputValue(), testCase.expectedAnswersText);
    assert.equal(await page.locator("#song-field-artist").inputValue(), testCase.artist);
    assert.equal(await page.locator("#song-field-clue").inputValue(), "", "ordinary hints are not auto-filled");
    assert.equal(await page.locator("#song-field-initial-hint").inputValue(), testCase.expectedInitialHint);
    await page.locator("#song-field-clue").fill(`일반 힌트 ${index + 1}`);
    if (testCase.editedTitle) {
      await next();
      await page.locator("#song-field-title[aria-invalid=true]").waitFor();
      await page.locator("#song-field-title").fill(testCase.editedTitle);
      assert.equal(await page.locator("#song-field-clue").inputValue(), `일반 힌트 ${index + 1}`);
      assert.equal(await page.locator("#song-field-initial-hint").inputValue(), testCase.expectedInitialHint);
    }
    await next();
  }
  await page.waitForURL("**/rules");
  await button("확인 단계로").click();
  await button("맵 만들기").click();
  await page.waitForURL("**/maps");
  assert.equal(writes.length, 1);
  assert.deepEqual(
    writes[0].body.songs.map(({ title, artist, answers, clue }) => ({ title, artist, answers, clue })),
    cases.map((testCase, index) => ({
      title: testCase.editedTitle ?? testCase.expectedTitle,
      artist: testCase.artist,
      answers: testCase.expectedAnswersText.split(", "),
      clue: `일반 힌트 ${index + 1}`,
    })),
  );
  console.log(`Passed mocked YouTube title aliases at ${viewport.width}px: trimmed unique aliases, first display title, title toggle off, single/empty titles, unchanged artist/work and manual title`);
  console.log(`Passed separate YouTube initial hints at ${viewport.width}px: Korean answers only, ordinary hints remain manual`);
  await page.context().close();
}

async function verifyInitialHintEditing(browser, viewport) {
  const { page, writes } = await preparePage(browser, viewport, []);
  await page.goto(`${origin}/create-map/basics`);
  const wizard = page.locator(".map-wizard");
  const button = (name) => wizard.getByRole("button", { name, exact: true });
  const next = () => button("다음").click();
  const title = page.locator("#song-field-title");
  const clue = page.locator("#song-field-clue");
  const answers = page.locator("#song-field-answers");
  const initialHint = page.locator("#song-field-initial-hint");
  await page.locator("#map-field-name").fill("별도 초성 힌트");
  await page.locator("#map-field-description").fill("수동 힌트를 보존합니다.");
  await next();
  await button("+ 빈 곡").click();
  await wizard.getByLabel("유튜브 URL (한 줄에 하나씩)").fill(makeSong(0).audioSourceValue);
  await button("조회 없이 링크 담기").click();
  await next();
  assert.equal(await clue.inputValue(), "");
  await title.fill("봄날");
  assert.equal(await clue.inputValue(), "", "editing a title never fills the ordinary hint");
  assert.equal(await initialHint.inputValue(), "", "display title alone is not an answer");
  assert.equal(await initialHint.evaluate((input) => input.readOnly), true);
  await page.getByText("한국어 정답이 없어 초성 힌트가 없습니다.", { exact: true }).waitFor();
  await clue.fill("수동 힌트");
  await title.fill("Lemon");
  await page.locator("#song-field-artist").fill("다른 한국어 가수");
  for (const [value, expected] of [
    ["", ""],
    ["Lemon, さくら, 桜, 2026", ""],
    ["Lemon, 레몬", "ㄹㅁ"],
    ["봄날, 레몬", "ㅂㄴ"],
    [` , ${"봄날".normalize("NFD")}, Lemon`, "ㅂㄴ"],
    ["English, 까딱 빠져 쐐기", "ㄲㄸ ㅃㅈ ㅆㄱ"],
    ["English, 봄날 (Spring Day) 2026", "ㅂㄴ (****** ***) ****"],
    ["BTS 다이너마이트 2.0 (Remix) ♥", "*** ㄷㅇㄴㅁㅇㅌ *.* (*****) *"],
    ["봄날 😀 + ♥", "ㅂㄴ * * *"],
    ["English, ㄹㅁ, 레몬", "ㄹㅁ"],
    ["English, ㄳ, 레몬", "ㄹㅁ"],
  ]) {
    await answers.fill(value);
    assert.equal(await initialHint.inputValue(), expected);
    assert.equal(await clue.inputValue(), "수동 힌트", "answer edits never overwrite the ordinary hint");
  }
  await clue.fill("");
  await title.fill("Lemon");
  await answers.fill("Lemon, 레몬");
  assert.equal(await clue.inputValue(), "", "deliberately cleared hints are not overwritten");
  assert.equal(await initialHint.inputValue(), "ㄹㅁ");
  await next();
  await page.locator("#song-field-clue[aria-invalid=true]").waitFor();
  await clue.fill("수동 힌트");
  await button("음원·미리듣기·구간 설정").click();
  await page.locator("#song-field-source").fill(makeSong(0).audioSourceValue);
  await button("정답 입력으로").click();
  await next();
  await title.fill("さくら");
  assert.equal(await clue.inputValue(), "");
  await answers.fill("さくら, 사쿠라");
  assert.equal(await initialHint.inputValue(), "ㅅㅋㄹ");
  await clue.fill("일본의 봄 노래");
  await page.locator("#song-field-artist").fill("가수");
  await measure(page, "03-initial-hint", 5);
  await button("이전 곡").click();
  assert.equal(await clue.inputValue(), "수동 힌트");
  await button("다음 곡").click();
  assert.equal(await clue.inputValue(), "일본의 봄 노래");
  await next();
  await button("확인 단계로").click();
  await button("맵 만들기").click();
  await page.waitForURL("**/maps");
  const created = writes[0].body;
  assert.deepEqual(created.songs.map((song) => song.clue), ["수동 힌트", "일본의 봄 노래"]);
  assert.deepEqual(created.songs.map((song) => song.answers), [["Lemon", "레몬"], ["さくら", "사쿠라"]]);
  assert.ok(created.songs.every((song) => !("initialHint" in song)), "initial hints are derived, not stored in the map");
  await page.route(/\/api\/v2\/maps\/1(?:\?|$)/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { ...created, id: 1, songCount: 2 } })
      : route.fallback());
  await page.goto(`${origin}/edit-map/1/answers`);
  assert.equal(await initialHint.inputValue(), "ㄹㅁ");
  await title.fill("변경한 제목");
  await answers.fill("Lemon, 봄날, 레몬");
  assert.equal(await initialHint.inputValue(), "ㅂㄴ");
  assert.equal(await clue.inputValue(), "수동 힌트");
  await button("다음 곡").click();
  await title.fill("봄날");
  assert.equal(await initialHint.inputValue(), "ㅅㅋㄹ", "initial hints use answers rather than the changed title");
  assert.equal(await clue.inputValue(), "일본의 봄 노래", "saved hints are preserved");
  await wizard.getByRole("button", { name: "5. 확인 및 저장", exact: true }).click();
  await button("변경 저장").click();
  await page.waitForURL("**/maps");
  assert.deepEqual(writes[1].body.songs.map((song) => song.clue), ["수동 힌트", "일본의 봄 노래"]);
  assert.deepEqual(writes[1].body.songs[0].answers, ["Lemon", "봄날", "레몬"]);
  console.log(`Passed initial-hint editing/save at ${viewport.width}px: first Korean answer, NFC/initials/mixed text, title independence, manual/cleared/saved ordinary hints preserved`);
  await page.context().close();
}

const browser = await chromium.launch({ channel: process.env.MATO_BROWSER_CHANNEL || "msedge" });
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    if (!real) {
      await verifyYoutubeTitles(browser, viewport);
      await verifyInitialHintEditing(browser, viewport);
    }
    const { page, writes, nonce } = real ? await localPage(browser, viewport) : await preparePage(browser, viewport, [mapSummary]);
    page.setDefaultTimeout(10000);
    if (!real) await page.goto(`${origin}/maps`);
    await page.getByRole("button", { name: "+ 새 맵" }).click();
    const wizard = page.locator(".map-wizard");
    const button = (name) => wizard.getByRole("button", { name, exact: true });
    const next = () => button("다음").click();
    const name = real ? `검증 맵 ${nonce}` : longMapName;
    await page.locator("#map-field-name").waitFor();
    await measure(page, "01-basics", 4);
    await next();
    await page.locator("#map-field-name[aria-invalid=true]").waitFor();
    assert.equal(await page.locator("#map-field-name").evaluate((el) => el === document.activeElement), true);
    await page.locator("#map-field-name").fill(name);
    await page.locator("#map-field-description").fill("단계형 편집 흐름을 확인합니다.");
    await next();
    await page.waitForURL("**/songs");
    await next();
    await page.locator("#map-add-song-error").waitFor();
    await page.goBack();
    assert.equal(await page.locator("#map-field-name").inputValue(), name);
    await next();
    await page.waitForURL("**/songs");
    const links = wizard.locator("textarea");
    const firstUrl = makeSong(0).audioSourceValue;
    const secondUrl = "https://youtu.be/9bZkp7q19f0";
    await links.click();
    await links.fill(`${firstUrl}\n${secondUrl}`);
    assert.equal(await links.inputValue(), `${firstUrl}\n${secondUrl}`);
    await button("조회 없이 링크 담기").click();
    await wizard.locator(".map-wizard__song-row").nth(1).waitFor().catch(async (error) => {
      throw new Error(`${error.message}\n${await wizard.innerText()}`);
    });
    assert.equal(await wizard.locator(".map-wizard__song-row").count(), 2);
    await measure(page, "02-songs", 1);
    await button("엑셀·텍스트").click();
    await measure(page, "02-import", 3);
    await wizard.getByLabel("곡 줄 붙여넣기").fill(
      ["일괄 추가 곡", "테스트 가수", "힌트", "정답", "youtube", makeSong(0).audioSourceValue, "0", "30"].join("\t"),
    );
    await button("붙여넣은 곡 추가").click();
    assert.equal(await wizard.locator(".map-wizard__song-row").count(), 3);
    await wizard.getByLabel("3번 곡 관리").click();
    await button("복제").click();
    assert.equal(await wizard.locator(".map-wizard__song-row").count(), 4);
    await wizard.getByLabel("4번 곡 관리").click();
    await button("곡 삭제").click();
    assert.equal(await wizard.locator(".map-wizard__song-row").count(), 3);
    await next();
    await page.waitForURL("**/answers");
    await next();
    await page.locator("#song-field-title[aria-invalid=true]").waitFor();
    await fillSong(page, 0);
    await measure(page, "03-answers", 5);
    await button("음원·미리듣기·구간 설정").click();
    await measure(page, "03-source", 2);
    await button("미리듣기·구간").click();
    await wizard.getByLabel("시작 시점(초)").fill("5");
    await wizard.getByLabel("끝 시점(초)").fill("25");
    await measure(page, "03-clip", 2);
    await button("정답 입력으로").click();
    await button("다음 곡").click();
    await fillSong(page, 1);
    await button("이전 곡").click();
    assert.equal(await page.locator("#song-field-title").inputValue(), makeSong(0).title);
    await button("다음 곡").click();
    assert.equal(await page.locator("#song-field-title").inputValue(), makeSong(1).title);
    await next();
    await page.locator("#song-field-title").fill("변경한 일괄 추가 곡");
    assert.equal(await page.locator("#song-field-clue").inputValue(), "힌트", "imported hints are preserved");
    await next();
    await page.waitForURL("**/rules");
    await measure(page, "04-rules", 4);
    await verifyRulesContrast(page, "04-rules");
    await wizard.getByRole("combobox", { name: "문제 모드", exact: true }).selectOption("multi-score");
    assert.equal(await wizard.getByRole("combobox", { name: "다음 곡 진행", exact: true }).isDisabled(), true);
    await wizard.getByRole("checkbox", { name: "보임", exact: true }).uncheck();
    await verifyRulesContrast(page, "04-rules-disabled");
    await wizard.getByRole("checkbox", { name: "숨김", exact: true }).check();
    await wizard.getByRole("combobox", { name: "문제 모드", exact: true }).selectOption("single-lock");
    await wizard.getByRole("combobox", { name: "다음 곡 진행", exact: true }).selectOption("advance-on-correct");
    await button("시간·스킵·힌트 설정").click();
    await measure(page, "04-extra", 3);
    await verifyRulesContrast(page, "04-extra");
    await button("기본 규칙으로").click();
    await button("확인 단계로").click();
    await page.waitForURL("**/review");
    await wizard.getByText("모든 필수 항목을 입력했습니다.").waitFor();
    await measure(page, "05-review", 0);
    const post = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/v2/maps" && response.request().method() === "POST");
    await button("맵 만들기").click();
    const created = await post;
    assert.ok(created.ok(), `POST ${created.status()}: ${created.ok() ? "" : await created.text()}`);
    const payload = created.request().postDataJSON();
    assert.equal(payload.songs.length, 3);
    assert.deepEqual(payload.songs.map((song) => song.clue), [makeSong(0).clue, makeSong(1).clue, "힌트"]);
    assert.deepEqual([payload.songs[0].clipStartSeconds, payload.songs[0].clipEndSeconds], [5, 25]);
    assert.deepEqual([payload.roundTimeLimitSeconds, payload.skipVotesRequired, payload.hintRevealDelaySeconds], [30, 2, 8]);
    await page.waitForURL("**/maps");
    const id = real ? (await created.json()).id : 1;
    if (real) {
      await page.locator(".map-browser__list").getByText(name, { exact: true }).waitFor();
      await page.getByRole("button", { name: "선택 맵 편집" }).click();
    } else await page.goto(`${origin}/edit-map/${id}/basics`);
    await page.waitForURL(`**/edit-map/${id}/basics`);
    await page.locator("#map-field-name").waitFor();
    await wizard.getByRole("button", { name: "5. 확인 및 저장", exact: true }).click();
    await wizard.getByRole("button", { name: "3. 곡별 정답", exact: true }).click();
    await page.locator("#song-field-title").fill("");
    await wizard.getByRole("button", { name: "5. 확인 및 저장", exact: true }).click();
    await button("1번 곡의 제목을 입력해 주세요.").click();
    await page.locator("#song-field-title[aria-invalid=true]").waitFor();
    await page.locator("#song-field-title").fill("수정된 곡 제목");
    await wizard.getByRole("button", { name: "5. 확인 및 저장", exact: true }).click();
    const put = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/v2/maps/${id}` && response.request().method() === "PUT");
    await button("변경 저장").click();
    const updated = await put;
    assert.ok(updated.ok(), `PUT ${updated.status()}: ${updated.ok() ? "" : await updated.text()}`);
    assert.equal(updated.request().postDataJSON().songs[0].title, "수정된 곡 제목");
    assert.equal(updated.request().postDataJSON().songs[0].clue, makeSong(0).clue);
    await page.waitForURL("**/maps");
    if (real) {
      await page.goto(`${origin}/edit-map/${id}/answers`);
      await page.locator("#song-field-title").waitFor();
      assert.equal(await page.locator("#song-field-title").inputValue(), "수정된 곡 제목");
    } else assert.deepEqual(writes.map(({ method }) => method), ["POST", "PUT"]);
    await page.goto(`${origin}/roadmap`);
    assert.equal(await page.locator(".qp-shell--workbench").count(), 0);
    console.log(`Passed ${real ? "local Spring" : "mocked"} create/edit at ${viewport.width}px`);
    await page.context().close();
  }
} finally {
  await browser.close();
}
