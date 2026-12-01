import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";

const origin = process.env.MATO_FE_URL || "http://localhost:5173";
const screenshotDir = process.env.MATO_TEST_SCREENSHOTS;
const before = process.env.ERRORS_BEFORE === "1";
const browser = await chromium.launch({ channel: process.env.MATO_BROWSER_CHANNEL || "msedge" });
const userId = `no-such-user-${Date.now()}`;

async function login(page, id = userId) {
  await page.goto(`${origin}/account`);
  await page.getByPlaceholder("로그인 아이디").fill(id);
  await page.getByPlaceholder("비밀번호", { exact: true }).fill("Invalid123!");
  await page.locator("form").getByRole("button", { name: "로그인" }).click();
}

try {
  for (const width of [1440, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: "block" });
    await login(page);
    const error = page.locator(".account-page__error");
    await error.waitFor();
    const text = await error.innerText();
    if (before) assert.match(text, /USER_NOT_FOUND/);
    else {
      assert.match(text, /사용자를 찾을 수 없습니다/);
      assert.match(text, /아이디/);
      assert.doesNotMatch(text, /USER_NOT_FOUND|\{|\}/);
      assert.equal(await error.getAttribute("role"), "alert");
    }
    if (screenshotDir) await page.screenshot({
      path: path.join(screenshotDir, `api-error-${before ? "before" : "after"}-${width}.png`), fullPage: true,
    });
    console.log(`${width}px real backend: ${text}`);
    await page.close();
  }
  if (!before) {
    const cases = [
      { body: { errorCode: "INVALID_PASSWORD", message: "비밀번호가 일치하지 않습니다." }, status: 401, expect: /비밀번호가 일치하지 않습니다.*확인/ },
      { body: { errorCode: "ID_ALREADY_EXISTS", message: "이미 사용 중인 아이디입니다." }, status: 409, expect: /이미 사용 중인 아이디입니다.*다른 아이디/ },
      { body: { errorCode: "INVALID_PASSWORD_CONFIRMATION", message: "비밀번호가 일치하지 않습니다." }, status: 400, expect: /비밀번호가 일치하지 않습니다.*확인/ },
      { body: { errorCode: "USER_NOT_FOUND", message: "사용자를 찾을 수 없습니다." }, status: 404, expect: /사용자를 찾을 수 없습니다.*아이디/ },
      { body: { errorCode: "OTHER", message: "직접 전달한 오류 안내입니다." }, status: 400, expect: /직접 전달한 오류 안내입니다/ },
      { body: { errorCode: "OTHER" }, status: 400, expect: /요청을 처리하지 못했습니다/ },
      { body: { errorCode: "toString" }, status: 400, expect: /요청을 처리하지 못했습니다/ },
      { body: { errorCode: "VALIDATION_FAILED", message: "아이디를 입력해 주세요." }, status: 400, expect: /아이디를 입력해 주세요/ },
      { body: { errorCode: "VALIDATION_FAILED", message: "userId: must not be blank" }, status: 400, expect: /입력한 내용을 확인/ },
      { body: { errorCode: "INTERNAL_SERVER_ERROR", message: "secret stack trace" }, status: 500, expect: /서버에 문제가 발생/ },
      { text: "<html>stack trace</html>", status: 502, expect: /서버에 문제가 발생/ },
      { text: "internal failure", status: 400, expect: /요청을 처리하지 못했습니다/ },
      { network: true, expect: /서버에 연결할 수 없습니다/ },
    ];
    for (const fixture of cases) {
      const page = await browser.newPage({ serviceWorkers: "block" });
      await page.route("**/api/users/login", (route) => {
        if (fixture.network) return route.abort("failed");
        if (fixture.body) return route.fulfill({ status: fixture.status, json: fixture.body });
        return route.fulfill({ status: fixture.status, body: fixture.text });
      });
      await login(page);
      const error = page.getByRole("alert");
      await error.waitFor();
      const text = await error.innerText();
      assert.match(text, fixture.expect);
      assert.doesNotMatch(text, /USER_NOT_FOUND|INVALID_PASSWORD|INTERNAL_SERVER_ERROR|stack trace|<html>|Failed to fetch/);
      console.log(`Fixture: ${text}`);
      await page.close();
    }
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.goto(`${origin}/account`);
    await page.route("**/api/v2/maps**", (route) => {
      const headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
      };
      return route.request().method() === "OPTIONS"
        ? route.fulfill({ status: 204, headers })
        : route.fulfill({ status: 401, headers, json: { errorCode: "UNAUTHORIZED", message: "로그인이 필요합니다." } });
    });
    const shared = await page.evaluate(async () => {
      const http = await import("/src/shared/api/http.ts");
      const maps = await import("/src/shared/api/maps.ts");
      const actions = [
        () => http.requestJson("/api/v2/maps"),
        () => http.requestVoid("/api/v2/maps", { method: "DELETE" }),
        () => maps.uploadMapAudioFile(new File(["test"], "test.mp3")),
      ];
      const results = [];
      for (const action of actions) {
        try {
          await action();
          results.push({ message: "unexpected success" });
        } catch (error) {
          results.push({ name: error.name, isApiError: error instanceof http.ApiError, status: error.status, message: error.message });
        }
      }
      const controller = new AbortController();
      controller.abort();
      try {
        await http.apiFetch("/api/v2/maps", { signal: controller.signal });
        results.push({ name: "unexpected success" });
      } catch (error) {
        results.push({ name: error.name });
      }
      return results;
    });
    for (const result of shared.slice(0, 3)) {
      assert.equal(result.name, "ApiError");
      assert.equal(result.status, 401);
      assert.match(result.message, /로그인이 필요합니다.*로그인 후/);
    }
    assert.ok(shared[0].isApiError && shared[1].isApiError);
    assert.equal(shared[3].name, "AbortError");
    console.log("Shared JSON, void and upload errors retain ApiError status; abort remains AbortError");
    await page.close();
  }
} finally {
  await browser.close();
}
