// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import assert from "node:assert/strict";
import { test } from "node:test";
import { isChristmasLightsSeason } from "./christmas-lights";

test("lights are up from December 15 through December 31, every year", () => {
  for (const year of [2026, 2027, 2040]) {
    assert.equal(isChristmasLightsSeason(new Date(year, 11, 14, 23, 59, 59)), false);
    assert.equal(isChristmasLightsSeason(new Date(year, 11, 15)), true);
    assert.equal(isChristmasLightsSeason(new Date(year, 11, 31, 23, 59, 59)), true);
    assert.equal(isChristmasLightsSeason(new Date(year + 1, 0, 1)), false);
  }
});

test("other months are off", () => {
  assert.equal(isChristmasLightsSeason(new Date(2026, 10, 20)), false);
  assert.equal(isChristmasLightsSeason(new Date(2026, 6, 20)), false);
});
