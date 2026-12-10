// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type {
  ParsedTdf,
  ParsedTeam,
  ParsedEntity,
  ParsedEvent,
  ParsedScore,
  ParsedEntityEnd,
  ParsedSm5Stats,
  ParsedPlayerState,
  ParsedResourceDelta,
  ParsedStep,
  ResourceKind,
} from "./types.js";

// Resource line types (lives/shots/missiles running totals).
const RESOURCE_LINE_KINDS: Record<string, ResourceKind> = {
  "11": "lives",
  "12": "shots",
  "13": "missiles",
};

export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

// A RejectionError signals a game that is structurally invalid and should be
// routed to the error bucket with status "rejected" rather than "failed".
export class RejectionError extends ParseError {
  constructor(message: string) {
    super(message);
    this.name = "RejectionError";
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function parseTdf(buffer: Buffer): ParsedTdf {
  // Caught before parsing so the error names the actual problem. Otherwise an empty
  // upload falls through to "Missing line type 0", which reads like a malformed file.
  if (buffer.length === 0) {
    throw new ParseError("File is empty (0 bytes) — the upload contained no data");
  }

  const text = decodeUtf16Le(buffer);
  const lines = text.split("\r\n").filter((l) => l.length > 0);
  if (lines.length === 0) {
    throw new ParseError(`File contains no TDF lines (${buffer.length} bytes, all blank)`);
  }

  // Track the most recently seen schema comment per line type
  const schemaColumns = new Map<string, string[]>();

  let meta: ParsedTdf["meta"] | null = null;
  const teams: ParsedTeam[] = [];
  const entities: ParsedEntity[] = [];
  const events: ParsedEvent[] = [];
  const scores: ParsedScore[] = [];
  const entityEnds: ParsedEntityEnd[] = [];
  const sm5Stats: ParsedSm5Stats[] = [];
  const playerStateLog: ParsedPlayerState[] = [];
  const resourceLog: ParsedResourceDelta[] = [];
  const stepLog: ParsedStep[] = [];

  for (const line of lines) {
    // Schema comment line — update column list for the following line type.
    // The first field is the line type followed by a human-readable name
    // (";1/mission", ";3/entity-start"); only the numeric part is the key the
    // data lines are looked up by.
    if (line.startsWith(";")) {
      const parts = line.slice(1).split("\t");
      const lineType = parts[0]?.split("/")[0];
      if (lineType !== undefined && lineType !== "") {
        schemaColumns.set(lineType, parts.slice(1));
      }
      continue;
    }

    const fields = line.split("\t");
    const lineType = fields[0];

    switch (lineType) {
      case "0":
        meta = parseLine0(fields);
        break;
      case "1":
        if (meta === null) throw new ParseError("Line type 1 before line type 0");
        parseLine1(fields, schemaColumns.get("1") ?? [], meta);
        break;
      case "2":
        teams.push(parseLine2(fields, schemaColumns.get("2") ?? []));
        break;
      case "3":
        entities.push(parseLine3(fields, schemaColumns.get("3") ?? []));
        break;
      case "4":
        events.push(parseLine4(fields));
        break;
      case "5":
        scores.push(parseLine5(fields));
        break;
      case "6":
        entityEnds.push(parseLine6(fields));
        break;
      case "7":
        sm5Stats.push(parseLine7(fields));
        break;
      case "9":
        // Type 9 lines became reliable in SM5 2.005. In earlier SM5 files they
        // may appear as a test artefact but their data is unreliable — discard
        // them so the simulator falls back to synthetic 4000ms+4000ms timers.
        // Laserball (and other non-SM5 modes) record reliable state logs from
        // 2.004 onward, and their simulators depend on them, so admit line 9 for
        // any non-SM5 game regardless of file version.
        if (meta !== null && (meta.fileVersion >= 2.005 || meta.missionType !== 5)) {
          playerStateLog.push(parseLine9(fields));
        }
        break;
      case "10":
        stepLog.push(parseDeltaLine(fields, schemaColumns.get("10") ?? []));
        break;
      case "11":
      case "12":
      case "13":
        resourceLog.push({
          ...parseDeltaLine(fields, schemaColumns.get(lineType) ?? []),
          kind: RESOURCE_LINE_KINDS[lineType]!,
        });
        break;
      // Ignore unknown line types
    }
  }

  if (meta === null) throw new ParseError("Missing line type 0 (info)");

  const playerEntities = entities.filter((e) => e.type === "player" && e.category > 0);
  if (playerEntities.length > 0 && sm5Stats.length === 0) {
    throw new RejectionError("Incomplete TDF - missing scorecard data");
  }

  // Detect mid-game position changes: same entity ID appearing more than once
  // with a different category (position). Each subsequent registration becomes a
  // new "generation" with a disambiguated internal ID. The external ID routing
  // table lets the simulator resolve the correct state by event timestamp.
  const entityRouting = buildEntityRouting(entities, sm5Stats, entityEnds);

  // Resource lines (11/12/13) arrived without a file-version bump, so detect
  // them by content: every schema must be declared and every player must have
  // an initial lives line. Anything partial falls back to inference.
  const livesSeeded = new Set(resourceLog.filter((r) => r.kind === "lives").map((r) => r.entity));
  meta.hasResourceLog =
    ["11", "12", "13"].every((t) => schemaColumns.has(t)) &&
    playerEntities.length > 0 &&
    playerEntities.every((e) => livesSeeded.has(e.originalId));
  meta.hasStepLog = schemaColumns.has("10");

  return {
    meta,
    teams,
    entities,
    events,
    scores,
    entityEnds,
    sm5Stats: mergeDuplicateSm5Stats(sm5Stats),
    playerStateLog,
    resourceLog: meta.hasResourceLog ? resourceLog : [],
    stepLog,
    entityRouting,
  };
}

// When hardware glitches, a player's section 7 scorecard can appear twice in
// the same TDF. The accumulated counters (shots fired, hits, etc.) reflect only
// one of the two periods, while section 4 events cover both. Merge duplicates
// by summing accumulated fields and keeping the last entry's residuals
// (livesLeft, shotsLeft), which represent the true end-of-game state.
function mergeDuplicateSm5Stats(stats: ParsedSm5Stats[]): ParsedSm5Stats[] {
  const seen = new Map<string, ParsedSm5Stats>();
  for (const s of stats) {
    const existing = seen.get(s.id);
    if (!existing) {
      seen.set(s.id, { ...s });
    } else {
      existing.shotsHit += s.shotsHit;
      existing.shotsFired += s.shotsFired;
      existing.timesZapped += s.timesZapped;
      existing.timesMissiled += s.timesMissiled;
      existing.missileHits += s.missileHits;
      existing.nukesDetonated += s.nukesDetonated;
      existing.nukesActivated += s.nukesActivated;
      existing.nukeCancels += s.nukeCancels;
      existing.medicHits += s.medicHits;
      existing.ownMedicHits += s.ownMedicHits;
      existing.medicNukes += s.medicNukes;
      existing.scoutRapid += s.scoutRapid;
      existing.lifeBoost += s.lifeBoost;
      existing.ammoBoost += s.ammoBoost;
      existing.penalties += s.penalties;
      existing.shot3Hit += s.shot3Hit;
      existing.ownNukeCancels += s.ownNukeCancels;
      existing.shotOpponent += s.shotOpponent;
      existing.shotTeam += s.shotTeam;
      existing.missiledOpponent += s.missiledOpponent;
      existing.missiledTeam += s.missiledTeam;
      // Residuals: last entry wins (true end-of-game state)
      existing.livesLeft = s.livesLeft;
      existing.shotsLeft = s.shotsLeft;
    }
  }
  return [...seen.values()];
}

// Detects two scenarios that require separate simulation generations:
//
//   1. Mid-game position change — same entity ID, different category on re-registration.
//      Each additional registration becomes a new generation (gen0 = original ID,
//      gen1+ = "{originalId}_gen{N}").
//
//   2. Same-position hardware restart — same entity ID, same category, but a
//      mid-game exitType="01" entity-end followed by a second section 7 scorecard.
//      The hardware reset the player's ammo/lives counters; continuing to treat
//      them as a single period produces incorrect shots and nuke-hit stats. A
//      synthetic entity is created for the second period so the simulator
//      initialises it from scratch.
//
// The entities and sm5Stats arrays are mutated in place to use the internal IDs.
// sm5Stats entries are matched to generations by order of appearance.
// Same-position duplicates without a mid-game exitType=01 (hardware glitches like
// double-printed scorecards) are left unchanged for mergeDuplicateSm5Stats.
function buildEntityRouting(
  entities: import("./types.js").ParsedEntity[],
  sm5Stats: import("./types.js").ParsedSm5Stats[],
  entityEnds: import("./types.js").ParsedEntityEnd[],
): import("./types.js").ParsedTdf["entityRouting"] {
  // Group player entities by external ID (preserve insertion order = time order)
  const groups = new Map<string, import("./types.js").ParsedEntity[]>();
  for (const entity of entities) {
    if (entity.type !== "player" || entity.category === 0) continue;
    const arr = groups.get(entity.originalId) ?? [];
    arr.push(entity);
    groups.set(entity.originalId, arr);
  }

  // Group entity-ends by external ID (order = document order)
  const endsByEntity = new Map<string, import("./types.js").ParsedEntityEnd[]>();
  for (const end of entityEnds) {
    const arr = endsByEntity.get(end.id) ?? [];
    arr.push(end);
    endsByEntity.set(end.id, arr);
  }

  // Count sm5Stats entries per external ID
  const statCountById = new Map<string, number>();
  for (const stat of sm5Stats) {
    statCountById.set(stat.id, (statCountById.get(stat.id) ?? 0) + 1);
  }

  const routing: import("./types.js").ParsedTdf["entityRouting"] = [];

  // --- Case 1: multiple section 3 registrations (position change or restart) ---
  for (const [externalId, group] of groups) {
    if (group.length <= 1) continue;

    // A player re-registering on a different team is a hardware error we cannot
    // model — reject the whole game rather than producing garbage stats.
    const teams = new Set(group.map((e) => e.team));
    if (teams.size > 1) {
      throw new RejectionError("Rejected - player logged in on multiple teams");
    }

    const categories = group.map((e) => e.category);
    const allSamePosition = categories.every((c) => c === categories[0]);
    if (allSamePosition) {
      // Same position — could be a hardware glitch (double-print) or a mid-game
      // restart. Prefer an explicit mid-game exitType=01 entity-end, but also
      // treat multiple entity-ends (one per registration period, both exitType=02)
      // as evidence of a genuine restart: a single entity can only have one end.
      const ends = endsByEntity.get(externalId) ?? [];
      const hasRestart =
        ends.some((e) => e.exitType === "01" || e.exitType === "17") || ends.length >= group.length;
      if (!hasRestart) {
        // Hardware double-print glitch, not a real restart. mergeDuplicateSm5Stats
        // folds the extra section 7 scorecard's counters together, but the extra
        // section 3 registration(s) are still separate ParsedEntity objects. Left
        // in place, every downstream consumer that builds a player/scorecard list
        // from `entities` (ingester.ts, reingester.ts) would emit one row per
        // registration instead of one per participant, silently double-counting
        // every stat for this player. Drop all but the last (most authoritative,
        // matching mergeDuplicateSm5Stats' "last entry wins" residuals) registration.
        for (let i = 0; i < group.length - 1; i++) {
          const idx = entities.indexOf(group[i]!);
          if (idx !== -1) entities.splice(idx, 1);
        }
        continue;
      }
    }

    const generations: { internalId: string; startTime: number }[] = [];
    for (let i = 0; i < group.length; i++) {
      const internalId = i === 0 ? externalId : `${externalId}_gen${i}`;
      group[i]!.id = internalId;
      generations.push({ internalId, startTime: group[i]!.time });
    }
    routing.push({ externalId, generations });
    renameStats(sm5Stats, externalId, generations);
  }

  // --- Case 2: same-position hardware restart (one section 3 but multiple section 7) ---
  // Detected by: single section 3 registration + mid-game exitType=01 entity-end
  // + more than one section 7 scorecard for this entity.
  for (const [externalId, group] of groups) {
    if (group.length !== 1) continue; // handled above or truly single
    if ((statCountById.get(externalId) ?? 0) <= 1) continue; // only one scorecard, nothing to split
    const ends = endsByEntity.get(externalId) ?? [];
    const restartEnd = ends.find((e) => e.exitType === "01" || e.exitType === "17");
    if (!restartEnd) continue; // no mid-game exit, treat as normal hardware glitch

    const original = group[0]!;
    const gen1Id = `${externalId}_gen1`;

    // Synthesise a second-period entity from the original (same position/team).
    // Start time is the restart entity-end time so all events after that point
    // route to the fresh state.
    const syntheticEntity: import("./types.js").ParsedEntity = {
      ...original,
      id: gen1Id,
      originalId: original.originalId,
      time: restartEnd.time,
    };
    entities.push(syntheticEntity);

    const generations = [
      { internalId: externalId, startTime: original.time },
      { internalId: gen1Id, startTime: restartEnd.time },
    ];
    routing.push({ externalId, generations });
    renameStats(sm5Stats, externalId, generations);
  }

  return routing;
}

function renameStats(
  sm5Stats: import("./types.js").ParsedSm5Stats[],
  externalId: string,
  generations: { internalId: string; startTime: number }[],
): void {
  let genIdx = 0;
  for (const stat of sm5Stats) {
    if (stat.id !== externalId) continue;
    if (genIdx > 0 && genIdx < generations.length) {
      stat.id = generations[genIdx]!.internalId;
    }
    genIdx++;
  }
}

// ---------------------------------------------------------------------------
// Decoders
// ---------------------------------------------------------------------------

function decodeUtf16Le(buffer: Buffer): string {
  // Skip BOM if present (0xFF 0xFE for UTF-16 LE)
  let start = 0;
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    start = 2;
  }
  const decoder = new TextDecoder("utf-16le");
  return decoder.decode(buffer.subarray(start));
}

// ---------------------------------------------------------------------------
// Line parsers
// ---------------------------------------------------------------------------

function parseLine0(fields: string[]): ParsedTdf["meta"] {
  // fields: [0, file-version, program-version, centre]
  const [, fileVersionStr, , centre] = fields;
  if (!fileVersionStr || !centre) throw new ParseError("Malformed line type 0");

  const [countryStr, siteStr] = centre.split("-");
  const countryCode = parseInt(countryStr ?? "0", 10);
  const siteCode = parseInt(siteStr ?? "0", 10);

  return {
    fileVersion: parseFloat(fileVersionStr),
    centre,
    countryCode,
    siteCode,
    startTime: "", // filled in by parseLine1
    duration: 900000, // default, overwritten by line 1
    penalty: 0, // default, overwritten by line 1
    penaltyDeclared: false, // true once line 1 supplies the column (2.003+)
    missionType: 0,
    missionDesc: "",
    hasResourceLog: false, // set after all lines are read
    hasStepLog: false,
  };
}

function parseLine1(fields: string[], columns: string[], meta: ParsedTdf["meta"]): void {
  // Minimal schema (2.000): [1, type, desc, start]
  // columns will be populated from the schema comment line
  const getValue = makeColReader(fields, columns);

  meta.missionType = parseInt(fields[1] ?? "0", 10);
  meta.missionDesc = fields[2] ?? "";
  meta.startTime = fields[3] ?? "";

  const durationStr = getValue("duration");
  if (durationStr !== null) {
    meta.duration = parseInt(durationStr, 10);
  }

  const penaltyStr = getValue("penalty");
  if (penaltyStr !== null) {
    meta.penalty = parseInt(penaltyStr, 10);
    meta.penaltyDeclared = true;
  }
}

function parseLine2(fields: string[], columns: string[]): ParsedTeam {
  // [2, index, desc, colour-enum, colour-desc, ?colour-rgb]
  const getValue = makeColReader(fields, columns);

  return {
    index: parseInt(fields[1] ?? "0", 10),
    desc: fields[2] ?? "",
    colourEnum: parseInt(fields[3] ?? "0", 10),
    colourDesc: fields[4] ?? "",
    colourRgb: getValue("colour-rgb"),
  };
}

function parseLine3(fields: string[], columns: string[]): ParsedEntity {
  // [3, time, id, type, desc, team, level, category, ?battlesuit, ?memberId]
  const id = fields[2] ?? "";

  // TDF is tab-delimited with no escaping, so a tab inside the codename (desc)
  // splits it into two fields and shifts every later column by one: team,
  // level, category, battlesuit and memberId would all silently read their
  // neighbour's value. Extra fields beyond the declared schema are the only
  // signal, so reject rather than ingest a misaligned row. Fewer fields is
  // tolerated (trailing optional columns may be omitted).
  const extra = fields.length - 1 - columns.length;
  if (columns.length > 0 && extra > 0) {
    // desc is field 4; if the extras came from it, it spans fields 4..4+extra.
    const suspectDesc = fields.slice(4, 5 + extra).join("\\t");
    throw new RejectionError(
      `Line 3 entity ${id} has ${extra} more field(s) than its schema declares ` +
        `(tab in codename "${suspectDesc}"?)`,
    );
  }

  const getValue = makeColReader(fields, columns);
  return {
    time: parseInt(fields[1] ?? "0", 10),
    id,
    originalId: id,
    type: fields[3] ?? "",
    desc: fields[4] ?? "",
    team: parseInt(fields[5] ?? "0", 10),
    level: parseInt(fields[6] ?? "0", 10),
    category: parseInt(fields[7] ?? "0", 10),
    battlesuit: getValue("battlesuit"),
    memberId: getValue("memberId"),
  };
}

function parseLine4(fields: string[]): ParsedEvent {
  // [4, time, type, ...description tokens]
  const time = parseInt(fields[1] ?? "0", 10);
  const type = fields[2] ?? "";
  const tokens = fields.slice(3);

  // Description tokens: actor, verb(s), [target]
  // For 0100/0101: just a fixed string phrase, no actor/target
  let actor: string | null = null;
  let target: string | null = null;
  let description = tokens.join(" ").trim();

  if (tokens.length >= 3) {
    actor = tokens[0] ?? null;
    target = tokens[tokens.length - 1] ?? null;
    description = tokens.slice(1, -1).join(" ").trim();
  } else if (tokens.length === 2) {
    actor = tokens[0] ?? null;
    description = tokens[1] ?? "";
  } else if (tokens.length === 1) {
    // e.g. "* Mission Start *" is a single token after the type
    description = tokens[0] ?? "";
  }

  // For mission lifecycle events, actor and target are always null
  if (type === "0100" || type === "0101") {
    actor = null;
    target = null;
  }

  return { time, type, actor, target, description };
}

function parseLine5(fields: string[]): ParsedScore {
  return {
    time: parseInt(fields[1] ?? "0", 10),
    entity: fields[2] ?? "",
    old: parseInt(fields[3] ?? "0", 10),
    delta: parseInt(fields[4] ?? "0", 10),
    new: parseInt(fields[5] ?? "0", 10),
  };
}

// Line types 10-13 share the shape `type time entity delta new`.
function parseDeltaLine(fields: string[], columns: string[]): ParsedStep {
  const col = makeColReader(fields, columns);
  return {
    time: parseInt(col("time") ?? fields[1] ?? "0", 10),
    entity: col("entity") ?? fields[2] ?? "",
    delta: parseInt(col("delta") ?? fields[3] ?? "0", 10),
    value: parseInt(col("new") ?? fields[4] ?? "0", 10),
  };
}

function parseLine6(fields: string[]): ParsedEntityEnd {
  return {
    time: parseInt(fields[1] ?? "0", 10),
    id: fields[2] ?? "",
    exitType: fields[3] ?? "02",
    score: parseInt(fields[4] ?? "0", 10),
  };
}

function parseLine7(fields: string[]): ParsedSm5Stats {
  const n = (idx: number) => parseInt(fields[idx] ?? "0", 10);
  return {
    id: fields[1] ?? "",
    shotsHit: n(2),
    shotsFired: n(3),
    timesZapped: n(4),
    timesMissiled: n(5),
    missileHits: n(6),
    nukesDetonated: n(7),
    nukesActivated: n(8),
    nukeCancels: n(9),
    medicHits: n(10),
    ownMedicHits: n(11),
    medicNukes: n(12),
    scoutRapid: n(13),
    lifeBoost: n(14),
    ammoBoost: n(15),
    livesLeft: n(16),
    shotsLeft: n(17),
    penalties: n(18),
    shot3Hit: n(19),
    ownNukeCancels: n(20),
    shotOpponent: n(21),
    shotTeam: n(22),
    missiledOpponent: n(23),
    missiledTeam: n(24),
  };
}

function parseLine9(fields: string[]): ParsedPlayerState {
  return {
    time: parseInt(fields[1] ?? "0", 10),
    entity: fields[2] ?? "",
    state: parseInt(fields[3] ?? "0", 10),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeColReader(fields: string[], columns: string[]): (colName: string) => string | null {
  // fields[0] is the line type, fields[1..] are the values
  // columns[0] is the first column name (after line type)
  return (colName: string) => {
    const idx = columns.indexOf(colName);
    if (idx === -1) return null;
    const value = fields[idx + 1]; // +1 because fields[0] is line type
    return value !== undefined && value !== "" ? value : null;
  };
}
