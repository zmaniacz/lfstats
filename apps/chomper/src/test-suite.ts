// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseTdf, ParseError, RejectionError } from "./parser.js";
import { simulate, runConsistencyCheck } from "./simulator.js";
import { simulateLaserball } from "./laserball/simulator.js";
import { LASERBALL_MISSION_TYPE } from "./laserball/types.js";
import { isNeutralTeam } from "./teams.js";
import type { ParsedTeam } from "./types.js";

const demoDir = resolve(import.meta.dirname, "../../../demo_files");
const lbDir = join(demoDir, "laserball");
// SM5 files carrying the logged resource lines (10-13). Every file here must
// take the logged-resources path; a fallback to inference is a failure.
const resourceLogDirName = "2026_update";
const resourceLogDir = join(demoDir, resourceLogDirName);

// Collect SM5 demo files (top-level) and Laserball demo files (laserball/ subdir).
const sm5Files = readdirSync(demoDir)
  .filter((f) => f.endsWith(".tdf"))
  .sort()
  .map((f) => ({ file: f, path: join(demoDir, f) }));
function collectSubdir(dir: string, prefix: string): { file: string; path: string }[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".tdf"))
      .sort()
      .map((f) => ({ file: `${prefix}/${f}`, path: join(dir, f) }));
  } catch {
    return []; // subdirectory absent — fine
  }
}
const lbFiles = collectSubdir(lbDir, "laserball");
const resourceLogFiles = collectSubdir(resourceLogDir, resourceLogDirName);
const entries = [...sm5Files, ...resourceLogFiles, ...lbFiles];

if (entries.length === 0) {
  console.error("No .tdf files found in demo_files/");
  process.exit(1);
}

for (const dir of [demoDir, lbDir, resourceLogDir]) {
  let stale: string[] = [];
  try {
    stale = readdirSync(dir).filter((f) => f.endsWith(".debug.json"));
  } catch {
    continue;
  }
  for (const f of stale) rmSync(join(dir, f));
  if (stale.length > 0) console.log(`Deleted ${stale.length} stale .debug.json files in ${dir}`);
}

// Heuristic: a downloaded file that is actually an HTML error page (404), not a TDF.
function looksLikeHtml(buf: Buffer): boolean {
  const head = buf.subarray(0, 64).toString("latin1").toLowerCase();
  return head.includes("<!doctype html") || head.includes("<html") || head.includes("<head");
}

// Neutral detection must not depend on the (center-localized) team name. These
// run regardless of what is in demo_files/.
{
  const team = (index: number, desc: string, colourEnum: number): ParsedTeam => ({
    index,
    desc,
    colourEnum,
    colourDesc: "",
    colourRgb: null,
  });
  const czech = [team(0, "Orange Team", 8), team(1, "Blue Team", 4), team(2, "Neutrální", 0)];
  const unlisted = [team(0, "Rot", 1), team(1, "Grün", 2), team(2, "Neutre", 0)];
  const colourNone = [team(0, "Team Turkey", 0), team(1, "Red", 1), team(2, "Neutral", 0)];
  const cases: [string, boolean][] = [
    ["Czech Neutral is neutral", isNeutralTeam(czech[2]!, czech)],
    ["Czech real team is not neutral", !isNeutralTeam(czech[0]!, czech)],
    ["unlisted-language Neutral is neutral", isNeutralTeam(unlisted[2]!, unlisted)],
    ["colour-None real team is not neutral", !isNeutralTeam(colourNone[0]!, colourNone)],
  ];
  const broken = cases.filter(([, ok]) => !ok).map(([name]) => name);
  if (broken.length > 0) {
    console.error(`FAIL [neutral detection] ${broken.join("; ")}`);
    process.exit(1);
  }
}

// A tab inside a codename splits line 3's desc field and shifts every later
// column; the parser must reject the row rather than read misaligned values.
{
  const tdf = (desc: string): Buffer =>
    Buffer.from(
      ";3/entity-start\ttime\tid\ttype\tdesc\tteam\tlevel\tcategory\tbattlesuit\tmemberId\r\n" +
        `3\t0\t#abc\tplayer\t${desc}\t0\t0\t3\tSuit\t123\r\n`,
      "utf16le",
    );
  const rejectsWith = (desc: string): string | null => {
    try {
      parseTdf(tdf(desc));
    } catch (err) {
      if (err instanceof RejectionError) return err.message;
    }
    return null;
  };
  const tabbed = rejectsWith("Foo\tBar");
  const plain = rejectsWith("Foo Bar");
  if (tabbed === null || !tabbed.includes("#abc")) {
    console.error(`FAIL [line 3 field count] tab in codename was not rejected`);
    process.exit(1);
  }
  if (plain !== null) {
    console.error(`FAIL [line 3 field count] valid codename was rejected: ${plain}`);
    process.exit(1);
  }
}

// An empty or blank upload must name itself, not surface as "Missing line type 0".
{
  const parseErrorOf = (buf: Buffer): string | null => {
    try {
      parseTdf(buf);
    } catch (err) {
      if (err instanceof ParseError && !(err instanceof RejectionError)) return err.message;
    }
    return null;
  };
  const empty = parseErrorOf(Buffer.alloc(0));
  const blank = parseErrorOf(Buffer.from([0xff, 0xfe, ...Buffer.from("\r\n\r\n", "utf16le")]));
  if (empty === null || !empty.includes("empty")) {
    console.error(`FAIL [empty file] got ${JSON.stringify(empty)}`);
    process.exit(1);
  }
  if (blank === null || !blank.includes("no TDF lines")) {
    console.error(`FAIL [blank file] got ${JSON.stringify(blank)}`);
    process.exit(1);
  }
}

console.log(`Running ingest on ${entries.length} TDF files...\n`);

let passed = 0;
let failed = 0;
let skipped = 0;
const failures: { file: string; reason: string }[] = [];
const skips: { file: string; reason: string }[] = [];
const passes: string[] = [];

for (const { file, path: filePath } of entries) {
  const debugPath = filePath.replace(".tdf", ".debug.json");

  let buffer: Buffer;
  try {
    buffer = readFileSync(filePath);
  } catch (err) {
    const reason = `Cannot read file: ${(err as Error).message}`;
    console.error(`FAIL [read error] ${file}`);
    failures.push({ file, reason });
    failed++;
    continue;
  }

  // Some downloaded samples are HTML 404 error pages, not TDFs — skip gracefully.
  if (looksLikeHtml(buffer)) {
    console.log(`SKIP ${file} (not a TDF — HTML page)`);
    skips.push({ file, reason: "not a TDF (HTML page)" });
    skipped++;
    continue;
  }

  let parsed;
  try {
    parsed = parseTdf(buffer);
  } catch (err) {
    if (err instanceof RejectionError) {
      console.log(`PASS [rejected] ${file} — ${err.message}`);
      passes.push(file);
      passed++;
      continue;
    }
    const reason = err instanceof ParseError ? err.message : String(err);
    console.error(`FAIL [parse error] ${file}`);
    failures.push({ file, reason });
    failed++;
    continue;
  }

  // --- Laserball: validate the goals↔line-5-score invariant (no line-7 truth) ---
  if (parsed.meta.missionType === LASERBALL_MISSION_TYPE) {
    let lb;
    try {
      lb = simulateLaserball(parsed);
    } catch (err) {
      console.error(`FAIL [lb sim error] ${file}`);
      failures.push({ file, reason: String(err) });
      failed++;
      continue;
    }
    const lbDebug = {
      missionType: parsed.meta.missionType,
      outcome: lb.outcome,
      actualDuration: lb.actualDuration,
      goalCheck: lb.goalCheck,
      teams: lb.teams,
      playerCount: lb.playerStats.size,
      eventCount: lb.events.length,
    };
    writeFileSync(debugPath, JSON.stringify(lbDebug, null, 2));
    if (lb.goalCheck.ok) {
      console.log(`PASS [lb] ${file} (${lb.outcome}, ${lb.playerStats.size} players)`);
      passes.push(file);
      passed++;
    } else {
      console.error(`FAIL [lb goal/score mismatch] ${file}`);
      failures.push({ file, reason: JSON.stringify(lb.goalCheck, null, 2) });
      failed++;
    }
    continue;
  }

  if (parsed.meta.missionType !== 5) {
    const skipReason = `mission type ${parsed.meta.missionType}`;
    console.log(`SKIP ${file} (${skipReason})`);
    skips.push({ file, reason: skipReason });
    skipped++;
    continue;
  }

  // Capture exit codes before simulate() merges restart generations and rewrites
  // entity-end IDs — the pre-merge codes are what the invariant below checks.
  const exitsByEntity = new Map<string, string[]>();
  for (const end of parsed.entityEnds) {
    if (!end.id.startsWith("#")) continue;
    const arr = exitsByEntity.get(end.id) ?? [];
    arr.push(end.exitType);
    exitsByEntity.set(end.id, arr);
  }

  const simResult = simulate(parsed);

  // Invariant: exactly one Neutral team, the last one, with colour-enum 0 (TDF_Spec
  // line type 2), holding no players and given no result. Catches a localized
  // Neutral name ("Neutrální") being scored as a third team that lost.
  const neutralViolations: string[] = [];
  const teams = parsed.teams;
  const neutralTeams = teams.filter((t) => isNeutralTeam(t, teams));
  const lastTeamIndex = Math.max(...teams.map((t) => t.index));
  if (neutralTeams.length !== 1 || neutralTeams[0]!.index !== lastTeamIndex) {
    neutralViolations.push(
      `expected one Neutral team at index ${lastTeamIndex}, got [${neutralTeams.map((t) => `${t.index}:${t.desc}`).join(", ")}]`,
    );
  }
  for (const t of teams) {
    const neutral = isNeutralTeam(t, teams);
    if (neutral !== (t.colourEnum === 0)) {
      neutralViolations.push(
        `team ${t.index} "${t.desc}" colour-enum ${t.colourEnum}, neutral=${neutral}`,
      );
    }
    const result = simResult.teams.find((st) => st.tdfTeamIndex === t.index)?.result ?? null;
    if (neutral && result !== null) {
      neutralViolations.push(`Neutral team ${t.index} "${t.desc}" got result ${result}`);
    }
  }
  for (const [id, ps] of simResult.playerStats) {
    const t = teams.find((pt) => pt.index === ps.teamIndex);
    if (t && isNeutralTeam(t, teams)) neutralViolations.push(`player ${id} is on the Neutral team`);
  }

  const sm5StatsById = new Map(parsed.sm5Stats.map((s) => [s.id, s]));
  const { discrepancies, ghostShots, warnings } = runConsistencyCheck(
    simResult.playerStats,
    sm5StatsById,
    simResult.resourceLog,
  );
  const resourceMode = simResult.resourceLog ? "logged" : "inferred";
  if (file.startsWith(`${resourceLogDirName}/`) && resourceMode !== "logged") {
    discrepancies.push("expected logged resources (lines 11-13) but fell back to inference");
  }

  // Invariant: exit code "04" means the player exhausted their lives, and that is
  // terminal — a later registration (replacement vest, or a referee putting an
  // eliminated player back in) cannot undo it. A dropped elimination silently
  // flips a game from an elimination win to a score win, so assert that every
  // "04" still shows up as a genuine elimination somewhere in the player's
  // surviving generations. Checked against siblings because a mid-game position
  // change keeps generations as separate scorecards rather than merging them.
  const eliminationViolations: string[] = [];
  for (const [externalId, exits] of exitsByEntity) {
    if (!exits.includes("04")) continue;
    const survivors = [...simResult.playerStats.entries()].filter(
      ([id]) => id === externalId || id.startsWith(`${externalId}_gen`),
    );
    if (survivors.length === 0) continue;
    if (!survivors.some(([, ps]) => ps.eliminatedInGame && ps.lives === 0)) {
      eliminationViolations.push(
        `${externalId} exits=[${exits.join(">")}] but no surviving generation is eliminated ` +
          `(${survivors.map(([id, ps]) => `${id}: eliminatedInGame=${ps.eliminatedInGame} lives=${ps.lives}`).join(", ")})`,
      );
    }
  }

  // Invariant: uptime + resupply_downtime + other_downtime is the player's time in
  // game — from mission start (or a later join) to mission end or elimination.
  // A re-deactivation in state 2, or an elimination while down, must not drop the
  // down period already elapsed. Restart-merged players span two registrations and
  // kicked players leave without an elimination, so neither has a single window.
  const timeViolations: string[] = [];
  const missionStart = parsed.events.find((e) => e.type === "0100")?.time;
  const missionEnd = parsed.events.find((e) => e.type === "0101")?.time;
  if (missionStart !== undefined && missionEnd !== undefined) {
    for (const [id, ps] of simResult.playerStats) {
      if (ps.hadRestart || (ps.isEliminated && !ps.eliminatedInGame)) continue;
      const joinTime = parsed.entities.find((e) => e.id === id)?.time ?? missionStart;
      const start = Math.max(missionStart, joinTime);
      const end = ps.eliminatedInGame ? ps.eliminatedAt! : missionEnd;
      const accounted = ps.uptime + ps.resupplyDowntime + ps.otherDowntime;
      if (accounted !== end - start) {
        timeViolations.push(
          `${id}: uptime ${ps.uptime} + resupply ${ps.resupplyDowntime} + other ${ps.otherDowntime} = ${accounted}, time in game ${end - start}`,
        );
      }
    }
  }

  const debugOut = {
    consistencyCheck: {
      passed:
        discrepancies.length === 0 &&
        eliminationViolations.length === 0 &&
        neutralViolations.length === 0 &&
        timeViolations.length === 0,
      discrepancies,
      eliminationViolations,
      neutralViolations,
      timeViolations,
      ghostShots,
      warnings,
    },
    resourceMode,
    stepCount: [...simResult.steps.values()].reduce((n, steps) => n + steps.length, 0),
    events: simResult.events.map((e, i) => ({ index: i, ...e })),
    playerStates: Object.fromEntries(
      [...simResult.playerStats.entries()].map(([id, ps]) => [
        id,
        {
          ...ps,
          stateSnapshots: ps.stateSnapshots.map((snap) => ({
            ...snap,
            time: simResult.events[snap.eventIndex]?.time ?? null,
            eventType: simResult.events[snap.eventIndex]?.eventType ?? null,
          })),
          tdf: sm5StatsById.get(id) ?? null,
        },
      ]),
    ),
  };

  writeFileSync(debugPath, JSON.stringify(debugOut, null, 2));

  if (
    discrepancies.length === 0 &&
    eliminationViolations.length === 0 &&
    neutralViolations.length === 0 &&
    timeViolations.length === 0
  ) {
    console.log(`PASS ${file}`);
    passes.push(file);
    passed++;
  } else if (neutralViolations.length > 0) {
    console.error(`FAIL [neutral team] ${file}`);
    failures.push({ file, reason: JSON.stringify(neutralViolations, null, 2) });
    failed++;
  } else if (eliminationViolations.length > 0) {
    console.error(`FAIL [dropped elimination] ${file}`);
    failures.push({
      file,
      reason: JSON.stringify([...eliminationViolations, ...discrepancies], null, 2),
    });
    failed++;
  } else if (timeViolations.length > 0) {
    console.error(`FAIL [time in game] ${file}`);
    failures.push({
      file,
      reason: JSON.stringify([...timeViolations, ...discrepancies], null, 2),
    });
    failed++;
  } else {
    console.error(`FAIL [consistency] ${file}`);
    failures.push({
      file,
      reason: JSON.stringify(discrepancies, null, 2),
    });
    failed++;
  }
}

const total = passed + failed + skipped;
console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped out of ${total} files`);

if (failures.length > 0) {
  console.error("\nFailures:");
  for (const { file, reason } of failures) {
    console.error(`\n  ${file}\n    ${reason.replace(/\n/g, "\n    ")}`);
  }
}

const logsDir = resolve(import.meta.dirname, "../logs");
mkdirSync(logsDir, { recursive: true });

const timestamp = new Date().toISOString();
const fileTimestamp = timestamp.replace(/:/g, "-").replace(/\..+$/, "");
const logPath = join(logsDir, `test-suite-${fileTimestamp}.log`);

const lines: string[] = [
  `Test Suite Run: ${timestamp}`,
  `Files: ${total} total, ${passed} passed, ${failed} failed, ${skipped} skipped`,
  "",
];

if (passes.length > 0) {
  lines.push(`PASSED (${passes.length}):`);
  for (const file of passes) lines.push(`  ${file}`);
  lines.push("");
}

if (skips.length > 0) {
  lines.push(`SKIPPED (${skips.length}):`);
  for (const { file, reason } of skips) lines.push(`  ${file} (${reason})`);
  lines.push("");
}

if (failures.length > 0) {
  lines.push(`FAILED (${failures.length}):`);
  for (const { file, reason } of failures) {
    lines.push(`  ${file}`);
    lines.push(`    ${reason.replace(/\n/g, "\n    ")}`);
    lines.push("");
  }
}

writeFileSync(logPath, lines.join("\n"));
console.log(`\nLog written to ${logPath}`);

if (failures.length > 0) process.exit(1);
