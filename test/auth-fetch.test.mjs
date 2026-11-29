// test/auth-fetch.test.mjs
// 用 bun test 跑（bun 原生支持 import "./x.ts" 与 TS parameter properties；node 22 的
// type stripping 做不到这两点，所以这里刻意选 bun）。
// 覆盖 0.1.5-local.1 的拦截器契约，全部用 stub fetch，不触网。
import { test } from "bun:test";
import assert from "node:assert/strict";
import { createAuthFetch } from "../src/auth-fetch.ts";
import { getConfig, resolveServerUrl } from "../src/config.ts";

const server = resolveServerUrl({ endpoint: "", network: "internal" });
const URL_ = "https://x/v2/chat/completions";
const noop = { debug() {}, info() {}, warn() {}, error() {} };
const identity = { tenantId: "", enterpriseId: "", userId: "" };

function makeFetch(overrides) {
  return createAuthFetch({
    getAuth: async () => ({ type: "oauth", access: "tok", refresh: "r", expires: 0 }),
    server,
    buildAuthHeaders: () => ({}),
    resolveIdentity: () => identity,
    decodeJwtPayload: () => null,
    refreshAndPersist: async () => null,
    cfg: getConfig(),
    logger: noop,
    chatCompletionsPath: "/v2/chat/completions",
    ...overrides,
  });
}

test("同一 access token 只解一次 JWT（identity 记忆化生效）", async () => {
  let decodes = 0;
  let authHeaderCalls = 0;
  const f = makeFetch({
    buildAuthHeaders: () => { authHeaderCalls++; return {}; },
    decodeJwtPayload: () => { decodes++; return {}; },
    fetchImpl: async () => new Response("ok"),
  });
  for (let i = 0; i < 3; i++) await f(URL_, { method: "POST", body: "{}" });
  assert.equal(authHeaderCalls, 3, "每个请求都要注入鉴权头");
  assert.equal(decodes, 1, "JWT 只解一次");
});

test("CODEBUDDY_TRANSIENT_400_RETRIES 被钳到退避表长度 4", () => {
  const prev = process.env.CODEBUDDY_TRANSIENT_400_RETRIES;
  process.env.CODEBUDDY_TRANSIENT_400_RETRIES = "200";
  try {
    const cfg = getConfig();
    assert.equal(cfg.transient400Retries, 4);
  } finally {
    if (prev === undefined) delete process.env.CODEBUDDY_TRANSIENT_400_RETRIES;
    else process.env.CODEBUDDY_TRANSIENT_400_RETRIES = prev;
  }
});

test("瞬时 400(11133) 重试一次后成功", async () => {
  let n = 0;
  const f = makeFetch({
    fetchImpl: async () => {
      n++;
      return n === 1
        ? new Response(JSON.stringify({ code: 11133 }), { status: 400 })
        : new Response("ok", { status: 200 });
    },
  });
  // 第一档退避是 1s
  const res = await f(URL_, { method: "POST", body: "{}" });
  assert.equal(res.status, 200);
  assert.equal(n, 2);
});

test("非 11133 的 400 原样透传", async () => {
  const f = makeFetch({
    fetchImpl: async () => new Response(JSON.stringify({ code: 11128 }), { status: 400 }),
  });
  const res = await f(URL_, { method: "POST", body: "{}" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 11128);
});

test("重试耗尽后 body 仍可读（不抛 Body is unusable）", async () => {
  const f = makeFetch({
    cfg: { ...getConfig(), transient400Retries: 0 },
    fetchImpl: async () => new Response(JSON.stringify({ code: 11133, msg: "gw" }), { status: 400 }),
  });
  const res = await f(URL_, { method: "POST", body: "{}" });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /11133/);
});

test("401 → 刷新一次并用新 token 重试", async () => {
  let current = { type: "oauth", access: "old", refresh: "r", expires: 0 };
  const seen = [];
  let refreshes = 0;
  const f = makeFetch({
    getAuth: async () => current,
    buildAuthHeaders: (a) => ({ Authorization: `Bearer ${a.access}` }),
    refreshAndPersist: async () => {
      refreshes++;
      current = { type: "oauth", access: "new", refresh: "r2", expires: 0 };
      return current;
    },
    fetchImpl: async (_u, init) => {
      seen.push(init.headers.get("Authorization"));
      return init.headers.get("Authorization") === "Bearer new"
        ? new Response("ok")
        : new Response("{}", { status: 401 });
    },
  });
  assert.equal((await f(URL_, { method: "POST", body: "{}" })).status, 200);
  assert.deepEqual(seen, ["Bearer old", "Bearer new"]);
  assert.equal(refreshes, 1);
});

test("未认证返回 401 JSON（不抛异常，保留指引）", async () => {
  const f = makeFetch({
    getAuth: async () => null,
    fetchImpl: async () => new Response("should not be called"),
  });
  const res = await f(URL_, { method: "POST", body: "{}" });
  assert.equal(res.status, 401);
  assert.match(await res.text(), /\/login codebuddy/);
});

test("非 chat/completions 的 URL 直接透传", async () => {
  const f = makeFetch({ fetchImpl: async () => new Response("passthrough") });
  const res = await f("https://x/v3/config", {});
  assert.equal(await res.text(), "passthrough");
});
