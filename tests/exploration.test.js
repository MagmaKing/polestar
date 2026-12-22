'use strict';
// The generator behind guides/forever/exploration/*.guide
// (tools/lib/exploration): overlay centres from the Era map tables on
// synthetic rows, the per-goal warnings and step chunking, then (with the
// cached client tables and data/forever) that the real centres sit on known
// places, every zone area is routed for both factions, and the generated
// guides match the files on disk and compile cleanly. Playing them is
// tests/guides.test.js's job (POLESTAR_GUIDES=exploration/).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const A = require('../tools/lib/exploration/areas');
const P = require('../tools/lib/exploration/plan');
const { GUIDES } = require('../tools/lib/exploration/spec');
const { makeProjector, dist } = require('../tools/lib/route/geo');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data', 'forever');
const SOURCES = path.join(ROOT, 'data', 'sources');
const WAGO = path.join(SOURCES, 'wago');
const hasTables =
	fs.existsSync(WAGO) && fs.readdirSync(WAGO).some((b) => A.TABLES.every((t) => fs.existsSync(path.join(WAGO, b, `${t}.csv`))));
const hasData = ['zones', 'map-frames', 'travel', 'quests'].every((n) => fs.existsSync(path.join(DATA, `${n}.json`)));
const skipReal = !hasTables ? 'Era map tables not cached (node tools/polestar.js exploration build)' : !hasData ? 'data/forever not built' : false;

// Synthetic client tables: Azeroth > Kalimdor > Durotar, plus a battleground
// parented to Azeroth (no continent) whose overlays must drop out.
const ui = [
	{ ID: '947', Name_lang: 'Azeroth', Type: '1', ParentUiMapID: '0' },
	{ ID: '1414', Name_lang: 'Kalimdor', Type: '2', ParentUiMapID: '947' },
	{ ID: '1411', Name_lang: 'Durotar', Type: '3', ParentUiMapID: '1414' },
	{ ID: '1459', Name_lang: 'Alterac Valley', Type: '3', ParentUiMapID: '947' },
];
const xart = [
	{ ID: '1', PhaseID: '0', UiMapArtID: '1194', UiMapID: '1411' },
	{ ID: '2', PhaseID: '0', UiMapArtID: '1274', UiMapID: '1459' },
	{ ID: '3', PhaseID: '7', UiMapArtID: '9999', UiMapID: '1411' },
];
const area = [
	{ ID: '362', AreaName_lang: 'Razor Hill', ExplorationLevel: '5' },
	{ ID: '816', AreaName_lang: 'Razorwind Canyon', ExplorationLevel: '8' },
	{ ID: '817', AreaName_lang: 'Drygulch Ravine ', ExplorationLevel: '8' },
	{ ID: '2597', AreaName_lang: 'Alterac Valley', ExplorationLevel: '0' },
];
const overlay = (id, art, hit, tex, areas) => ({
	ID: String(id),
	UiMapArtID: String(art),
	HitRectLeft: String(hit[0]),
	HitRectRight: String(hit[1]),
	HitRectTop: String(hit[2]),
	HitRectBottom: String(hit[3]),
	OffsetX: String(tex[0]),
	OffsetY: String(tex[1]),
	TextureWidth: String(tex[2]),
	TextureHeight: String(tex[3]),
	AreaID_0: String(areas[0] || 0),
	AreaID_1: String(areas[1] || 0),
	AreaID_2: '0',
	AreaID_3: '0',
});

test('overlay centre: the hit rect centre on the 1002x668 canvas, else the texture centre (flagged)', () => {
	// Razor Hill's real row: hit rect x 500-595, y 245-325.
	assert.deepEqual(A.overlayCentre(overlay(252, 1194, [500, 595, 245, 325], [432, 170, 220, 230], [362])), { x: 54.6, y: 42.7 });
	assert.deepEqual(A.overlayCentre(overlay(1, 1194, [0, 0, 0, 0], [401, 234, 200, 200], [362])), { x: 50, y: 50, fromTexture: true });
	// Kharanos's real row has its hit rect upside down (top 515, bottom 390).
	assert.deepEqual(A.overlayCentre(overlay(113, 1216, [445, 555, 515, 390], [401, 234, 200, 200], [131])), { x: 50, y: 50, fromTexture: true });
});

test('areas per zone map: continent zones only, phase 0, every AreaID of an overlay, names trimmed', () => {
	const out = A.extractAreas({
		WorldMapOverlay: [
			overlay(260, 1194, [480, 570, 120, 210], [0, 0, 10, 10], [817, 816]),
			overlay(252, 1194, [500, 595, 245, 325], [0, 0, 10, 10], [362]),
			overlay(300, 1274, [100, 200, 100, 200], [0, 0, 10, 10], [2597]),
			overlay(301, 9999, [100, 200, 100, 200], [0, 0, 10, 10], [362]),
			overlay(302, 1194, [100, 200, 100, 200], [0, 0, 10, 10], [4242]),
		],
		UiMapXMapArt: xart,
		UiMap: ui,
		AreaTable: area,
	});
	assert.deepEqual(Object.keys(out), ['1411']);
	assert.deepEqual(out[1411].map((o) => o.overlay), [252, 260], 'overlay ID order; unknown areas dropped');
	assert.deepEqual(out[1411][1].areas, [
		{ id: 817, name: 'Drygulch Ravine', level: 8 },
		{ id: 816, name: 'Razorwind Canyon', level: 8 },
	]);
	assert.deepEqual(A.continentOf({ UiMap: ui }), { 1411: 1414, 1459: 947 });
	// An island (a zone map on no continent) is kept when named, as its own continent.
	const isle = A.extractAreas(
		{ WorldMapOverlay: [overlay(300, 1274, [100, 200, 100, 200], [0, 0, 10, 10], [2597])], UiMapXMapArt: xart, UiMap: ui, AreaTable: area },
		{ islands: [1459] },
	);
	assert.deepEqual(Object.keys(isle), ['1459']);
	assert.deepEqual(A.continentOf({ UiMap: ui }, { islands: [1459] }), { 1411: 1414, 1459: 1459 });
});

test('recorded discoveries apply to the matching map and overlay without moving its centre', () => {
	const tables = {
		WorldMapOverlay: [
			overlay(252, 1194, [500, 595, 245, 325], [432, 170, 220, 230], [362]),
			overlay(260, 1194, [480, 570, 120, 210], [432, 100, 220, 230], [817]),
		],
		UiMapXMapArt: xart,
		UiMap: ui,
		AreaTable: area,
	};
	const baseline = A.extractAreas(tables)[1411];
	const points = { 1411: { 252: { x: 52.5, y: 45 } }, 1459: { 260: { x: 52.5, y: 24 } } };
	assert.deepEqual(A.extractAreas(tables, { discoveryPoints: points })[1411], [
		{ ...baseline[0], discoveryPoint: { x: 52.5, y: 45 } },
		baseline[1],
	]);
	points[1411][252].x = 69;
	assert.throws(() => A.extractAreas(tables, { discoveryPoints: points }), /map 1411, overlay 252: 69,45 is outside/);
});

test('an observed discovery outside the hit rect must be inside the texture and cite its source', () => {
	const tables = {
		WorldMapOverlay: [overlay(252, 1194, [500, 595, 245, 325], [432, 170, 220, 230], [362])],
		UiMapXMapArt: xart,
		UiMap: ui,
		AreaTable: area,
	};
	const point = { x: 49, y: 42, outsideHitRect: true };
	const extract = (point) => A.extractAreas(tables, { discoveryPoints: { 1411: { 252: point } } })[1411][0];
	assert.throws(() => extract(point), /outside the usable hit rect/);
	assert.deepEqual(extract({ ...point, source: 'in-game observation' }).discoveryPoint, { x: 49, y: 42 });
	assert.throws(() => extract({ ...point, x: 20, source: 'in-game observation' }), /outside the usable hit rect/);
	// Beyond the texture too only when the observation says so, and still with its source.
	assert.throws(() => extract({ ...point, x: 20, outsideTexture: true }), /outside the usable hit rect/);
	assert.deepEqual(extract({ ...point, x: 20, outsideTexture: true, source: 'in-game observation' }).discoveryPoint, { x: 20, y: 42 });
	assert.throws(() => extract({ ...point, x: 120, outsideTexture: true, source: 'in-game observation' }), /outside the usable hit rect/);
});

test('#6570, #6566, #5758: both factions receive the reported Kalimdor discovery targets', () => {
	const guide = (band) => fs.readFileSync(path.join(ROOT, 'guides', 'forever', 'exploration', band + '.guide'), 'utf8');
	const ashenvale = guide('kalimdor-1-30');
	assert.equal(ashenvale.split('explore 71.62,49.81 "Night Run / Splintertree Post"').length - 1, 2);
	assert.equal(ashenvale.split('explore 52.75,37.59 "The Howling Vale"').length - 1, 2);
	assert.match(guide('kalimdor-45-60'), /explore 66\.12,9\.07 "Jagged Reef"/);
	// #6899: Ravencrest Monument at the reported discovery spot.
	assert.match(guide('kalimdor-45-60'), /explore 66\.39,82\.88 "Ravencrest Monument"/);
	// #6900: Forlorn Ridge at the reported discovery spot.
	assert.match(guide('kalimdor-45-60'), /explore 35\.98,70\.53 "Forlorn Ridge"/);
	// #7013: The Hidden Grove at the reported discovery spot.
	assert.match(guide('kalimdor-45-60'), /explore 65\.04,18\.7 "The Hidden Grove"/);
	// #7014: Frostwhisper Gorge is discovered from above, at the reported spot.
	assert.match(guide('kalimdor-45-60'), /explore 62\.12,67 "Frostwhisper Gorge"/);
});

test("#7191, #7192, #7193, #7194, #7195: Misty Shore, The Uplands, the Circles of West and East Binding and Faldir's Cove aim at the reported discovery spots", () => {
	const guide = fs.readFileSync(path.join(ROOT, 'guides', 'forever', 'exploration', 'eastern-kingdoms-30-45.guide'), 'utf8');
	// Misty Shore: south of its hit rect, inside its art.
	assert.match(guide, /explore 25\.3,50\.61 "Misty Shore" achievement 760 criteria 956\b/);
	// The Uplands: the client names it well west of its map art.
	assert.match(guide, /explore 32\.02,31\.92 "The Uplands" achievement 760 criteria 961\b/);
	// #7193: Circle of West Binding at the reported discovery spot.
	assert.match(guide, /explore 23\.67,29\.06 "Circle of West Binding" achievement 761 criteria 962\b/);
	// #7194: Circle of East Binding at the reported discovery spot.
	assert.match(guide, /explore 66\.38,31\.89 "Circle of East Binding" achievement 761 criteria 975\b/);
	// #7195: Faldir's Cove at the reported discovery spot.
	assert.match(guide, /explore 22\.15,79\.94 "Faldir's Cove" achievement 761 criteria 966\b/);
});

test("#7273, #7277, #7278, #7280, #7282, #7286: Eastern Plaguelands lists the 22 areas Explore Eastern Plaguelands counts, not New Avalon, and Zul'Mashar, Quel'Lithien Lodge, The Infectis Scar, Blackwood Lake and The Fungal Vale aim at the reported spots", () => {
	const guide = fs.readFileSync(path.join(ROOT, 'guides', 'forever', 'exploration', 'eastern-kingdoms-45-60.guide'), 'utf8');
	const steps = guide.slice(guide.indexOf('step Eastern Plaguelands (1/3)'));
	assert.doesNotMatch(steps, /New Avalon/);
	assert.equal([...steps.matchAll(/^ {2}explore .* achievement 771 criteria \d+\b/gm)].length, 22);
	// #7277: west of its hit rect, inside its art, where the client names it.
	assert.match(steps, /explore 56\.3,16\.77 "Zul'Mashar" live achievement 771 criteria 1097\b/);
	// #7278: also west of its hit rect, inside its art.
	assert.match(steps, /explore 44\.89,16\.18 "Quel'Lithien Lodge" live achievement 771 criteria 1099\b/);
	// #7280: west of its map art altogether, where the client names it.
	assert.match(steps, /explore 42\.64,62\.93 "The Infectis Scar" live achievement 771 criteria 1092\b/);
	// #7282: west of its hit rect, inside its art.
	assert.match(steps, /explore 44\.34,43\.75 "Blackwood Lake" live achievement 771 criteria 1095\b/);
	// #7286: west of its hit rect, inside its art.
	assert.match(steps, /explore 31\.11,47\.13 "The Fungal Vale" live achievement 771 criteria 1085\b/);
});

test('#6816, #6820, #6828, #6831: both factions receive the reported Raptor Grounds, Highperch, Land\'s End Beach and Ironstone Plateau targets', () => {
	const guide = (band) => fs.readFileSync(path.join(ROOT, 'guides', 'forever', 'exploration', band + '.guide'), 'utf8');
	const early = guide('kalimdor-1-30');
	assert.equal(early.split('explore 57.4,52.14 "Raptor Grounds"').length - 1, 2);
	assert.equal(early.split('explore 14.06,32.59 "Highperch"').length - 1, 2);
	assert.match(guide('kalimdor-45-60'), /explore 62\.68,72\.79 "Land's End Beach"/);
	assert.match(guide('kalimdor-45-60'), /explore 76\.88,38\.92 "Ironstone Plateau"/);
});

test("#6832: Silithus lists the six areas Explore Silithus counts, each with its criterion, and not Hive'Ashi", () => {
	const guide = fs.readFileSync(path.join(ROOT, 'guides', 'forever', 'exploration', 'kalimdor-45-60.guide'), 'utf8');
	const silithus = guide.slice(guide.indexOf('step Silithus'), guide.indexOf('step', guide.indexOf('step Silithus') + 1));
	assert.doesNotMatch(silithus, /Hive'Ashi/);
	const crit = [...silithus.matchAll(/^ {2}explore .* achievement 856 criteria (\d+)\b/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
	// Criteria IDs, as GetAchievementCriteriaInfo's 10th return gives them.
	assert.deepEqual(crit, [1460, 1462, 1463, 1468, 1469, 1470]);
	assert.match(silithus, /"Twilight Base Camp \/ Cenarion Hold \/ The Swarming Pillar" achievement 856 criteria 1463\b/);
	assert.match(silithus, /"Southwind Village \/ Valor's Rest" achievement 856 criteria 1462\b/);
	// #6885: The Crystal Vale at the reported discovery spot.
	assert.match(silithus, /explore 27\.56,15\.32 "The Crystal Vale" achievement 856 criteria 1460\b/);
	// #6886, #6889: Hive'Zora and The Scarab Wall at the reported spots, north of their hit rects, inside their art.
	assert.match(silithus, /explore 27\.91,43\.37 "Hive'Zora" achievement 856 criteria 1468\b/);
	assert.match(silithus, /explore 29\.16,87\.36 "The Scarab Wall \/ The Scarab Dais" achievement 856 criteria 1470\b/);
	// #6890: Hive'Regal at the reported spot, just west of its hit rect, inside its art.
	assert.match(silithus, /explore 48\.79,80\.04 "Hive'Regal \/ Bronzebeard Encampment" achievement 856 criteria 1469\b/);
});

// A zone's Explore achievement: Explore Durotar (728), its criteria under a
// sub-tree in OrderIndex order. Old overlays (Era art 50, on no zone map):
// 900 Razor Hill / Razorwind Canyon, and 901 an area the new art lacks, on the
// same spot as the new Drygulch Ravine overlay 260.
const achTables = (criteria) => ({
	Achievement: [
		{ ID: '728', Title_lang: 'Explore Durotar', Criteria_tree: '10' },
		{ ID: '6', Title_lang: 'Level 10', Criteria_tree: '20' },
	],
	CriteriaTree: [
		{ ID: '10', Parent: '0', CriteriaID: '0', OrderIndex: '0' },
		{ ID: '11', Parent: '10', CriteriaID: '0', OrderIndex: '0' },
		...criteria.map(([tree, crit, order]) => ({ ID: String(tree), Parent: '11', CriteriaID: String(crit), OrderIndex: String(order) })),
		{ ID: '20', Parent: '0', CriteriaID: '0', OrderIndex: '0' },
		{ ID: '21', Parent: '20', CriteriaID: '600', OrderIndex: '0' },
	],
	Criteria: [
		{ ID: '500', Type: '43', Asset: '900' },
		{ ID: '501', Type: '43', Asset: '901' },
		{ ID: '600', Type: '35', Asset: '10' },
	],
});
const durotar = (extra = []) => [
	overlay(260, 1194, [480, 570, 120, 210], [400, 100, 200, 150], [817]),
	overlay(252, 1194, [500, 595, 245, 325], [480, 230, 130, 110], [362]),
	overlay(900, 50, [500, 595, 245, 325], [470, 220, 130, 110], [362, 816]),
	overlay(901, 50, [480, 570, 120, 210], [402, 98, 200, 150], [4242]),
	...extra,
];
const criteriaOrder = achTables([
	[12, 501, 0],
	[13, 500, 1],
]);

test('a zone with an Explore achievement gives each overlay its criterion and the criterion\'s other areas', () => {
	const out = A.extractAreas({ WorldMapOverlay: durotar(), UiMapXMapArt: xart, UiMap: ui, AreaTable: area, ...criteriaOrder });
	assert.deepEqual(
		out[1411].map((o) => [o.overlay, o.areas.map((a) => a.name), o.criterion]),
		[
			// Razor Hill by its area; Razorwind Canyon, the old overlay's other area, counts too.
			[252, ['Razor Hill', 'Razorwind Canyon'], { achievement: 728, id: 500 }],
			// Drygulch Ravine shares no area with criterion 501: the same spot (texture offset within 3 px).
			[260, ['Drygulch Ravine'], { achievement: 728, id: 501 }],
		],
	);
});

test('an overlay the Explore achievement does not count drops out; a criterion with no overlay is an error', () => {
	const tables = { UiMapXMapArt: xart, UiMap: ui, AreaTable: [...area, { ID: '818', AreaName_lang: 'Hidden Camp', ExplorationLevel: '9' }] };
	const extra = [overlay(270, 1194, [10, 50, 10, 50], [5, 5, 50, 50], [818])];
	const out = A.extractAreas({ ...tables, ...criteriaOrder, WorldMapOverlay: durotar(extra) });
	assert.deepEqual(
		out[1411].map((o) => o.overlay),
		[252, 260],
	);
	assert.throws(
		() => A.extractAreas({ ...tables, ...criteriaOrder, WorldMapOverlay: durotar().filter((o) => o.ID !== '260') }),
		/Durotar: no map overlay for criteria overlay 901 of achievement 728/,
	);
	// Without the achievement tables (as for a zone with no Explore achievement) every overlay stays.
	const all = A.extractAreas({ ...tables, WorldMapOverlay: durotar(extra) });
	assert.deepEqual(
		all[1411].map((o) => [o.overlay, o.criterion]),
		[
			[252, undefined],
			[260, undefined],
			[270, undefined],
		],
	);
});

test('goal notes: the other faction\'s town, hazards, far-above-band levels, several names', () => {
	const o = (names, level = 10) => ({ areas: names.map((name, i) => ({ id: i + 1, name, level })) });
	assert.deepEqual(P.goalNotes(o(['Razor Hill']), 'Horde', 30), []);
	assert.deepEqual(P.goalNotes(o(['Razor Hill']), 'Alliance', 30), ['Horde guards: touch the edge of Razor Hill and move on']);
	assert.deepEqual(P.goalNotes(o(['Goldshire']), null, 30), ['Alliance town: Horde characters only need to touch its edge (guards)']);
	assert.deepEqual(P.goalNotes(o(['Stromgarde Keep'], 36), null, 45), ['elite Syndicate and ogres inside the walls: the discovery triggers at the gate']);
	assert.deepEqual(P.goalNotes(o(['Somewhere'], 34), null, 30), [], 'within 5 levels of the band: no warning');
	assert.deepEqual(P.goalNotes(o(['Somewhere'], 35), null, 30), ["level 35 area, well above this guide's range"]);
	assert.deepEqual(P.goalNotes(o(['The Dark Portal'], 63), null, 60), ["level 63 area, well above this guide's range"]);
	assert.deepEqual(P.goalNotes(o(['Frostwhisper Gorge'], 60), null, 60), []);
	assert.deepEqual(P.goalNotes(o(['Kharanos', "Steelgrill's Depot"], 5), 'Alliance', 30), ['any one of these names counts']);
	// A zone area and its instance area can share a name: one name, no choice.
	assert.deepEqual(P.goalNotes(o(['Darkwhisper Gorge', 'Darkwhisper Gorge'], 55), null, 60), []);
	assert.equal(P.areaLabel(o(['Darkwhisper Gorge', 'Darkwhisper Gorge'])), 'Darkwhisper Gorge');
	assert.equal(P.overlayLevel({ areas: [{ level: 0 }, { level: 26 }, { level: 30 }] }), 26);
});

test('areas 10+ levels above a guide below the cap wait for a step of their own', () => {
	const o = (level) => ({ areas: [{ id: 1, name: 'Somewhere', level }] });
	assert.equal(P.isLater(o(60), 45), true, "Feralas's Oneiros in the 30-45 guide");
	assert.equal(P.isLater(o(54), 45), false);
	assert.equal(P.isLater(o(35), 30), false, 'five above: a warning only');
	assert.equal(P.isLater(o(63), 60), false, 'the 45-60 guides keep everything in the tour');
	assert.equal(P.isLater(o(0), 12), false, 'no known level');
});

test('steps split evenly at no more than 8 explore goals', () => {
	const n = (k) => Array.from({ length: k }, (_, i) => i);
	assert.deepEqual(P.chunks(n(8)).map((c) => c.length), [8]);
	assert.deepEqual(P.chunks(n(9)).map((c) => c.length), [5, 4]);
	assert.deepEqual(P.chunks(n(27)).map((c) => c.length), [7, 7, 7, 6]);
	assert.deepEqual(P.chunks(n(1)).map((c) => c.length), [1]);
});

test('Forever overlay centres sit on known places', { skip: skipReal }, async () => {
	const { areas: raw, continents } = await A.loadAreas({ sourcesDir: SOURCES, offline: true, islands: [2521] });
	const frames = JSON.parse(fs.readFileSync(path.join(DATA, 'map-frames.json'), 'utf8'));
	const travel = JSON.parse(fs.readFileSync(path.join(DATA, 'travel.json'), 'utf8'));
	const zones = JSON.parse(fs.readFileSync(path.join(DATA, 'zones.json'), 'utf8'));
	const { areas, project, live } = P.context({ areas: raw, continents, zones, frames, travel });
	const at = (map, name) => {
		const o = areas[map].find((x) => x.areas.some((a) => a.name === name));
		return o && [o.x, o.y];
	};
	assert.deepEqual(at(1429, 'Goldshire'), [41.2, 64.7]);
	assert.deepEqual(at(1411, 'Razor Hill'), [54.6, 42.7]);
	// Forever moved Mulgore, Eastern Plaguelands and Redridge (their live frame
	// is not the Era one) and added Hyjal, the Riverglades, Shen'dralas and
	// Zephras Isle: those maps' goals are written in the live frame.
	assert.deepEqual([...live].sort((a, b) => a - b), [1412, 1423, 1433, 2482, 2521, 2548, 2652]);
	// Kharanos's overlay has an upside-down hit rect and a texture Forever
	// padded to 256 px, whose centre is 400 yd from the town: it goes to the
	// Kharanos inn instead. Moonglade is one overlay for the whole zone.
	assert.deepEqual(at(1426, 'Kharanos'), [47.4, 52.5]);
	// Every area named like a flight master's town or an inn's location lies
	// within 350 yards of that NPC. Points project through each map's Forever
	// frame (the overlay centres' own); places are world positions.
	// Mount Hyjal (Forever-new) is drawn as nine wide areas, and its two flight
	// masters stand at the edge of theirs: Fayran Elthas inside Summit of
	// Eternity's hit rect at its west side, 397 yd from its centre, and Bluebell
	// about 140 yd west of Tainted Foothills' hit rect, 582 yd from its centre.
	// Players' recordings meet both where travel.json puts them, and log
	// Summit of Eternity at 70.9,51.5, on its hit rect's south edge, and
	// Tainted Foothills 120 yd from its centre: the frame is right, the areas
	// are wide. Hyjal's places may lie 650 yards out.
	const reach = { 2482: 650 };
	const places = [
		...travel.taxi.nodes.map((n) => ({ name: n.short, map: n.map, c: n.c, wx: n.wx, wy: n.wy })),
		...travel.inns.flatMap((i) => i.names.map((name) => ({ name, map: i.map, c: i.c, wx: i.wx, wy: i.wy }))),
	];
	let checked = 0;
	const far = [];
	for (const p of places) {
		// A zone-wide area (Moonglade's one overlay) counts anywhere in the zone.
		if (zones[p.map] && zones[p.map].name === p.name) continue;
		const o = (areas[p.map] || []).find((x) => x.areas.some((a) => a.name === p.name || a.name === `The ${p.name}`));
		if (!o) continue;
		checked++;
		const d = dist(p, project.point(p.map, o.x, o.y));
		if (d > (reach[p.map] || 350)) far.push(`${p.name} (${p.map}): ${Math.round(d)} yd`);
	}
	assert.ok(checked >= 60, `only ${checked} places matched`);
	assert.deepEqual(far, []);
});

test('generated exploration guides cover every zone area for both factions, are up to date and compile', { skip: skipReal }, async () => {
	const { buildAll, OUT_DIR } = require('../tools/lib/exploration/build');
	const { compileSources } = require('../tools/lib/dsl/project');
	const { loadData } = require('../tools/lib/dsl/data');
	const { format } = require('../tools/lib/dsl/diag');
	const { files, counts } = await buildAll({ dataDir: DATA, sourcesDir: SOURCES, offline: true });
	assert.deepEqual(Object.keys(files).sort(), GUIDES.map((g) => `${g.id}.guide`).sort());
	const stale = Object.entries(files)
		.filter(([name, text]) => !fs.existsSync(path.join(OUT_DIR, name)) || fs.readFileSync(path.join(OUT_DIR, name), 'utf8') !== text)
		.map(([name]) => name);
	assert.deepEqual(stale, [], 'run node tools/polestar.js exploration build');
	const mulgore = files['kalimdor-1-30.guide'];
	for (const point of ['57,55.4 "The Venture Co. Mine"', '36.3,52.2 "Bael\'dun Digsite"', '37,64.6 "Palemane Rock"']) {
		assert.equal(mulgore.split(`explore ${point} live`).length - 1, 2, point);
	}

	const sources = Object.entries(files).map(([name, text]) => ({ file: `guides/forever/exploration/${name}`, source: `forever/exploration/${name}`, text }));
	const { guides, diag } = compileSources(sources, loadData(DATA));
	assert.deepEqual(diag.errors.map(format), []);
	assert.deepEqual(diag.warnings.map(format), []);

	// Each faction meets every overlay of a continent (or island) exactly once,
	// and every criterion of the continents' Explore achievements once.
	const crits = {};
	const continent = { 'eastern-kingdoms': 'Eastern Kingdoms', kalimdor: 'Kalimdor', 'zephras-isle': 'Zephras Isle' };
	const seen = {};
	for (const g of guides) {
		assert.equal(g.category, 'Exploration');
		const cont = continent[g.id.split('/')[2].replace(/-\d+-\d+$/, '')];
		for (const s of g.steps) {
			const sides = s.only && s.only.factions ? s.only.factions : null;
			for (const goal of s.goals) {
				if (goal.t !== 'explore') continue;
				for (const f of ['Alliance', 'Horde']) {
					if (sides && !sides.includes(f)) continue;
					const key = `${cont}:${f}`;
					seen[key] = seen[key] || [];
					seen[key].push(`${goal.map}:${goal.x},${goal.y}`);
					if (cont === 'Zephras Isle') {
						assert.equal(goal.achievement, undefined);
						continue;
					}
					assert.ok(goal.achievement && goal.criteria, `${g.id}: ${goal.text} has no Explore criterion`);
					crits[key] = crits[key] || [];
					crits[key].push(`${goal.achievement}.${goal.criteria}`);
				}
			}
		}
	}
	for (const [key, list] of Object.entries(seen)) {
		const cont = key.split(':')[0];
		assert.equal(new Set(list).size, list.length, `${key}: an area twice`);
		assert.equal(list.length, counts[cont], `${key}: ${list.length} of ${counts[cont]} areas`);
	}
	assert.equal(Object.keys(seen).length, 6);
	for (const [key, list] of Object.entries(crits)) assert.equal(new Set(list).size, list.length, `${key}: a criterion twice`);
	assert.equal(crits['Kalimdor:Alliance'].length, counts.Kalimdor);
});

test('moveRuns moves a run of areas to where it shortens the tour, and never lengthens it', () => {
	const pt = (y) => ({ pt: { c: 0, wx: 0, wy: y }, y });
	const start = { c: 0, wx: 0, wy: 0 };
	// From 0, the order 3, 1, 2 walks 6; moving 3 to the end walks 3.
	assert.deepEqual(P.moveRuns(start, [pt(3), pt(1), pt(2)], null).map((n) => n.y), [1, 2, 3]);
	// A pair visited on the way out goes where it belongs, with the end fixed.
	const end = { c: 0, wx: 0, wy: 10 };
	assert.deepEqual(P.moveRuns(start, [pt(6), pt(7), pt(1), pt(2), pt(9)], end).map((n) => n.y), [1, 2, 6, 7, 9]);
	const best = [pt(1), pt(2), pt(3)];
	assert.deepEqual(P.moveRuns(start, best, null), best);
});

test('#7192: The Uplands is placed by its recorded point and comes right after Misty Shore, in Alterac part one', () => {
	const guide = fs.readFileSync(path.join(ROOT, 'guides', 'forever', 'exploration', 'eastern-kingdoms-30-45.guide'), 'utf8');
	const one = guide.slice(guide.indexOf('step Alterac Mountains (1/2)'), guide.indexOf('step Alterac Mountains (2/2)'));
	const names = [...one.matchAll(/^ {2}explore \S+ "([^"]+)"/gm)].map((m) => m[1]);
	assert.deepEqual(names.slice(-3), ['Misty Shore', 'The Uplands', "Dandred's Fold"]);
});
