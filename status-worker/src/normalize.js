import { RESORTS, canonSlug, normKey } from "./resorts.js";

const KNOWN_STATUSES = new Set([
  "open",
  "closed",
  "delayed",
  "on_hold",
  "scheduled",
  "unknown",
]);

function normalizeStatus(item) {
  const op = String(item?.operating_status ?? "").trim().toLowerCase();
  if (KNOWN_STATUSES.has(op)) return op;

  const raw = String(item?.status_raw ?? "").trim().toLowerCase();
  if (raw === "open") return "open";
  if (raw === "closed") return "closed";
  if (raw.includes("hold")) return "on_hold";
  if (raw.includes("delay")) return "delayed";
  if (raw.includes("sched")) return "scheduled";

  if (typeof item?.open === "boolean") {
    return item.open ? "open" : "closed";
  }
  return "unknown";
}

function resolveKey(name, aliasMap) {
  const nk = normKey(name);
  if (aliasMap && aliasMap[nk]) return aliasMap[nk];
  return canonSlug(name);
}

/**
 * Normalize an Icecoast `/api/v1/mountains/{slug}?include=trails,lifts` response
 * into skiNav's canonical StatusSnapshot schema (schemaVersion: 1).
 */
export function normalizeIcecoastMountain(resortId, payload, nowIso = new Date().toISOString()) {
  const resort = RESORTS[resortId];
  if (!resort) {
    throw new Error(`Unknown resortId: ${resortId}`);
  }

  const mountain = payload?.data && typeof payload.data === "object" ? payload.data : payload;
  if (!mountain || typeof mountain !== "object") {
    throw new Error("Invalid Icecoast payload: missing mountain object");
  }

  const rawLifts = Array.isArray(mountain.lifts) ? mountain.lifts : [];
  const rawTrails = Array.isArray(mountain.trails) ? mountain.trails : [];

  const lifts = {};
  let liftsOpen = 0;
  let liftsClosed = 0;
  let latestObs = mountain.last_observed_at ?? mountain.last_successful_sync_at ?? null;

  for (const l of rawLifts) {
    if (!l || !l.name) continue;
    const key = resolveKey(l.name, resort.liftAliases);
    const status = normalizeStatus(l);
    const isOpen = status === "open";
    if (isOpen) liftsOpen += 1;
    else if (status === "closed") liftsClosed += 1;

    const obs = l.last_observed_at ?? l.updated_at ?? null;
    if (obs && (!latestObs || obs > latestObs)) latestObs = obs;

    lifts[key] = {
      status,
      open: isOpen,
      rawStatus: l.status_raw ?? null,
      reason: l.status_reason ?? null,
      name: String(l.name),
      observedAt: obs,
    };
  }

  const trails = {};
  let trailsOpen = 0;
  let trailsClosed = 0;

  for (const t of rawTrails) {
    if (!t || !t.name) continue;
    const key = resolveKey(t.name, resort.trailAliases);
    const status = normalizeStatus(t);
    const isOpen = status === "open";
    if (isOpen) trailsOpen += 1;
    else if (status === "closed") trailsClosed += 1;

    const obs = t.last_observed_at ?? t.updated_at ?? null;
    if (obs && (!latestObs || obs > latestObs)) latestObs = obs;

    trails[key] = {
      status,
      open: isOpen,
      groomed: Boolean(t.groomed),
      rating: t.rating ?? null,
      zone: t.zone ?? null,
      name: String(t.name),
      reason: t.status_reason ?? null,
      observedAt: obs,
    };
  }

  return {
    schemaVersion: 1,
    resortId: resort.resortId,
    source: "icecoast",
    timezone: mountain.timezone ?? resort.timezone,
    fetchedAt: nowIso,
    observedAt: latestObs ?? nowIso,
    counts: {
      liftsTotal: Object.keys(lifts).length,
      liftsOpen,
      liftsClosed,
      trailsTotal: Object.keys(trails).length,
      trailsOpen,
      trailsClosed,
    },
    lifts,
    trails,
  };
}
