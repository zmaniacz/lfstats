// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/** True from December 15 through December 31, every year, in the date's local time zone. */
export function isChristmasLightsSeason(date: Date): boolean {
  return date.getMonth() === 11 && date.getDate() >= 15;
}
