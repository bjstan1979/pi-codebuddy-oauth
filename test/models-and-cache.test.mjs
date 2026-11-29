// test/models-and-cache.test.mjs
import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteModelToPi, modelSupportsImages } from "../src/models.ts";
import { readCachedConfig, writeCachedConfig } from "../src/model-cache.ts";

test("图片模型附加 inputLimits 与 promptCache，且保留 deepseek 兜底", () => {
  const explicitImg = remoteModelToPi({
    id: "hy4std",
    name: "Hunyuan 4",
    supportsImages: true,
    credits: "x0.79",
  });
  assert.deepEqual(explicitImg.input, ["text", "image"]);
  assert.equal(explicitImg.name, "Hunyuan 4 · 0.79分");
  assert.equal(explicitImg.inputLimits?.maxRequestBytes, 200 * 1024 * 1024);
  assert.deepEqual(explicitImg.inputLimits?.images, {
    resize: { maxWidth: 4096, maxHeight: 4096, maxBytes: 10 * 1024 * 1024, jpegQuality: 85 },
    maxPerMessage: 10,
    maxPerRequest: 10,
  });
  assert.deepEqual(explicitImg.promptCache, { short: 300, long: 3600 });

  // 本地定制保留：deepseek 未显式返回 supportsImages 时仍识别为图片模型
  const deepseekFallback = remoteModelToPi({
    id: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
  });
  assert.equal(modelSupportsImages({ id: "deepseek-v4.1-flash", name: "DeepSeek" }), true);
  assert.deepEqual(deepseekFallback.input, ["text", "image"]);
  assert.ok(deepseekFallback.inputLimits?.images);
  assert.deepEqual(deepseekFallback.promptCache, { short: 300, long: 3600 });

  // 显式 disabledMultimodal 或 supportsImages: false 不注册图片能力与 inputLimits
  const textOnly = remoteModelToPi({
    id: "claude-text",
    name: "Claude Text",
    supportsImages: false,
  });
  assert.deepEqual(textOnly.input, ["text"]);
  assert.equal(textOnly.inputLimits, undefined);
  assert.deepEqual(textOnly.promptCache, { short: 300, long: 3600 });

  const disabledMulti = remoteModelToPi({
    id: "gpt-5",
    name: "GPT 5",
    supportsImages: true,
    disabledMultimodal: true,
  });
  assert.deepEqual(disabledMulti.input, ["text"]);
  assert.equal(disabledMulti.inputLimits, undefined);
});

test("model-cache v2 持久化原始 RemoteConfig 并忽略 v1 旧缓存", async () => {
  const dir = await fsp.mkdtemp(join(tmpdir(), "cb-cache-v2-"));
  const cachePath = join(dir, "codebuddy-models-cache.json");
  try {
    // 写入 v1 格式旧缓存 → readCachedConfig 应返回 undefined
    await fsp.writeFile(
      cachePath,
      JSON.stringify({ version: 1, updatedAt: Date.now(), models: [{ id: "auto", name: "Auto" }] }),
      "utf8",
    );
    assert.equal(await readCachedConfig(cachePath), undefined);

    // 写入 v2 缓存并读回，随后通过 remoteModelToPi 重新映射
    const config = {
      models: [
        { id: "glm-5.2", name: "GLM 5.2", supportsImages: true, credits: "x0.8" },
      ],
      promotions: [
        {
          id: "p1",
          kind: "discount",
          enabled: true,
          modelIds: ["glm-5.2"],
          badge: { label: "夜间折扣" },
          discount: { factor: 0.5 },
        },
      ],
    };
    await writeCachedConfig(config, cachePath);
    const loaded = await readCachedConfig(cachePath);
    assert.deepEqual(loaded, config);

    const mapped = loaded.models.map((m) => remoteModelToPi(m, loaded.promotions));
    assert.equal(mapped[0].name, "GLM 5.2 · 0.4分(夜间折扣5折)");
    assert.ok(mapped[0].inputLimits?.images);
    assert.deepEqual(mapped[0].promptCache, { short: 300, long: 3600 });
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
