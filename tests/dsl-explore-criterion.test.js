'use strict';
// An explore goal's criterion of its zone's Explore achievement (`explore x,y "Area" achievement <id> criteria <id>`,
// docs/GUIDE_FORMAT.md `explore`): the exploration guides write it, and the goal is also done when that criterion is.
// It compiles to the goal's `achievement` and `criteria`; one without the other is an error, and `achievement` applies
// to no other verb.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { guideText, compile, plain } = require('./helpers/dsl');

test('`explore … achievement <id> criteria <id>` compiles to the goal\'s achievement and criteria; one alone is an error', () => {
	const r = compile(guideText(['step S', '  explore 42.1,65.9 "Goldshire" achievement 776 criteria 11', '  explore 50,50 "Fargodeep Mine"']));
	assert.deepEqual(r.errors, [], r.text);
	const [a, b] = plain(r.guides[0]).steps[0].goals;
	assert.deepEqual([a.t, a.text, a.achievement, a.criteria], ['explore', 'Goldshire', 776, 11]);
	assert.deepEqual([b.achievement, b.criteria], [undefined, undefined]);
	assert.match(compile(guideText(['step S', '  explore 42.1,65.9 "Goldshire" achievement 776'])).errors.join('\n'), /needs `criteria <id>`/);
	assert.match(compile(guideText(['step S', '  explore 42.1,65.9 "Goldshire" criteria 11'])).errors.join('\n'), /needs `achievement <id>`/);
	assert.match(compile(guideText(['step S', '  goto 42.1,65.9 "Goldshire" achievement 776'])).errors.join('\n'), /`achievement` does not apply to `goto`/);
});
