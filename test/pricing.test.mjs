// test/pricing.test.mjs
import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  parseCredits,
  formatCreditsValue,
  formatFactor,
  inDailyWindow,
  isPromotionActive,
  bestPromotion,
  anyPromotion,
  priceLabelForModel,
  priceStatusForModel,
} from "../src/pricing.ts";

test("parseCredits 解析合法与非法积分字符串", () => {
  assert.equal(parseCredits("x0.79"), 0.79);
  assert.equal(parseCredits("X1.5"), 1.5);
  assert.equal(parseCredits("0"), 0);
  assert.equal(parseCredits("x0"), 0);
  assert.equal(parseCredits(" .5 "), 0.5);
  assert.equal(parseCredits("x"), null);
  assert.equal(parseCredits(""), null);
  assert.equal(parseCredits(undefined), null);
  assert.equal(parseCredits("-1"), null);
});

test("formatCreditsValue 与 formatFactor 格式化", () => {
  assert.equal(formatCreditsValue(0.79), "0.79");
  assert.equal(formatCreditsValue(0.395), "0.4");
  assert.equal(formatCreditsValue(0), "0");
  assert.equal(formatFactor(0.5), "5折");
  assert.equal(formatFactor(0.75), "7.5折");
});

test("inDailyWindow 支持普通时段与跨午夜时段", () => {
  assert.equal(inDailyWindow(10 * 60, { start: "09:00", end: "18:00" }), true);
  assert.equal(inDailyWindow(18 * 60, { start: "09:00", end: "18:00" }), false);
  // 跨午夜 23:00–07:50
  const night = { start: "23:00", end: "07:50" };
  assert.equal(inDailyWindow(23 * 60, night), true);
  assert.equal(inDailyWindow(2 * 60 + 30, night), true);
  assert.equal(inDailyWindow(7 * 60 + 49, night), true);
  assert.equal(inDailyWindow(7 * 60 + 50, night), false);
  assert.equal(inDailyWindow(12 * 60, night), false);
});

const nightPromo = {
  id: "night-50",
  kind: "discount",
  enabled: true,
  priority: 10,
  modelIds: ["glm-5.2"],
  badge: { label: "夜间折扣" },
  discount: { factor: 0.5 },
  schedule: {
    timezone: "Asia/Shanghai",
    validFrom: "2026-01-01T00:00:00Z",
    validUntil: "2027-01-01T00:00:00Z",
    daily: [{ start: "23:00", end: "07:50" }],
  },
};

test("夜间促销按时段生效与未生效时的价格文案与状态栏文案", () => {
  // 2026-11-29 23:30 Asia/Shanghai = 2026-11-29T15:30:00Z
  const duringNight = new Date("2026-11-29T15:30:00Z");
  // 2026-11-29 14:00 Asia/Shanghai = 2026-11-29T06:00:00Z
  const duringDay = new Date("2026-11-29T06:00:00Z");

  assert.equal(isPromotionActive(nightPromo, duringNight), true);
  assert.equal(isPromotionActive(nightPromo, duringDay), false);

  assert.equal(bestPromotion([nightPromo], "glm-5.2", duringNight)?.id, "night-50");
  assert.equal(bestPromotion([nightPromo], "glm-5.2", duringDay), undefined);
  assert.equal(anyPromotion([nightPromo], "glm-5.2", duringDay)?.id, "night-50");

  assert.equal(
    priceLabelForModel("x0.8", [nightPromo], "glm-5.2", duringNight),
    "0.4分(夜间折扣5折)",
  );
  assert.equal(
    priceLabelForModel("x0.8", [nightPromo], "glm-5.2", duringDay),
    "0.8分",
  );

  assert.equal(
    priceStatusForModel("glm-5.2", "x0.8", [nightPromo], duringNight),
    "glm-5.2 0.4分(夜间折扣5折)",
  );
  assert.equal(
    priceStatusForModel("glm-5.2", "x0.8", [nightPromo], duringDay),
    "glm-5.2 0.8分 · 夜间折扣 23:00–07:50 至01/01",
  );
});

test("限时免费、纯角标、无价格与过期促销边界", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const freePromo = {
    kind: "discount",
    enabled: true,
    modelIds: ["hy3"],
    badge: { label: "限时免费" },
    discount: { factor: 0 },
  };
  const badgeOnly = {
    kind: "discount",
    enabled: true,
    modelIds: ["ds"],
    badge: { label: "错峰使用" },
  };
  const expired = {
    kind: "discount",
    enabled: true,
    modelIds: ["old"],
    badge: { label: "已过期" },
    discount: { factor: 0.5 },
    schedule: { validUntil: "2026-01-01T00:00:00Z" },
  };

  assert.equal(priceLabelForModel("x1", [freePromo], "hy3", now), "限时免费");
  assert.equal(priceStatusForModel("hy3", "x1", [freePromo], now), "hy3 限时免费");

  assert.equal(priceLabelForModel("x0.5", [badgeOnly], "ds", now), "0.5分(错峰使用)");
  assert.equal(anyPromotion([expired], "old", now), undefined);
  assert.equal(priceStatusForModel("auto", undefined, [], now), undefined);
});
