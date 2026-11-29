// test/discovery-cache.test.mjs
// 用 node --test 跑（无需任何额外依赖）。被测代码是 TS，靠 node 22 的 type stripping 加载。
// 覆盖 0.1.5-local.1 的关键回归点：瞬时失败不得被当成"成功结果"缓存。
import { test } from "node:test";
import assert from "node:assert/strict";
import { DiscoveryCache, DEFAULT_MODEL } from "../src/models.ts";

test("TTL 内命中缓存，不重复请求", async () => {
  let calls = 0;
  const c = new DiscoveryCache({
    ttlMs: 10_000,
    fetchFn: async () => { calls++; return [DEFAULT_MODEL]; },
  });
  const a = await c.get("t", {});
  const b = await c.get("t", {});
  assert.equal(calls, 1);
  assert.equal(a, b);
});

test("瞬时失败返回 null，且不把失败写进缓存（下次立即重试）", async () => {
  let fail = true;
  let calls = 0;
  const c = new DiscoveryCache({
    ttlMs: 10_000,
    fetchFn: async () => { calls++; if (fail) throw new Error("ECONNRESET"); return [DEFAULT_MODEL]; },
  });
  assert.equal(await c.get("t", {}), null);
  fail = false;
  const ok = await c.get("t", {});
  assert.equal(ok.length, 1);
  assert.equal(calls, 2, "失败后必须能立刻重试，不能被 5min TTL 挡住");
});

test("401/403 向上抛出，不降级", async () => {
  const c = new DiscoveryCache({
    ttlMs: 10_000,
    fetchFn: async () => { const e = new Error("401"); e.status = 401; throw e; },
  });
  await assert.rejects(() => c.get("t", {}), /401/);
});

test("并发请求共用同一个 inflight", async () => {
  let calls = 0;
  const c = new DiscoveryCache({
    ttlMs: 10_000,
    fetchFn: async () => { calls++; await new Promise((r) => setTimeout(r, 10)); return [DEFAULT_MODEL]; },
  });
  const [a, b] = await Promise.all([c.get("t", {}), c.get("t", {})]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
});

// 快照权限回归：writeFile({mode}) 只在创建时生效，残留宽权限 .tmp 会让 rename 后的
// 目标仍是 664（含 access+refresh token，世界可读）。这里复刻 index.ts persistSnapshot
// 的写法，锁定"先 rm 再创建 + chmod 兜底"这一行为。
import * as fsp from "node:fs/promises";
import { writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("persistSnapshot 写法：残留宽权限 .tmp 也不会让快照变成世界可读", async () => {
  const dir = await fsp.mkdtemp(join(tmpdir(), "cb-snap-"));
  const target = join(dir, "codebuddy-auth.json");
  const tmp = target + ".tmp";
  // 上一次运行残留：宽权限
  writeFileSync(tmp, "stale");
  await fsp.chmod(tmp, 0o664);

  await fsp.rm(tmp, { force: true });
  await fsp.writeFile(tmp, JSON.stringify({ access: "SECRET" }), { encoding: "utf8", mode: 0o600 });
  await fsp.chmod(tmp, 0o600);
  await fsp.rename(tmp, target);

  assert.equal(statSync(target).mode & 0o777, 0o600);
  await fsp.rm(dir, { recursive: true, force: true });
});
