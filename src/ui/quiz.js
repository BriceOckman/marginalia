/**
 * The Quiz tab: set up a quiz from the Notes, take it one question at a time,
 * then review it with the correct answers and a per-unit breakdown.
 */
import { listQuizzes, getQuiz, removeQuiz, saveQuizProgress, clearQuizProgress, state } from '../store.js';
import { describePlan } from '../quizplan.js';
import { el, relativeTime, truncate } from '../util.js';

function emptyState(title, body) {
  return el('div', { class: 'empty' }, el('strong', { text: title }), body);
}

export function renderQuiz(host, app) {
  host.replaceChildren();
  const view = app.quizView;
  const quiz = view.quizId ? getQuiz(view.quizId) : null;

  const handlers = {
    onChoose: (questionId, index) => {
      app.quizView.answers[questionId] = index;
      saveQuizProgress(view.quizId, { index: view.index ?? 0, answers: view.answers });
      app.render();
    },
    onIndex: (index) => {
      app.quizView.index = index;
      saveQuizProgress(view.quizId, { index, answers: view.answers });
      app.render();
    },
    onFinish: () => app.finishQuiz(),
    onLeave: () => {
      app.quizView = { ...view, mode: 'setup', quizId: null, answers: {} };
      app.render();
    },
    onRetake: () => app.retakeQuiz(view.quizId),
    onNew: () => {
      app.quizView = { ...view, mode: 'setup', quizId: null, answers: {} };
      app.render();
    },
    onShowSource: (question) => app.showQuizSource(question),
  };

  if (view.mode === 'taking' && quiz) {
    host.append(renderQuizRunner(quiz, view, handlers));
    return;
  }
  if (view.mode === 'results' && quiz) {
    host.append(renderQuizRunner(quiz, view, handlers));
    return;
  }
  host.append(renderSetup(app, view));
}

/**
 * The taking/reviewing screens, driven entirely by an explicit quiz object and
 * a bag of callbacks — so a document quiz and a folder quiz share one
 * implementation.
 */
export function renderQuizRunner(quiz, view, handlers) {
  if (view.mode === 'results' && view.attempt) return renderResults(quiz, view, handlers);
  return renderTaking(quiz, view, handlers);
}

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

function renderSetup(app, view) {
  const wrap = el('div', {});
  view.deselected ??= {};
  view.expanded ??= {};

  // Sections arrive just after the document opens; the coverage groups need
  // them, so nudge a re-render when they land if they have not yet.
  if (app.viewer?.type === 'pdf' && (app.sections ?? []).length === 0 && !view.sectionsRequested) {
    view.sectionsRequested = true;
    app.viewer
      .getSections()
      .then((sections) => {
        app.sections = sections;
        app.render();
      })
      .catch(() => {});
  }

  const preview = app.quizPreview();

  if (!preview || preview.units.length === 0) {
    wrap.append(
      emptyState(
        'No notes to quiz on yet',
        'Quizzes are built from your Notes. Highlight something, or let auto-study run, then come back.'
      )
    );
    wrap.append(renderHistory(app));
    return wrap;
  }

  const { plan, units } = preview;
  const unitWord = app.viewer?.type === 'pdf' ? 'page' : 'section';
  const deselected = view.deselected;
  const groups = coverageGroups(app, units);
  const countByKey = new Map(plan.allocation.map((slot) => [slot.key, slot.count]));
  const summary = describeSelection(app, units, deselected);

  const resumable = listQuizzes()
    .filter((quiz) => quiz.inProgress)
    .sort((a, b) => String(b.inProgress.updatedAt ?? '').localeCompare(String(a.inProgress.updatedAt ?? '')))[0];
  if (resumable && !view.generating) {
    const done = Object.keys(resumable.inProgress.answers ?? {}).length;
    wrap.append(
      el(
        'div',
        { class: 'anno', style: 'margin-bottom:16px;' },
        el('p', {
          class: 'anno-quote',
          style: 'padding-left:0;font-family:var(--font-ui);font-size:13px;',
          text: `Quiz in progress — ${done} of ${resumable.questions.length} answered`,
        }),
        el(
          'div',
          { class: 'anno-meta', style: 'padding-left:0;' },
          el('span', { text: relativeTime(resumable.inProgress.updatedAt) }),
          el('div', { style: 'flex:1' }),
          el('button', {
            class: 'link-btn',
            text: 'Resume',
            onclick: () => app.resumeQuiz(resumable.id),
          }),
          el('button', {
            class: 'link-btn danger',
            text: 'Discard',
            title: 'Discard this unfinished attempt',
            onclick: () => {
              clearQuizProgress(resumable.id);
              app.render();
            },
          })
        )
      )
    );
  }

  const countInput = el('input', {
    type: 'number',
    class: 'quiz-count',
    min: String(Math.max(1, plan.minimum)),
    max: String(plan.capacity),
    // While typing, other renders (sections landing, study progress) must not
    // wipe the in-progress value, so it rides on the view until committed.
    value: String(view.pendingRequested ?? view.requested ?? plan.total),
    style: 'width:84px;',
  });
  countInput.addEventListener('input', () => {
    view.pendingRequested = countInput.value;
  });

  const createBtn = el('button', {
    class: 'btn btn-primary',
    text: view.generating ? 'Generating…' : 'Create quiz',
    style: 'margin-bottom:1px;',
    title: view.generating ? 'A quiz is already building — see its card under Quizzes below.' : summary,
    disabled: plan.units === 0 || view.generating,
    onclick: () => app.startQuizGeneration(),
  });

  wrap.append(
    el(
      'div',
      { style: 'display:flex;align-items:flex-end;gap:10px;margin-bottom:6px;' },
      el(
        'div',
        {},
        el('label', { style: 'display:block;font-size:12px;font-weight:600;margin-bottom:5px;', text: 'Questions' }),
        countInput
      ),
      createBtn
    )
  );

  // Which pages made the cut, kept visible under the button.
  wrap.append(
    el('div', {
      style: 'font-size:11px;color:var(--text-faint);line-height:1.5;margin-bottom:4px;',
      text: summary,
      title: summary,
    })
  );

  const planLine = el('div', {
    style: 'font-size:11.5px;color:var(--text-dim);line-height:1.5;margin-bottom:4px;',
    text:
      plan.units === 0
        ? `Select at least one ${unitWord} below to build a quiz.`
        : describePlan(plan),
  });
  wrap.append(planLine);
  if (plan.units > 0) {
    wrap.append(
      el('div', {
        style: 'font-size:11px;color:var(--text-faint);line-height:1.5;margin-bottom:8px;',
        text:
          `Up to ${plan.capacity} — no more than your notes can support. ` +
          'Ask for fewer than one per part to quiz only the most annotated parts.',
      })
    );
  }

  // Coverage: sections that open onto their pages, so the reader picks which
  // pages the quiz covers.
  wrap.append(
    el('div', {
      style:
        'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin:12px 0 8px;',
      text: 'Coverage',
    })
  );

  const countSpans = [];
  for (const group of groups) wrap.append(coverageGroup(app, view, group, countByKey, countSpans));

  // Committing the count must not rebuild the page: the input keeps focus,
  // and a click that caused the blur (Create quiz) still lands on its button.
  // Only the plan-dependent bits — the per-page question counts, the plan
  // line, and the button state — refresh in place.
  countInput.addEventListener('change', () => {
    const raw = countInput.value.trim();
    const n = Number(raw);
    app.quizView.requested = raw !== '' && Number.isFinite(n) ? Math.max(1, Math.floor(n)) : Math.max(1, plan.total);
    view.pendingRequested = undefined;

    const next = app.quizPreview();
    // The plan clamps to what the notes can support ("Lowered to 74"); the box
    // shows the real total, not the wish. Untouched when nothing clamped, so a
    // typed value survives while no pages are selected.
    if (next.plan.clamped) app.quizView.requested = next.plan.total;
    countInput.value = String(app.quizView.requested);

    const nextCounts = new Map(next.plan.allocation.map((slot) => [slot.key, slot.count]));
    for (const [key, span] of countSpans) {
      const c = nextCounts.get(key);
      span.textContent = c === undefined ? '' : `${c}Q`;
    }
    planLine.textContent =
      next.plan.units === 0
        ? `Select at least one ${unitWord} below to build a quiz.`
        : describePlan(next.plan);
    createBtn.disabled = next.plan.units === 0;
  });

  wrap.append(renderHistory(app));
  return wrap;
}

/**
 * The coverage picker groups annotated units under their section. PDFs group
 * pages under the outline (or its page-chunk fallback); single-scope documents
 * already quiz per section, so each group holds its one unit.
 */
function coverageGroups(app, units) {
  if (app.viewer?.type !== 'pdf') {
    return units.map((unit) => ({ id: unit.key, title: unit.label, children: [unit] }));
  }
  const pageOf = (unit) => Number(String(unit.key).split(':')[1]);
  const groups = (app.sections ?? [])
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
  if (groups.length === 0 && units.length > 0) {
    groups.push({ id: 'quiz:all-pages', title: 'Pages', children: units });
  }
  return groups;
}

function coverageGroup(app, view, group, countByKey, countSpans = []) {
  const unitWord = app.viewer?.type === 'pdf' ? 'page' : 'section';
  const children = group.children;
  const allOn = children.every((unit) => !view.deselected[unit.key]);
  const open = Boolean(view.expanded[group.id]);

  const head = el(
    'div',
    {
      class: 'section-head',
      onclick: () => {
        view.expanded[group.id] = !open;
        app.render();
      },
    },
    el('span', { style: 'color:var(--text-faint);font-size:11px;', text: open ? '\u25be' : '\u25b8' }),
    el('span', { class: 'section-title', text: group.title, title: group.title }),
    el('button', {
      class: 'link-btn',
      text: allOn ? 'Unselect all' : 'Select all',
      title: allOn
        ? `Leave every ${unitWord} in this section out of the quiz`
        : `Put every ${unitWord} in this section into the quiz`,
      onclick: (event) => {
        event.stopPropagation();
        for (const unit of children) {
          if (allOn) view.deselected[unit.key] = true;
          else delete view.deselected[unit.key];
        }
        app.render();
      },
    })
  );

  const wrap = el('div', { class: 'section-item' }, head);

  if (open) {
    const body = el('div', { class: 'quiz-pages' });
    for (const unit of children) {
      const off = Boolean(view.deselected[unit.key]);
      const count = countByKey.get(unit.key);
      const rowKids = [
        el('span', { class: 'quiz-page-check', text: off ? '' : '\u2713' }),
        el('span', { class: 'quiz-page-label', text: unit.label, title: unit.label }),
        el('span', {
          class: 'quiz-coverage-notes',
          text: `${unit.noteCount} note${unit.noteCount === 1 ? '' : 's'}`,
        }),
      ];
      if (count !== undefined) {
        const countSpan = el('span', { class: 'quiz-coverage-count', text: `${count}Q` });
        countSpans.push([unit.key, countSpan]);
        rowKids.push(countSpan);
      }
      body.append(
        el(
          'div',
          {
            class: `quiz-page${off ? ' is-off' : ''}`,
            title: off ? `Include this ${unitWord} in the quiz` : `Leave this ${unitWord} out of the quiz`,
            onclick: () => {
              if (off) delete view.deselected[unit.key];
              else view.deselected[unit.key] = true;
              app.render();
            },
          },
          ...rowKids
        )
      );
    }
    wrap.append(body);
  }

  return wrap;
}

/** "1\u20133, 5, 8\u20139" from a list of page numbers. */
function compressRanges(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts = [];
  let start = null;
  let prev = null;
  const flush = () => {
    if (start !== null) parts.push(start === prev ? String(start) : `${start}\u2013${prev}`);
  };
  for (const n of sorted) {
    if (start === null) {
      start = n;
      prev = n;
    } else if (n === prev + 1) {
      prev = n;
    } else {
      flush();
      start = n;
      prev = n;
    }
  }
  flush();
  return parts.join(', ');
}

/** One line saying which pages made the cut — shown under Create quiz. */
function describeSelection(app, units, deselected) {
  const pdf = app.viewer?.type === 'pdf';
  const word = pdf ? 'page' : 'section';
  const selected = units.filter((unit) => !deselected[unit.key]);
  if (selected.length === 0) return `No ${word}s selected.`;
  if (selected.length === units.length) {
    return `All ${units.length} ${word}${units.length === 1 ? '' : 's'} selected.`;
  }
  if (pdf) {
    const pages = selected
      .map((unit) => Number(String(unit.key).split(':')[1]))
      .filter((n) => Number.isFinite(n));
    return `Pages ${compressRanges(pages)} selected.`;
  }
  const names = selected.map((unit) => unit.label);
  const shown = names.slice(0, 3).join(', ');
  return `Selected: ${shown}${names.length > 3 ? `, +${names.length - 3} more` : ''}.`;
}

/**
 * Live quiz builds for the open reading, shown as cards at the top of the
 * Quizzes list: "Generating quiz…" with a running question count and Stop.
 */
function renderGeneratingCards(app) {
  const cards = [];
  for (const [jobId, job] of app.quizJobs ?? []) {
    if (job.libraryId !== state.doc?.libraryId) continue;
    cards.push(
      el(
        'div',
        { class: 'anno' },
        el('p', {
          class: 'anno-quote',
          style: 'padding-left:0;font-family:var(--font-ui);font-size:13px;',
          text: job.remake ? 'Remaking quiz…' : 'Generating quiz…',
        }),
        el(
          'div',
          { class: 'anno-meta', style: 'padding-left:0;' },
          el('span', { text: `${job.questionsDone ?? 0} of ${job.planned ?? 0} questions generated` }),
          el('div', { style: 'flex:1' }),
          el('button', {
            class: 'link-btn',
            text: 'Stop',
            title: 'Stop building this quiz and discard it',
            onclick: () => app.stopQuizJob(jobId),
          })
        )
      )
    );
  }
  return cards;
}

function renderHistory(app) {
  const quizzes = listQuizzes();
  const generating = renderGeneratingCards(app);
  if (quizzes.length === 0 && generating.length === 0) return el('div', {});

  const wrap = el(
    'div',
    { style: 'margin-top:24px;' },
    el('div', {
      style:
        'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin-bottom:8px;',
      text: 'Quizzes',
    })
  );

  for (const card of generating) wrap.append(card);

  for (const quiz of quizzes) {
    const best = (quiz.attempts ?? []).reduce(
      (top, attempt) => (top && top.right >= attempt.right ? top : attempt),
      null
    );
    const progress = quiz.inProgress;
    const answered = progress ? Object.keys(progress.answers ?? {}).length : 0;
    wrap.append(
      el(
        'div',
        { class: 'anno quiz-card', onclick: () => (progress ? app.resumeQuiz(quiz.id) : app.retakeQuiz(quiz.id)) },
        el('p', {
          class: 'anno-quote',
          style: 'padding-left:0;font-family:var(--font-ui);font-size:13px;',
          text: `${quiz.questions.length} questions · ${quiz.coverage.length} parts`,
        }),
        el(
          'div',
          { class: 'anno-meta', style: 'padding-left:0;' },
          el('span', { text: relativeTime(quiz.createdAt) }),
          progress
            ? el('span', { text: `${answered} of ${quiz.questions.length} answered` })
            : best
              ? el('span', { text: `best ${best.right}/${best.total}` })
              : el('span', { text: 'not taken' }),
          el('div', { style: 'flex:1' }),
          (() => {
            // A remake is already building for this quiz: hold the button
            // rather than stacking another job.
            const remaking = [...(app.quizJobs ?? [])].some(([, job]) => job.replacesQuizId === quiz.id);
            return el('button', {
              class: 'link-btn',
              text: progress ? 'Resume' : 'Remake',
              title: progress
                ? undefined
                : remaking
                  ? 'A remake is already building'
                  : 'Build a new quiz from the same material, with mostly fresh questions',
              disabled: remaking,
              onclick: (event) => {
                event.stopPropagation();
                if (progress) app.resumeQuiz(quiz.id);
                else app.remakeQuiz(quiz.id);
              },
            });
          })(),
          el('button', {
            class: 'link-btn danger',
            text: 'Delete',
            onclick: (event) => {
              event.stopPropagation();
              removeQuiz(quiz.id);
              app.render();
            },
          })
        )
      )
    );
  }
  return wrap;
}

/* ------------------------------------------------------------------ */
/* Taking                                                              */
/* ------------------------------------------------------------------ */

function renderTaking(quiz, view, handlers) {
  const index = Math.min(view.index ?? 0, quiz.questions.length - 1);
  const question = quiz.questions[index];
  const chosen = view.answers[question.id];
  const total = quiz.questions.length;

  const wrap = el('div', {});

  wrap.append(
    el(
      'div',
      { style: 'display:flex;align-items:center;gap:8px;margin-bottom:10px;' },
      el('span', {
        style: 'font-size:11px;color:var(--text-faint);font-variant-numeric:tabular-nums;',
        text: `Question ${index + 1} of ${total}`,
      }),
      el('span', { class: 'tag', text: question.unitLabel, title: `From ${question.unitLabel}` }),
      el('div', { style: 'flex:1' }),
      el('button', {
        class: 'link-btn',
        text: 'Leave',
        title: 'Leave — your progress is saved, resume anytime',
        onclick: () => handlers.onLeave(),
      })
    )
  );

  const bar = el('div', { class: 'quiz-progress' });
  bar.append(
    el('div', {
      class: 'quiz-progress-fill',
      style: `width:${Math.round(((index + (chosen === undefined ? 0 : 1)) / total) * 100)}%`,
    })
  );
  wrap.append(bar);

  wrap.append(el('p', { class: 'quiz-prompt', text: question.prompt }));

  const list = el('div', { class: 'quiz-choices' });
  question.choices.forEach((choice, choiceIndex) => {
    const isChosen = chosen === choiceIndex;
    list.append(
      el(
        'button',
        {
          class: `quiz-choice${isChosen ? ' is-chosen' : ''}`,
          type: 'button',
          onclick: () => handlers.onChoose(question.id, choiceIndex),
        },
        el('span', { class: 'quiz-choice-key', text: String.fromCharCode(65 + choiceIndex) }),
        el('span', { class: 'quiz-choice-text', text: choice })
      )
    );
  });
  wrap.append(list);

  const answeredAll = quiz.questions.every((item) => view.answers[item.id] !== undefined);

  wrap.append(
    el(
      'div',
      { style: 'display:flex;align-items:center;gap:8px;margin-top:16px;' },
      el('button', {
        class: 'btn',
        text: 'Back',
        disabled: index === 0,
        onclick: () => handlers.onIndex(Math.max(0, index - 1)),
      }),
      el('div', { style: 'flex:1' }),
      index + 1 < total
        ? el('button', {
            class: 'btn btn-primary',
            text: 'Next',
            disabled: chosen === undefined,
            onclick: () => handlers.onIndex(index + 1),
          })
        : el('button', {
            class: 'btn btn-primary',
            text: 'Finish',
            disabled: !answeredAll,
            onclick: () => handlers.onFinish(),
          })
    )
  );

  if (!answeredAll && index + 1 === total) {
    const unanswered = quiz.questions.filter((item) => view.answers[item.id] === undefined).length;
    wrap.append(
      el('div', {
        style: 'font-size:11px;color:var(--text-faint);margin-top:8px;text-align:right;',
        text: `${unanswered} still unanswered`,
      })
    );
  }

  return wrap;
}

/* ------------------------------------------------------------------ */
/* Results                                                             */
/* ------------------------------------------------------------------ */

function renderResults(quiz, view, handlers) {
  const attempt = view.attempt;
  const pct = Math.round((attempt.right / attempt.total) * 100);
  const wrap = el('div', {});

  wrap.append(
    el(
      'div',
      { class: 'quiz-score' },
      el('div', { class: 'quiz-score-value', text: `${attempt.right}/${attempt.total}` }),
      el('div', { class: 'quiz-score-pct', text: `${pct}%` })
    )
  );

  wrap.append(
    el('div', {
      style:
        'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin:18px 0 8px;',
      text: 'By part of the reading',
    })
  );

  const byUnit = el('div', { class: 'quiz-coverage' });
  for (const unit of attempt.byUnit) {
    byUnit.append(
      el(
        'div',
        { class: 'quiz-coverage-row' },
        el('span', { class: 'quiz-coverage-label', text: unit.label, title: unit.label }),
        el('span', {
          class: 'quiz-coverage-count',
          'data-tone': unit.right === unit.total ? 'ok' : unit.right === 0 ? 'bad' : 'mixed',
          text: `${unit.right}/${unit.total}`,
        })
      )
    );
  }
  wrap.append(byUnit);

  wrap.append(
    el(
      'div',
      { style: 'display:flex;gap:8px;margin:18px 0 6px;' },
      el('button', { class: 'btn btn-primary', text: 'Retake', onclick: () => handlers.onRetake() }),
      el('button', { class: 'btn', text: 'New quiz', onclick: () => handlers.onNew() })
    )
  );

  wrap.append(
    el('div', {
      style:
        'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin:20px 0 8px;',
      text: 'Review',
    })
  );

  for (const [index, question] of quiz.questions.entries()) {
    const result = attempt.results.find((item) => item.questionId === question.id);
    wrap.append(reviewCard(handlers, question, result, index));
  }

  return wrap;
}

function reviewCard(handlers, question, result, index) {
  const right = result?.correct;
  const card = el('div', { class: `quiz-review${right ? ' is-right' : ' is-wrong'}` });

  card.append(
    el(
      'div',
      { style: 'display:flex;align-items:center;gap:6px;margin-bottom:6px;' },
      el('span', { class: 'quiz-review-mark', text: right ? '✓' : '✗' }),
      el('span', {
        style: 'font-size:11px;color:var(--text-faint);',
        text: `${index + 1}. ${question.unitLabel}`,
      })
    )
  );

  card.append(el('p', { class: 'quiz-review-prompt', text: question.prompt }));

  question.choices.forEach((choice, choiceIndex) => {
    const isAnswer = choiceIndex === question.answerIndex;
    const wasChosen = result?.chosen === choiceIndex;
    if (!isAnswer && !wasChosen) return;
    card.append(
      el('div', {
        class: 'quiz-review-choice',
        'data-role': isAnswer ? 'answer' : 'chosen',
        text: `${isAnswer ? 'Correct: ' : 'You chose: '}${truncate(choice, 180)}`,
      })
    );
  });

  if (question.explanation) {
    card.append(el('div', { class: 'quiz-review-why', text: question.explanation }));
  }

  card.append(
    el('button', {
      class: 'link-btn',
      text: 'Show the notes this came from',
      onclick: () => handlers.onShowSource(question),
    })
  );

  return card;
}
