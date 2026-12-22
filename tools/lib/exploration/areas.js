'use strict';
// Discoverable map areas per zone, from the Forever client's map tables
// (wago.tools CSV, cached under <sources>/wago/<build>/ like every other
// client table this repo reads; build BUILD, the Forever client 1.60.1).
//
// Columns used (inspected on wow_classic_beta 1.60.1.70338, 2026-10; the
// same as Classic Era 1.15.9's):
//   WorldMapOverlay  ID, UiMapArtID, TextureWidth, TextureHeight, OffsetX, OffsetY,
//                    HitRectTop, HitRectBottom, HitRectLeft, HitRectRight,
//                    AreaID_0..3 (the AreaTable areas this map piece stands for)
//   UiMapXMapArt     UiMapArtID -> UiMapID (PhaseID 0)
//   UiMap            ID, Name_lang, Type (1 world, 2 continent, 3 zone), ParentUiMapID
//   AreaTable        ID, AreaName_lang, ExplorationLevel
//
// One overlay is one piece of the zone map that discovery reveals. Offsets and
// hit rects are pixels on the 1002x668 zone map canvas, the client's own
// (live) map frame, so the hit rect's centre in percent is a live-frame map
// coordinate: the spot the client tests for "explored here" and where the
// area's name sits. Forever moved some maps (Mulgore, Eastern Plaguelands,
// Redridge Mountains: their live frame is no longer the Era one) and added
// zones (Mount Hyjal, Riverglades, Shen'dralas, Zephras Isle); Forever's
// tables are the truth in game. Some Forever overlays are hit rects with no
// texture (0 x 0): still discoverable areas. Validated against known places
// (tests/exploration.test.js): Goldshire 41.2,64.7 in Elwynn, Razor Hill
// 54.6,42.7 in Durotar, and every area named like a flight master's town lies
// within a few hundred yards of it.
//
// An overlay with several AreaIDs (Kharanos / Steelgrill's Depot) is revealed
// by discovering any one of them, so it is one goal.
//
// Forever's Legacy Explorer challenge is achievements under the hood:
// Explorer (62382) -> Explore Azeroth (62053) -> Explore Kalimdor (62355) /
// Explore Eastern Kingdoms (62353) -> one "Explore <zone>" achievement per
// zone map (Explore Silithus 856, ...). Each is a CriteriaTree of type-43
// criteria ("explore this map overlay"), whose Asset is a WorldMapOverlay ID
// of the zone's old map art (Silithus 1021-1027); an overlay's several AreaIDs
// are alternatives. Forever redrew some maps, so the new art's overlays are
// not the counted ones: each new overlay takes the criterion sharing one of
// its areas, else the one whose old overlay sits on the same spot (texture
// offset within TEXTURE_MATCH px; Ruins of Lordaeron is criterion
// "Undercity", Timbermaw Hold criterion "Blackmaw Hold"). A new overlay no
// criterion counts drops out (Hive'Ashi, Skywatcher Plateau, New Avalon, ...),
// and a criterion's other areas join its overlay as alternatives
// (Twilight Base Camp / Cenarion Hold / The Swarming Pillar). A zone with no
// such achievement (Zephras Isle) keeps all its overlays. Columns:
//   Achievement   ID, Title_lang, Criteria_tree
//   CriteriaTree  ID, Parent, CriteriaID, OrderIndex
//   Criteria      ID, Type, Asset
//
// Zones on no continent are left out (battlegrounds, instances), except the
// `islands` named by the caller: zone maps that are a world of their own
// (Zephras Isle, parented to Azeroth); each is its own "continent".

const { loadTables } = require('../professions/tables');
const { BUILD } = require('../maps/overlays');
const DISCOVERY_POINTS = require('../../../data/exploration-points.json');

const TABLES = ['WorldMapOverlay', 'UiMapXMapArt', 'UiMap', 'AreaTable', 'Achievement', 'CriteriaTree', 'Criteria'];
const CANVAS_W = 1002;
const CANVAS_H = 668;
const UIMAP_CONTINENT = 2;
const UIMAP_ZONE = 3;
const CRITERIA_EXPLORE_OVERLAY = 43;
const TEXTURE_MATCH = 3;

function num(v) {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
}

function round1(v) {
	return Math.round(v * 10) / 10;
}

const HIT_SLACK = 4; // pixels a hit rect may stick out of its texture
function hitRect(o) {
	const x0 = num(o.HitRectLeft);
	const x1 = num(o.HitRectRight);
	const y0 = num(o.HitRectTop);
	const y1 = num(o.HitRectBottom);
	const tx0 = num(o.OffsetX);
	const tx1 = tx0 + num(o.TextureWidth);
	const ty0 = num(o.OffsetY);
	const ty1 = ty0 + num(o.TextureHeight);
	const textured = tx1 > tx0 && ty1 > ty0;
	const inside = !textured || (x0 >= tx0 - HIT_SLACK && x1 <= tx1 + HIT_SLACK && y0 >= ty0 - HIT_SLACK && y1 <= ty1 + HIT_SLACK);
	return x1 > x0 && y1 > y0 && inside ? { x0, x1, y0, y1 } : null;
}

// Centre of the hit rect in map percent. When the hit rect is unusable, use
// the texture centre and flag it so plan.js can prefer a known place.
function overlayCentre(o) {
	const rect = hitRect(o);
	if (rect) {
		return { x: round1(((rect.x0 + rect.x1) / 2 / CANVAS_W) * 100), y: round1(((rect.y0 + rect.y1) / 2 / CANVAS_H) * 100) };
	}
	return {
		x: round1(((num(o.OffsetX) + num(o.TextureWidth) / 2) / CANVAS_W) * 100),
		y: round1(((num(o.OffsetY) + num(o.TextureHeight) / 2) / CANVAS_H) * 100),
		fromTexture: true,
	};
}

// Keep the overlay centre for tour ordering, and use the recorded point for
// the player's waypoint. This keeps existing exploration steps in order. An
// override with tourAtPoint orders the tour by its recorded point too, for a
// spot far from the area's map art (The Uplands is discovered well west of it).
function recordedPoint(o, map, override) {
	const { x, y } = override;
	const rect = hitRect(o);
	const px = (x / 100) * CANVAS_W;
	const py = (y / 100) * CANVAS_H;
	const insideHitRect = rect && px > rect.x0 && px < rect.x1 && py > rect.y0 && py < rect.y1;
	// The hit rect belongs to the map art. A reported discovery can be just beyond it.
	const tx = num(o.OffsetX), ty = num(o.OffsetY);
	const insideTexture = px >= tx && px <= tx + num(o.TextureWidth) && py >= ty && py <= ty + num(o.TextureHeight);
	// The area itself can reach past its map art too (Forever's Land's End Beach runs up
	// Tanaris's east coast, its art only covers the south tip): an observation there says
	// so with outsideTexture as well.
	const observedOutside = override.outsideHitRect === true && override.source && (insideTexture || override.outsideTexture === true);
	if (!(x > 0 && x < 100 && y > 0 && y < 100) || !(insideHitRect || observedOutside)) {
		throw new Error(`exploration point for map ${map}, overlay ${o.ID}: ${x},${y} is outside the usable hit rect`);
	}
	return { x, y };
}

function overlayAreas(o, areas) {
	return [0, 1, 2, 3]
		.map((i) => num(o[`AreaID_${i}`]))
		.filter((id) => id && areas.has(id))
		.map((id) => {
			const a = areas.get(id);
			return { id, name: String(a.AreaName_lang).trim(), level: num(a.ExplorationLevel) };
		});
}

// The "Explore <zone>" achievement of each zone name -> { id, title,
// criteria: [{ index, id, overlay, areas }] } in CriteriaTree order (OrderIndex,
// then ID, depth first). id is the Criteria ID, the criteriaID that
// GetAchievementCriteriaInfo returns: the guides name a criterion by it. The
// client lists the criteria in an order of its own (Explore Swamp of Sorrows'
// 10th is Misty Valley there, Sorrowmurk here), so index only keys this file.
function exploreAchievements({ Achievement, CriteriaTree, Criteria, WorldMapOverlay }, areas) {
	const kids = new Map();
	for (const t of CriteriaTree) {
		const p = num(t.Parent);
		if (!kids.has(p)) kids.set(p, []);
		kids.get(p).push(t);
	}
	for (const list of kids.values()) list.sort((a, b) => num(a.OrderIndex) - num(b.OrderIndex) || num(a.ID) - num(b.ID));
	const leaves = (id) => (kids.get(id) || []).flatMap((t) => [...(num(t.CriteriaID) ? [num(t.CriteriaID)] : []), ...leaves(num(t.ID))]);
	const criteria = new Map(Criteria.map((c) => [num(c.ID), c]));
	const overlays = new Map(WorldMapOverlay.map((o) => [num(o.ID), o]));
	const out = new Map();
	for (const a of Achievement) {
		const m = /^Explore (.+)$/.exec(String(a.Title_lang).trim());
		if (!m) continue;
		const list = leaves(num(a.Criteria_tree)).map((id) => criteria.get(id));
		if (!list.length || !list.every((c) => c && num(c.Type) === CRITERIA_EXPLORE_OVERLAY)) continue;
		if (out.has(m[1])) throw new Error(`exploration: two "Explore ${m[1]}" achievements (${out.get(m[1]).id}, ${a.ID})`);
		out.set(m[1], {
			id: num(a.ID),
			title: String(a.Title_lang).trim(),
			criteria: list.map((c, i) => {
				const o = overlays.get(num(c.Asset));
				if (!o) throw new Error(`exploration: achievement ${a.ID} criterion ${c.ID}: no WorldMapOverlay ${c.Asset}`);
				return { index: i + 1, id: num(c.ID), overlay: o, areas: overlayAreas(o, areas) };
			}),
		});
	}
	return out;
}

// Keep the zone's overlays its Explore achievement counts, each with its
// criterion and the criterion's other areas (see the top of this file).
function countedOverlays(list, ach, overlays, zone) {
	const near = (a, b) => Math.abs(num(a.OffsetX) - num(b.OffsetX)) <= TEXTURE_MATCH && Math.abs(num(a.OffsetY) - num(b.OffsetY)) <= TEXTURE_MATCH;
	const taken = new Map();
	const out = [];
	for (const e of list) {
		const ids = new Set(e.areas.map((a) => a.id));
		let hits = ach.criteria.filter((c) => c.areas.some((a) => ids.has(a.id)));
		if (!hits.length) hits = ach.criteria.filter((c) => near(c.overlay, overlays.get(e.overlay)));
		if (hits.length > 1) throw new Error(`exploration: ${zone} overlay ${e.overlay} matches ${hits.length} criteria of achievement ${ach.id}`);
		if (!hits.length) continue;
		const c = hits[0];
		if (taken.has(c.index)) throw new Error(`exploration: ${zone} overlays ${taken.get(c.index)} and ${e.overlay} match the same criterion of achievement ${ach.id}`);
		taken.set(c.index, e.overlay);
		const extra = c.areas.filter((a) => !ids.has(a.id));
		out.push({ ...e, areas: [...e.areas, ...extra], criterion: { achievement: ach.id, id: c.id } });
	}
	const missed = ach.criteria.filter((c) => !taken.has(c.index));
	if (missed.length) {
		const names = missed.map((c) => c.areas.map((a) => a.name).join(' / ') || `overlay ${c.overlay.ID}`);
		throw new Error(`exploration: ${zone}: no map overlay for criteria ${names.join(', ')} of achievement ${ach.id}`);
	}
	return out;
}

// -> { [uiMapID]: [{ overlay, x, y, areas: [{ id, name, level }], criterion? }] }
// for the zone maps of the continents and the islands (uiMapIDs;
// battlegrounds and cities without overlays drop out), each list in overlay
// ID order. criterion = { achievement, id } when the zone has an Explore
// achievement; then only its counted overlays are listed. The achievement
// tables are optional (the test fixtures leave them out).
function extractAreas(tables, { islands = [], discoveryPoints = DISCOVERY_POINTS } = {}) {
	const { WorldMapOverlay, UiMapXMapArt, UiMap, AreaTable } = tables;
	const maps = new Map(UiMap.map((m) => [num(m.ID), m]));
	const island = new Set(islands.map(num));
	const continentZone = (id) => {
		const m = maps.get(id);
		if (!m || num(m.Type) !== UIMAP_ZONE) return false;
		if (island.has(id)) return true;
		const p = maps.get(num(m.ParentUiMapID));
		return !!p && num(p.Type) === UIMAP_CONTINENT;
	};
	const mapsOfArt = new Map();
	for (const r of UiMapXMapArt) {
		if (num(r.PhaseID) !== 0) continue;
		const art = num(r.UiMapArtID);
		if (!mapsOfArt.has(art)) mapsOfArt.set(art, []);
		mapsOfArt.get(art).push(num(r.UiMapID));
	}
	const areas = new Map(AreaTable.map((a) => [num(a.ID), a]));
	const out = {};
	for (const o of WorldMapOverlay.slice().sort((a, b) => num(a.ID) - num(b.ID))) {
		const list = overlayAreas(o, areas);
		if (!list.length) continue;
		for (const map of mapsOfArt.get(num(o.UiMapArtID)) || []) {
			if (!continentZone(map)) continue;
			const entry = { overlay: num(o.ID), ...overlayCentre(o), areas: list };
			const override = discoveryPoints[map]?.[o.ID];
			if (override) {
				entry.discoveryPoint = recordedPoint(o, map, override);
				if (override.tourAtPoint === true) entry.tourAtPoint = true;
			}
			(out[map] = out[map] || []).push(entry);
		}
	}
	if (tables.Achievement && tables.CriteriaTree && tables.Criteria) {
		const achs = exploreAchievements(tables, areas);
		const overlays = new Map(WorldMapOverlay.map((o) => [num(o.ID), o]));
		for (const map of Object.keys(out)) {
			const zone = String(maps.get(Number(map)).Name_lang).trim();
			const ach = achs.get(zone);
			if (ach) out[map] = countedOverlays(out[map], ach, overlays, zone);
		}
	}
	return out;
}

// The zone maps' continent (UiMap parent; an island is its own)
// -> { [uiMapID]: continentUiMapID }.
function continentOf({ UiMap }, { islands = [] } = {}) {
	const island = new Set(islands.map(num));
	const out = {};
	for (const m of UiMap) if (num(m.Type) === UIMAP_ZONE) out[num(m.ID)] = island.has(num(m.ID)) ? num(m.ID) : num(m.ParentUiMapID);
	return out;
}

// -> { build, areas, continents, urls, warnings }
async function loadAreas({ sourcesDir, build = BUILD, offline = false, fetchImpl, log, islands = [] } = {}) {
	const res = await loadTables({ sourcesDir, build, offline, fetchImpl, log, tables: TABLES });
	return {
		build: res.build,
		areas: extractAreas(res.tables, { islands }),
		continents: continentOf(res.tables, { islands }),
		urls: res.urls,
		warnings: res.warnings,
	};
}

module.exports = { extractAreas, exploreAchievements, overlayCentre, continentOf, loadAreas, TABLES, CANVAS_W, CANVAS_H };
