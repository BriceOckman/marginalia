/**
 * Planning a quiz that spans several readings in a folder.
 *
 * A single reading's quiz guarantees one question per unit. Across a folder
 * that floor explodes — four readings of twenty pages would force an
 * 80-question quiz — so the folder default guarantees one question per
 * *reading*, and spreads that reading's share across its units as evenly as
 * the count allows. The strict rule is still available: `fullCoverage` puts
 * the floor back at one question per unit and reports the resulting count so
 * it can be shown before anything is generated.
 *
 * Pure, so the coverage guarantees are unit-tested.
 */
import { planQuiz } from './quizplan.js';

/** Largest-remainder share-out of `total` across `weights`, respecting caps. */
function shareOut(total, weights, caps) {
  const counts = weights.map(() => 0);
  const weightTotal = weights.reduce((sum, value) => sum + value, 0);
  let left = total;

  if (weightTotal > 0) {
    const exact = weights.map((weight) => (weight / weightTotal) * total);
    exact.forEach((value, index) => {
      const give = Math.min(Math.floor(value), caps[index]);
      counts[index] += give;
      left -= give;
    });

    const order = exact
      .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
      .sort((a, b) => b.fraction - a.fraction)
      .map((entry) => entry.index);

    for (const index of order) {
      if (left <= 0) break;
      if (counts[index] >= caps[index]) continue;
      counts[index] += 1;
      left -= 1;
    }
  }

  while (left > 0) {
    const index = counts.findIndex((count, i) => count < caps[i]);
    if (index === -1) break;
    counts[index] += 1;
    left -= 1;
  }

  return counts;
}

/**
 * @param readings [{ id, name, units: [{key,label,noteCount}] }]
 * @param requested how many questions in total
 * @param opts.fullCoverage guarantee every unit, not just every reading
 */
export function planFolderQuiz(readings, requested, { fullCoverage = false } = {}) {
  const eligible = (readings ?? [])
    .map((reading) => ({
      ...reading,
      units: (reading.units ?? []).filter((unit) => Number(unit.noteCount) > 0),
    }))
    .filter((reading) => reading.units.length > 0);

  if (eligible.length === 0) {
    return {
      readings: [],
      total: 0,
      minimum: 0,
      capacity: 0,
      requested: Math.max(0, Math.floor(Number(requested) || 0)),
      clamped: null,
      fullCoverage,
      unitCount: 0,
    };
  }

  const capacities = eligible.map((reading) =>
    reading.units.reduce((sum, unit) => sum + Math.max(1, unit.noteCount), 0)
  );
  const capacity = capacities.reduce((sum, value) => sum + value, 0);
  const unitCount = eligible.reduce((sum, reading) => sum + reading.units.length, 0);

  // The floor: one per unit when strict, otherwise one per reading.
  const minimum = fullCoverage ? unitCount : eligible.length;
  const asked = Math.max(0, Math.floor(Number(requested) || 0));
  const total = Math.min(Math.max(asked, minimum), capacity);
  const clamped = total === asked ? null : total > asked ? 'raised' : 'lowered';

  // Split the total between readings, each guaranteed its floor.
  const floors = eligible.map((reading) => (fullCoverage ? reading.units.length : 1));
  const floorTotal = floors.reduce((sum, value) => sum + value, 0);
  const spare = capacities.map((cap, index) => cap - floors[index]);
  const extras = shareOut(
    total - floorTotal,
    eligible.map((reading) => reading.units.reduce((sum, unit) => sum + unit.noteCount, 0)),
    spare
  );

  const plan = eligible.map((reading, index) => {
    const share = floors[index] + extras[index];

    // Inside a reading: strict mode guarantees every unit; otherwise spread
    // the share over as many units as it reaches, note-richest first.
    let units;
    if (fullCoverage) {
      units = planQuiz(reading.units, share).allocation;
    } else {
      const ranked = [...reading.units].sort((a, b) => b.noteCount - a.noteCount);
      const chosen = ranked.slice(0, Math.min(share, ranked.length));
      const counts = shareOut(
        share,
        chosen.map((unit) => unit.noteCount),
        chosen.map((unit) => Math.max(1, unit.noteCount))
      );
      // Everyone chosen gets at least one.
      for (let i = 0; i < counts.length; i += 1) {
        if (counts[i] === 0) {
          counts[i] = 1;
          const donor = counts.findIndex((count, j) => j !== i && count > 1);
          if (donor !== -1) counts[donor] -= 1;
        }
      }
      const order = new Map(reading.units.map((unit, position) => [unit.key, position]));
      units = chosen
        .map((unit, i) => ({ key: unit.key, label: unit.label, noteCount: unit.noteCount, count: counts[i] }))
        .filter((unit) => unit.count > 0)
        .sort((a, b) => order.get(a.key) - order.get(b.key));
    }

    return {
      id: reading.id,
      name: reading.name,
      count: units.reduce((sum, unit) => sum + unit.count, 0),
      units,
      unitCount: reading.units.length,
    };
  });

  return {
    readings: plan,
    total: plan.reduce((sum, reading) => sum + reading.count, 0),
    minimum,
    capacity,
    requested: asked,
    clamped,
    fullCoverage,
    unitCount,
  };
}

/** One line for the folder quiz setup screen. */
export function describeFolderPlan(plan) {
  if (plan.readings.length === 0) return 'None of these readings has notes yet.';
  const readingWord = plan.readings.length === 1 ? 'reading' : 'readings';

  if (plan.clamped === 'raised') {
    return plan.fullCoverage
      ? `Raised to ${plan.total} so every one of the ${plan.unitCount} annotated parts gets a question.`
      : `Raised to ${plan.total} so each of the ${plan.readings.length} ${readingWord} gets a question.`;
  }
  if (plan.clamped === 'lowered') {
    return `Lowered to ${plan.total} — that is all the notes in these ${readingWord} can support.`;
  }
  return plan.fullCoverage
    ? `${plan.total} questions covering all ${plan.unitCount} annotated parts.`
    : `${plan.total} questions across ${plan.readings.length} ${readingWord}.`;
}

/**
 * Group a reading's annotated units under its section headers for the
 * coverage picker. PDFs group pages under the outline ranges (unmatched
 * pages land in "Other pages"); other documents quiz per section already,
 * so they get one flat group. Mirrors the library quiz dialog's grouping.
 *
 * @param units    annotated units ({ key, label, ... }); PDF keys are `page:N`
 * @param sections outline sections ({ id, title, fromPage, toPage })
 * @param unitWord 'page' for PDFs, 'section' otherwise
 */
export function groupUnitsBySections(units, sections, unitWord) {
  if (unitWord !== 'page' || sections.length === 0) {
    return [
      {
        id: 'all',
        title: unitWord === 'page' ? 'Pages with notes' : 'Sections with notes',
        children: units,
      },
    ];
  }
  const pageOf = (unit) => Number(String(unit.key).split(':')[1]);
  const groups = sections
    .map((section) => ({
      id: section.id,
      title: section.title,
      children: units.filter((unit) => {
        const page = pageOf(unit);
        return (
          Number.isFinite(page) &&
          page >= (section.fromPage ?? 1) &&
          page <= (section.toPage ?? Number.MAX_SAFE_INTEGER)
        );
      }),
    }))
    .filter((group) => group.children.length > 0);
  const placed = new Set(groups.flatMap((group) => group.children.map((unit) => unit.key)));
  const rest = units.filter((unit) => !placed.has(unit.key));
  if (rest.length > 0) groups.push({ id: 'quiz:other-pages', title: 'Other pages', children: rest });
  return groups;
}
