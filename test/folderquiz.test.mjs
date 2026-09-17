import test from 'node:test';
import assert from 'node:assert/strict';

import { groupUnitsBySections, planFolderQuiz } from '../src/folderquiz.js';

const unit = (page) => ({ key: `page:${page}`, label: `p. ${page}`, noteCount: 2 });
const sections = [
  { id: 's1', title: 'Intro', fromPage: 1, toPage: 3 },
  { id: 's2', title: 'Methods', fromPage: 4, toPage: 6 },
];

test('pages group under their outline sections', () => {
  const groups = groupUnitsBySections([unit(1), unit(2), unit(5)], sections, 'page');
  assert.deepEqual(
    groups.map((g) => [g.title, g.children.map((u) => u.key)]),
    [
      ['Intro', ['page:1', 'page:2']],
      ['Methods', ['page:5']],
    ]
  );
});

test('pages outside every section land in Other pages', () => {
  const groups = groupUnitsBySections([unit(2), unit(9)], sections, 'page');
  assert.deepEqual(
    groups.map((g) => [g.title, g.children.map((u) => u.key)]),
    [
      ['Intro', ['page:2']],
      ['Other pages', ['page:9']],
    ]
  );
});

test('no sections gives one flat group', () => {
  const groups = groupUnitsBySections([unit(1), unit(2)], [], 'page');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, 'Pages with notes');
  assert.equal(groups[0].children.length, 2);
});

test('non-PDF units get one flat group', () => {
  const units = [{ key: 'section:a', label: 'Alpha', noteCount: 1 }];
  const groups = groupUnitsBySections(units, sections, 'section');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, 'Sections with notes');
});

test('planFolderQuiz drops readings whose units were all deselected', () => {
  const readings = [
    { id: 'a', name: 'a.pdf', units: [] },
    { id: 'b', name: 'b.pdf', units: [{ key: 'page:1', label: 'p. 1', noteCount: 3 }] },
  ];
  const plan = planFolderQuiz(readings, 5, {});
  assert.deepEqual(
    plan.readings.map((r) => r.id),
    ['b']
  );
  assert.ok(plan.total >= 1);
});
