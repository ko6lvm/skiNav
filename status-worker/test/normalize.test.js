import test from "node:test";
import assert from "node:assert/strict";
import { normalizeIcecoastMountain } from "../src/normalize.js";
import { handleRequest } from "../src/index.js";

const SAMPLE_ICECOAST_PAYLOAD = {
  success: true,
  data: {
    slug: "bear-valley-mountain-resort",
    timezone: "America/Los_Angeles",
    last_observed_at: "2026-12-25T22:01:32.142Z",
    lifts: [
      { name: "MOKELUMNE EXPRESS", open: true, status_raw: "OPEN", operating_status: "open", last_observed_at: "2026-12-25T22:01:32.142Z" },
      { name: "GRIZZLY", open: false, status_raw: "CLOSED", operating_status: "closed", last_observed_at: "2026-12-25T22:01:32.142Z" },
      { name: "POOH CHAIR", open: false, status_raw: "ON HOLD", operating_status: "on_hold", status_reason: "Wind hold" },
      { name: "LIFT - LITTLE CUB CARPET", open: true, status_raw: "OPEN" },
    ],
    trails: [
      { name: "Bruce's Run", open: true, status_raw: "OPEN", groomed: true, rating: "black", zone: "Village Side" },
      { name: "Maury's Meadow", open: true, status_raw: "OPEN", groomed: false, rating: "blue", zone: "Lower Mountain - Grizzly Bowl" },
      { name: "Red Baron", open: false, status_raw: "CLOSED", groomed: false, rating: "black", zone: "Lower Mountain - Grizzly Bowl" },
      { name: "Blue Jay Way", open: true, status_raw: "OPEN", groomed: true, rating: "blue", zone: "Backside" },
    ],
  },
};

function makeMemoryCache() {
  const store = new Map();
  return {
    async match(req) {
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      store.set(req.url, res.clone());
    },
  };
}

test("normalizeIcecoastMountain maps aliases and all lift statuses", () => {
  const out = normalizeIcecoastMountain("bear-valley", SAMPLE_ICECOAST_PAYLOAD, "2026-12-25T22:15:00Z");
  assert.equal(out.schemaVersion, 1);
  assert.equal(out.resortId, "bear-valley");
  assert.equal(out.source, "icecoast");
  assert.equal(out.counts.liftsTotal, 4);
  assert.equal(out.counts.liftsOpen, 2);
  assert.equal(out.counts.liftsClosed, 1);
  assert.equal(out.lifts["mokelumne-express"].status, "open");
  assert.equal(out.lifts["grizzly"].status, "closed");
  assert.equal(out.lifts["pooh-bear"].status, "on_hold");
  assert.equal(out.lifts["pooh-bear"].reason, "Wind hold");
  assert.equal(out.lifts["lil-cub"].open, true);

  assert.equal(out.counts.trailsTotal, 4);
  assert.equal(out.counts.trailsOpen, 3);
  assert.equal(out.counts.trailsClosed, 1);
  assert.equal(out.trails["bruces-run"].groomed, true);
  assert.equal(out.trails["maurys-meadow"].open, true);
  assert.equal(out.trails["red-baron"].open, false);
  assert.equal(out.trails["blue-jay-way"].zone, "Backside");
});

test("handleRequest serves /health, 404 for unknown resort, and 503 when key missing", async () => {
  const h = await handleRequest(new Request("https://worker.test/health"), {}, null, { cache: makeMemoryCache() });
  assert.equal(h.status, 200);
  const hBody = await h.json();
  assert.equal(hBody.ok, true);
  assert.ok(hBody.resorts.includes("bear-valley"));

  const nf = await handleRequest(new Request("https://worker.test/v1/status/nope"), {}, null, { cache: makeMemoryCache() });
  assert.equal(nf.status, 404);

  const nokey = await handleRequest(new Request("https://worker.test/v1/status/bear-valley"), {}, null, { cache: makeMemoryCache() });
  assert.equal(nokey.status, 503);
});

test("handleRequest caches upstream response and avoids redundant API calls", async () => {
  const cache = makeMemoryCache();
  let calls = 0;
  const mockFetch = async (url, init) => {
    calls += 1;
    assert.match(url, /\/mountains\/bear-valley-mountain-resort\?include=trails,lifts$/);
    assert.equal(init.headers["X-API-Key"], "icecoast_sk_test");
    return new Response(JSON.stringify(SAMPLE_ICECOAST_PAYLOAD), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const env = { ICECOAST_API_KEY: "icecoast_sk_test", CACHE_TTL_SECONDS: "900" };
  const deps = { cache, fetch: mockFetch, now: () => new Date("2026-12-25T22:15:00Z") };

  const r1 = await handleRequest(new Request("https://worker.test/v1/status/bear-valley"), env, null, deps);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get("X-SkiNav-Cache"), "MISS");
  assert.equal(calls, 1);
  const b1 = await r1.json();
  assert.equal(b1.lifts["grizzly"].status, "closed");

  const r2 = await handleRequest(new Request("https://worker.test/v1/status/bear-valley"), env, null, deps);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get("X-SkiNav-Cache"), "HIT");
  assert.equal(calls, 1);
});

test("handleRequest returns 502 on upstream failure without poisoning cache", async () => {
  const cache = makeMemoryCache();
  const env = { ICECOAST_API_KEY: "icecoast_sk_test" };
  const r = await handleRequest(
    new Request("https://worker.test/v1/status/bear-valley"),
    env,
    null,
    { cache, fetch: async () => new Response("boom", { status: 500 }) },
  );
  assert.equal(r.status, 502);
  assert.equal(await cache.match(new Request("https://skinav-cache.local/v1/status/bear-valley")), undefined);
});
