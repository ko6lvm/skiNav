"""Graph invariant checks and Bear Valley smoke-route validation."""

from __future__ import annotations

import heapq
import math
from collections import defaultdict, deque
from typing import Any

from .graph import DIFFICULTY_RANK


def _build_adj(edges: list[dict[str, Any]], allow_village_side: bool = False) -> dict[str, list[dict[str, Any]]]:
    adj: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in edges:
        if not allow_village_side and e.get("isVillageSide"):
            continue
        adj[e["from"]].append(e)
    return adj


def _build_rev_adj(edges: list[dict[str, Any]], allow_village_side: bool = False) -> dict[str, list[str]]:
    rev: dict[str, list[str]] = defaultdict(list)
    for e in edges:
        if not allow_village_side and e.get("isVillageSide"):
            continue
        rev[e["to"]].append(e["from"])
    return rev


def _bfs(start: str, adj: dict[str, list[Any]], is_edge_list: bool = False) -> set[str]:
    seen = {start}
    q: deque[str] = deque([start])
    while q:
        u = q.popleft()
        for item in adj.get(u, []):
            v = item["to"] if is_edge_list else item
            if v not in seen:
                seen.add(v)
                q.append(v)
    return seen


def shortest_path(
    edges: list[dict[str, Any]],
    start: str,
    goal: str,
    max_diff: str = "double_black",
    allow_village_side: bool = False,
) -> list[dict[str, Any]] | None:
    max_rank = DIFFICULTY_RANK[max_diff]
    adj: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in edges:
        if not allow_village_side and e.get("isVillageSide"):
            continue
        if e["kind"] in ("trail", "bowl_connector", "connector") and e.get("difficulty"):
            d = e.get("difficulty", "blue")
            if DIFFICULTY_RANK.get(d, 2) > max_rank:
                continue
        adj[e["from"]].append(e)

    pq: list[tuple[float, str]] = [(0.0, start)]
    dist: dict[str, float] = {start: 0.0}
    prev: dict[str, tuple[str, dict[str, Any]]] = {}

    while pq:
        cost, u = heapq.heappop(pq)
        if u == goal:
            path: list[dict[str, Any]] = []
            cur = u
            while cur != start:
                p, e = prev[cur]
                path.append(e)
                cur = p
            path.reverse()
            return path
        if cost > dist.get(u, float("inf")):
            continue
        for e in adj.get(u, []):
            if e["kind"] == "lift":
                w = float(e.get("durationSec", e["lengthM"] / 2.2))
            elif e["kind"] == "walk":
                w = e["lengthM"] / 1.2
            else:
                w = e["lengthM"] / 8.0
            nc = cost + max(0.5, w)
            v = e["to"]
            if nc < dist.get(v, float("inf")):
                dist[v] = nc
                prev[v] = (u, e)
                heapq.heappush(pq, (nc, v))
    return None


def validate_pack(manifest: dict[str, Any], graph: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []

    nodes = {n["id"]: n for n in graph["nodes"]}
    edges = graph["edges"]
    lifts = {l["id"]: l for l in graph["lifts"]}
    trails = graph["trails"]
    lodge_id = manifest["primaryLodgePoiId"]

    # 1. Finite coordinates and elevations
    for n in graph["nodes"]:
        if not (math.isfinite(n["lat"]) and math.isfinite(n["lon"]) and math.isfinite(n["eleM"])):
            errors.append(f"Non-finite node {n['id']}: {n}")

    # 2. Lift sanity
    if len(lifts) != 9:
        errors.append(f"Expected 9 active lifts, got {len(lifts)}")
    for l in graph["lifts"]:
        if l["osmWayId"] == 258027230:
            errors.append("Abandoned OSM Cub lift (way 258027230) must be excluded!")
        if l["verticalM"] < 0:
            errors.append(f"Lift {l['name']} goes downhill: verticalM={l['verticalM']}")

    # 3. Directed reachability from & back to Day Lodge (main mountain, Village Side excluded!)
    adj_main = _build_adj(edges, allow_village_side=False)
    rev_main = _build_rev_adj(edges, allow_village_side=False)
    from_lodge = _bfs(lodge_id, adj_main, is_edge_list=True)
    to_lodge = _bfs(lodge_id, rev_main, is_edge_list=False)

    for l in graph["lifts"]:
        if l["baseNodeId"] not in from_lodge:
            errors.append(f"Lift {l['name']} base NOT reachable from Day Lodge")
        if l["topNodeId"] not in to_lodge:
            errors.append(f"Lift {l['name']} top CANNOT return to Day Lodge")

    dead_ends: list[str] = []
    unreachable: list[str] = []
    for t in trails:
        if t["isVillageSide"]:
            continue
        if t["topNodeId"] not in from_lodge:
            unreachable.append(t["name"])
        if t["bottomNodeId"] not in to_lodge:
            dead_ends.append(t["name"])

    if unreachable:
        warnings.append(f"Unreachable non-Village-Side trail tops ({len(unreachable)}): {unreachable}")
    if dead_ends:
        warnings.append(f"Dead-end non-Village-Side trail bottoms ({len(dead_ends)}): {dead_ends}")

    # 4. Bear Valley smoke routes
    smoke: dict[str, Any] = {}
    if "grizzly" in lifts:
        p = shortest_path(edges, lifts["grizzly"]["baseNodeId"], lodge_id, allow_village_side=False)
        if not p:
            errors.append("Smoke route FAILED: Grizzly Base -> Day Lodge")
        else:
            smoke["grizzly_to_lodge"] = [e["name"] for e in p]
            if any(e.get("isVillageSide") for e in p):
                errors.append("Smoke route leaked Village Side edge with allow_village_side=False")
    if "polar-express" in lifts:
        p1 = shortest_path(edges, lifts["polar-express"]["baseNodeId"], lodge_id, allow_village_side=False)
        if not p1:
            errors.append("Smoke route FAILED: Polar Express Base -> Day Lodge")
        else:
            smoke["polar_to_lodge"] = [e["name"] for e in p1]
        p2 = shortest_path(edges, lodge_id, lifts["polar-express"]["baseNodeId"], max_diff="blue", allow_village_side=False)
        smoke["lodge_to_polar_blue"] = [e["name"] for e in p2] if p2 else None

    return {
        "errors": errors,
        "warnings": warnings,
        "unreachable": unreachable,
        "deadEnds": dead_ends,
        "smokeRoutes": smoke,
    }
