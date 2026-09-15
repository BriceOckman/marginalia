/**
 * The Quiz tab: set up a quiz from the Notes, take it one question at a time,
 * then review it with the correct answers and a per-unit breakdown.
 */
import { listQuizzes, getQuiz, removeQuiz } from '../store.js';
import { describePlan } from '../quizplan.js';
import { el, relativeTime, truncate, thinkingIndicator } from '../util.js';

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
      app.render();
    },
    onIndex: (index) => {
      app.quizView.index = index;
      app.render();
    },
    onFinish: () => app.finishQuiz(),
    onLeave: () => {
      app.quizView = { mode: 'setup', requested: view.requested, answers: {} };
      app.render();
    },
    onRetake: () => app.retakeQuiz(view.quizId),
    onNew: () => {
      app.quizView = { mode: 'setup', requested: view.requested, answers: {} };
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

  if (view.generating) {
    const progress = view.progress;
    wrap.append(
      el(
        'div',
        { style: 'padding:8px 0 16px;' },
        thinkingIndicator(
          progress?.label
            ? `Writing questions on ${progress.label} (${progress.done + 1} of ${progress.total})`
            : 'Writing questions'
        )
      )
    );
    wrap.append(
      el('div', {
        style: 'font-size:11.5px;color:var(--text-faint);line-height:1.5;',
        text: `One request per part of the reading, so every one of the ${plan.units} gets covered.`,
      })
    );
    return wrap;
  }

  const countInput = el('input', {
    type: 'number',
    min: String(Math.max(1, plan.minimum)),
    max: String(plan.capacity),
    value: String(view.requested ?? plan.total),
    style: 'width:84px;',
  });
  countInput.addEventListener('input', () => {
    app.quizView.requested = Number(countInput.value) || plan.minimum;
    app.render();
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
      el('button', {
        class: 'btn btn-primary',
        text: 'Create quiz',
        style: 'margin-bottom:1px;',
        onclick: () => app.startQuizGeneration(),
      })
    )
  );

  wrap.append(
    el('div', {
      style: 'font-size:11.5px;color:var(--text-dim);line-height:1.5;margin-bottom:4px;',
      text: describePlan(plan),
    })
  );
  wrap.append(
    el('div', {
      style: 'font-size:11px;color:var(--text-faint);line-height:1.5;margin-bottom:16px;',
      text:
        `Between ${plan.minimum} and ${plan.capacity} — at least one question per annotated part, ` +
        'and no more than your notes can support.',
    })
  );

  // Coverage preview: exactly what each part will contribute.
  wrap.append(
    el('div', {
      style:
        'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin-bottom:8px;',
      text: 'Coverage',
    })
  );

  const table = el('div', { class: 'quiz-coverage' });
  for (const slot of plan.allocation) {
    const unit = units.find((candidate) => candidate.key === slot.key);
    table.append(
      el(
        'div',
        { class: 'quiz-coverage-row' },
        el('span', { class: 'quiz-coverage-label', text: slot.label, title: slot.label }),
        el('span', {
          class: 'quiz-coverage-notes',
          text: `${unit?.noteCount ?? 0} note${unit?.noteCount === 1 ? '' : 's'}`,
        }),
        el('span', { class: 'quiz-coverage-count', text: `${slot.count}Q` })
      )
    );
  }
  wrap.append(table);
  wrap.append(renderHistory(app));
  return wrap;
}

function renderHistory(app) {
  const quizzes = listQuizzes();
  if (quizzes.length === 0) return el('div', {});

  const wrap = el(
    'div',
    { style: 'margin-top:24px;' },
    el('div', {
      style:
        'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin-bottom:8px;',
      text: 'Earlier quizzes',
    })
  );

  for (const quiz of quizzes) {
    const best = (quiz.attempts ?? []).reduce(
      (top, attempt) => (top && top.right >= attempt.right ? top : attempt),
      null
    );
    wrap.append(
      el(
        'div',
        { class: 'anno', onclick: () => app.retakeQuiz(quiz.id) },
        el('p', {
          class: 'anno-quote',
          style: 'padding-left:0;font-family:var(--font-ui);font-size:13px;',
          text: `${quiz.questions.length} questions · ${quiz.coverage.length} parts`,
        }),
        el(
          'div',
          { class: 'anno-meta', style: 'padding-left:0;' },
          el('span', { text: relativeTime(quiz.createdAt) }),
          best
            ? el('span', { text: `best ${best.right}/${best.total}` })
            : el('span', { text: 'not taken' }),
          el('div', { style: 'flex:1' }),
          el('button', {
            class: 'link-btn',
            text: 'Take',
            onclick: (event) => {
              event.stopPropagation();
              app.retakeQuiz(quiz.id);
            },
          }),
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
      el('button', { class: 'link-btn', text: 'Leave', onclick: () => handlers.onLeave() })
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
