/**
 * Deciding how many questions each unit of the reading gets.
 *
 * There is no lower clamp: the reader may ask for fewer questions than there
 * are annotated units, and the note-richest units are asked first. The only
 * clamp left is the upper one — a unit cannot carry more questions than its
 * notes can support — and the caller is told when that happened rather than
 * silently getting something else.
 *
 * Pure, so the invariants below are unit-tested directly.
 */

/**
 * How many distinct questions one unit's notes can carry. Each question is
 * grounded in its own note, so capacity is the note count — but a unit always
 * gets at least one when it is asked at all.
 */
export function unitCapacity(noteCount) {
  return Math.max(1, Math.floor(noteCount));
}

/**
 * @param units     [{ key, label, noteCount }] in reading order
 * @param requested how many questions the reader asked for
 * @returns {{
 *   allocation: Array<{key,label,count,noteCount}>,
 *   total: number, minimum: number, capacity: number,
 *   requested: number, clamped: null|'lowered',
 *   units: number, covered: number
 * }}
 */
export function planQuiz(units, requested) {
  const eligible = (Array.isArray(units) ? units : []).filter(
    (unit) => unit && Number(unit.noteCount) > 0
  );

  if (eligible.length === 0) {
    return {
      allocation: [],
      total: 0,
      minimum: 1,
      capacity: 0,
      requested: Number(requested) || 0,
      clamped: null,
      units: 0,
      covered: 0,
    };
  }

  const capacities = eligible.map((unit) => unitCapacity(unit.noteCount));
  const capacity = capacities.reduce((sum, value) => sum + value, 0);

  const asked = Math.max(0, Math.floor(Number(requested) || 0));
  const total = Math.min(asked, capacity);
  const clamped = total === asked ? null : 'lowered';

  const counts = eligible.map(() => 0);
  let remaining = total;

  if (remaining >= eligible.length) {
    // Everyone gets one. The rest spreads across the spare capacity,
    // proportional to how much each unit has to say, using largest-remainder
    // so the totals land exactly.
    for (let i = 0; i < counts.length; i += 1) counts[i] = 1;
    remaining -= eligible.length;

    const spare = capacities.map((cap) => cap - 1);
    const spareTotal = spare.reduce((sum, value) => sum + value, 0);

    if (remaining > 0 && spareTotal > 0) {
      const exact = spare.map((value) => (value / spareTotal) * remaining);
      const floors = exact.map((value) => Math.floor(value));

      for (let i = 0; i < counts.length; i += 1) {
        const give = Math.min(floors[i], spare[i]);
        counts[i] += give;
        spare[i] -= give;
        remaining -= give;
      }

      // Hand out what rounding left over, biggest fractional part first, then
      // simply to whoever still has room.
      const order = exact
        .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
        .sort((a, b) => b.fraction - a.fraction)
        .map((entry) => entry.index);

      for (const index of order) {
        if (remaining <= 0) break;
        if (spare[index] <= 0) continue;
        counts[index] += 1;
        spare[index] -= 1;
        remaining -= 1;
      }

      while (remaining > 0) {
        const index = spare.findIndex((value) => value > 0);
        if (index === -1) break;
        counts[index] += 1;
        spare[index] -= 1;
        remaining -= 1;
      }
    }
  } else if (remaining > 0) {
    // Fewer questions than units: the note-richest units get one each.
    // Ties keep reading order.
    const order = eligible
      .map((unit, index) => index)
      .sort((a, b) => eligible[b].noteCount - eligible[a].noteCount || a - b);
    for (let i = 0; i < remaining; i += 1) counts[order[i]] += 1;
    remaining = 0;
  }

  return {
    allocation: eligible.map((unit, index) => ({
      key: unit.key,
      label: unit.label,
      noteCount: unit.noteCount,
      count: counts[index],
    })),
    total: counts.reduce((sum, value) => sum + value, 0),
    minimum: 1,
    capacity,
    requested: asked,
    clamped,
    units: eligible.length,
    covered: counts.filter((count) => count > 0).length,
  };
}

/** One line explaining a clamp, for the setup screen. */
export function describePlan(plan) {
  if (plan.units === 0) return 'Nothing to quiz on yet — this document has no notes.';
  const unitWord = plan.units === 1 ? 'part' : 'parts';
  if (plan.clamped === 'lowered') {
    return `Lowered to ${plan.total} — that is all your notes can support.`;
  }
  if (plan.covered < plan.units) {
    return (
      `${plan.total} question${plan.total === 1 ? '' : 's'} across the ` +
      `${plan.covered} most annotated of ${plan.units} ${unitWord}.`
    );
  }
  return `${plan.total} questions across ${plan.units} annotated ${unitWord}.`;
}
