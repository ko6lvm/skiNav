import { normalizeIcecoastMountain } from "./normalize.js";
import { RESORTS } from "./resorts.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
};

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function getCache(deps) {
  if (deps?.cache) return deps.cache;
  if (typeof caches !== "undefined" && caches?.default) return caches.default;
  return null;
}

export async function handleRequest(request, env = {}, ctx = null, deps = {}) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (url.pathname === "/health") {
    return jsonResponse({ ok: true, resorts: Object.keys(RESORTS) }, 200, {
      "Cache-Control": "no-store",
    });
  }

  const match = /^\/v1\/status\/([a-z0-9-]+)\/?$/.exec(url.pathname);
  if (!match) {
    return jsonResponse({ error: "Not found" }, 404);
  }

  const resortId = match[1];
  const resort = RESORTS[resortId];
  if (!resort) {
    return jsonResponse({ error: `Unknown resort: ${resortId}` }, 404);
  }

  const ttlSec = Math.max(60, Number.parseInt(env.CACHE_TTL_SECONDS || "900", 10) || 900);
  const swrSec = Math.max(ttlSec, Number.parseInt(env.STALE_WHILE_REVALIDATE_SECONDS || "1800", 10) || 1800);
  const cache = getCache(deps);
  const cacheKey = new Request(`https://skinav-cache.local/v1/status/${resortId}`);

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      headers.set("X-SkiNav-Cache", "HIT");
      return new Response(cached.body, { status: cached.status, headers });
    }
  }

  const apiKey = env.ICECOAST_API_KEY;
  if (!apiKey) {
    return jsonResponse(
      { error: "ICECOAST_API_KEY is not configured on this worker" },
      503,
      { "Cache-Control": "no-store" },
    );
  }

  const baseUrl = (env.ICECOAST_BASE_URL || "https://api.icecoast.us/api/v1").replace(/\/+$/, "");
  const upstreamUrl = `${baseUrl}/mountains/${encodeURIComponent(resort.icecoastSlug)}?include=trails,lifts`;
  const fetchImpl = deps.fetch || fetch;
  const nowIso = (deps.now ? deps.now() : new Date()).toISOString();

  let upstreamResp;
  try {
    upstreamResp = await fetchImpl(upstreamUrl, {
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
        "User-Agent": "skiNav-status-worker/0.1",
      },
    });
  } catch (err) {
    return jsonResponse(
      { error: "Upstream fetch failed", detail: String(err?.message ?? err) },
      502,
      { "Cache-Control": "no-store" },
    );
  }

  if (!upstreamResp.ok) {
    return jsonResponse(
      { error: `Icecoast upstream returned HTTP ${upstreamResp.status}` },
      502,
      { "Cache-Control": "no-store" },
    );
  }

  let snapshot;
  try {
    const raw = await upstreamResp.json();
    snapshot = normalizeIcecoastMountain(resortId, raw, nowIso);
  } catch (err) {
    return jsonResponse(
      { error: "Failed to normalize upstream payload", detail: String(err?.message ?? err) },
      502,
      { "Cache-Control": "no-store" },
    );
  }

  const response = jsonResponse(snapshot, 200, {
    "Cache-Control": `public, max-age=${ttlSec}, stale-while-revalidate=${swrSec}`,
    "X-SkiNav-Cache": "MISS",
  });

  if (cache) {
    const storePromise = cache.put(cacheKey, response.clone());
    if (ctx?.waitUntil) ctx.waitUntil(storePromise);
    else await storePromise;
  }

  return response;
}

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
};
