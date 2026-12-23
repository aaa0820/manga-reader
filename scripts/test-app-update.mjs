import assert from "node:assert";
import { isUpdateNewerThanCurrent, shouldShowUpdate } from "../src/appUpdateLogic.ts";

// 当前构建 v1.0.244 / Build #244
const cur = { currentBuildNumber: 244, currentVersion: "1.0.244" };
const info = (label, version, isNewer = true) => ({ kind: "release", label, version, isNewer });

// 同版：旧缓存格式（无 version、isNewer=true）——真机 bug 复现
assert.equal(isUpdateNewerThanCurrent(info("#244", undefined), 244, "1.0.244"), false);
assert.equal(shouldShowUpdate(info("#244", undefined), cur), false);
assert.equal(shouldShowUpdate(info("#244", undefined), { ...cur, manual: true }), false);
// 同版：新格式带 version
assert.equal(shouldShowUpdate(info("#244", "1.0.244"), cur), false);
// 低版
assert.equal(shouldShowUpdate(info("#243", "1.0.243"), cur), false);
assert.equal(shouldShowUpdate(info("#200", undefined), cur), false);
// 高版
assert.equal(shouldShowUpdate(info("#245", "1.0.245"), cur), true);
assert.equal(shouldShowUpdate(info("#245", undefined), cur), true);
// 跳过此版：自动不弹，手动仍弹；跳过的是旧版不影响新版
assert.equal(shouldShowUpdate(info("#245", "1.0.245"), { ...cur, skippedKey: "release:#245" }), false);
assert.equal(shouldShowUpdate(info("#245", "1.0.245"), { ...cur, skippedKey: "release:#245", manual: true }), true);
assert.equal(shouldShowUpdate(info("#246", "1.0.246"), { ...cur, skippedKey: "release:#245" }), true);
// 稍后：当天不弹，次日弹
assert.equal(shouldShowUpdate(info("#245", "1.0.245"), { ...cur, snoozedKey: "release:#245", snoozedOn: "2026-12-23", today: "2026-12-23" }), false);
assert.equal(shouldShowUpdate(info("#245", "1.0.245"), { ...cur, snoozedKey: "release:#245", snoozedOn: "2026-12-23", today: "2026-12-24" }), true);
// unknown 不弹
assert.equal(shouldShowUpdate({ kind: "release", label: "最新版", isNewer: true, unknown: true }, cur), false);

console.log("appUpdate logic: all 13 cases passed");
