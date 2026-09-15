import { el, openModal, toast } from '../util.js';
import { CARD_CHOICES, labelForCards, resolveCards } from '../cardcount.js';

// Seed list shown before (or if) the live catalogue loads. Free models first —
// these are OpenRouter's ":free" variants (openrouter.ai/collections/free-models).
const FALLBACK_MODELS = [
  { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', contextLength: 1000000, free: true },
  { id: 'nvidia/nemotron-3-super-120b-a12b:free', contextLength: 262144, free: true },
  { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', contextLength: 256000, free: true },
  { id: 'nvidia/nemotron-3.5-lightning:free', contextLength: 1000000, free: true },
  { id: 'thinkingmachines/inkling:free', contextLength: 1050000, free: true },
  { id: 'thinkingmachines/inkling-small:free', contextLength: 1050000, free: true },
  { id: 'poolside/laguna-s-2.1:free', contextLength: 262144, free: true },
  { id: 'poolside/laguna-xs-2.1:free', contextLength: 262144, free: true },
  { id: 'nex-agi/nex-n2.5-pro:free', contextLength: 262144, free: true },
  { id: 'nex-agi/nex-n2.5-mini:free', contextLength: 262144, free: true },
  { id: 'inclusionai/ling-3.0-flash-fin:free', contextLength: 262144, free: true },
  { id: 'inclusionai/ling-3.0-flash-sante:free', contextLength: 262144, free: true },
  { id: 'inclusionai/ling-3.0-flash-vl:free', contextLength: 262144, free: true },
  { id: 'dots-studio/dots-3-note-preview:free', contextLength: 512000, free: true },
  { id: 'cohere/north-mini-code:free', contextLength: 256000, free: true },
  { id: 'liquid/lfm-2.5-2.6b:free', contextLength: 65536, free: true },
  { id: 'anthropic/claude-sonnet-4.5', contextLength: 200000, free: false },
  { id: 'anthropic/claude-opus-4.1', contextLength: 200000, free: false },
  { id: 'anthropic/claude-haiku-4.5', contextLength: 200000, free: false },
  { id: 'openai/gpt-4.1', contextLength: 1000000, free: false },
  { id: 'google/gemini-2.5-pro', contextLength: 1000000, free: false },
];

const isFreeId = (id) => /:free$/.test(String(id));

function optionLabel(model) {
  const ctx = model.contextLength ? ` · ${Math.round(model.contextLength / 1000)}k` : '';
  return `${model.id}${ctx}`;
}

export function openSettings(settings, onSaved) {
  openModal((close) => {
    const keyInput = el('input', {
      type: 'password',
      placeholder: settings.hasApiKey ? `Saved (${settings.apiKeyHint})` : 'sk-or-v1-…',
      autocomplete: 'off',
    });

    const modelSelect = el('select');
    const freeOnly = el('input', { type: 'checkbox' });
    freeOnly.checked = isFreeId(settings.model);
    let catalogue = FALLBACK_MODELS;

    /** Rebuild the dropdown: Free group first, then Paid; keep the current pick selectable. */
    function fillModels(current) {
      modelSelect.replaceChildren();
      const visible = catalogue.filter((m) => !freeOnly.checked || m.free);
      const groups = [
        ['Free', visible.filter((m) => m.free)],
        ['Paid', visible.filter((m) => !m.free)],
      ];
      for (const [label, models] of groups) {
        if (models.length === 0) continue;
        const group = el('optgroup', { label: `${label} (${models.length})` });
        for (const model of models) {
          group.append(
            el('option', { value: model.id, text: optionLabel(model), selected: model.id === current })
          );
        }
        modelSelect.append(group);
      }
      if (!visible.some((m) => m.id === current) && current) {
        modelSelect.append(el('option', { value: current, text: `${current} (current)`, selected: true }));
      }
    }
    fillModels(settings.model);
    freeOnly.addEventListener('change', () => fillModels(modelSelect.value));

    const status = el('span', { class: 'hint', style: 'margin-left:8px;' });

    async function loadCatalogue({ quiet = false } = {}) {
      status.textContent = 'Loading live catalogue…';
      try {
        const models = await window.api.listModels();
        catalogue = models;
        fillModels(modelSelect.value);
        const freeCount = models.filter((m) => m.free).length;
        status.textContent = `${models.length} models on OpenRouter · ${freeCount} free`;
        if (!quiet) toast(`Loaded ${models.length} models (${freeCount} free)`);
      } catch (err) {
        status.textContent = 'Live catalogue unavailable — showing the built-in list.';
        if (!quiet) toast(err.message, 'error', 6000);
      }
    }

    const refreshModels = el('button', {
      class: 'link-btn',
      text: 'Reload models',
      onclick: (event) => {
        event.preventDefault();
        loadCatalogue();
      },
    });

    // The catalogue is public, so fetch it as soon as Settings opens.
    loadCatalogue({ quiet: true });

    const autoCheckbox = el('input', { type: 'checkbox' });
    autoCheckbox.checked = Boolean(settings.autoOverview);

    const studyCheckbox = el('input', { type: 'checkbox' });
    studyCheckbox.checked = Boolean(settings.autoStudy);

    const studyCapInput = el('input', { type: 'text', value: String(settings.autoStudyMaxPages ?? 60) });
    const cardCapInput = el('select');
    for (const count of CARD_CHOICES) {
      cardCapInput.append(
        el('option', {
          value: String(count),
          text: labelForCards(count),
          selected: count === resolveCards({ fallback: settings.autoStudyMaxCards }),
        })
      );
    }

    const contextInput = el('input', { type: 'text', value: String(settings.maxContextChars) });

    const thinkingSelect = el('select');
    for (const [value, text] of [
      ['none', 'Off — recommended'],
      ['low', 'Low'],
      ['medium', 'Medium'],
      ['high', 'High'],
      ['default', "The model's own default"],
    ]) {
      thinkingSelect.append(
        el('option', { value, text, selected: (settings.reasoningEffort ?? 'none') === value })
      );
    }

    const save = async () => {
      const patch = {
        model: modelSelect.value,
        autoOverview: autoCheckbox.checked,
        autoStudy: studyCheckbox.checked,
        autoStudyMaxPages: Math.max(1, Number(studyCapInput.value) || 60),
        autoStudyMaxCards: resolveCards({ fallback: cardCapInput.value }),
        maxContextChars: Math.max(4000, Number(contextInput.value) || 120000),
        reasoningEffort: thinkingSelect.value,
      };
      if (keyInput.value.trim()) patch.apiKey = keyInput.value.trim();
      try {
        const next = await window.api.setSettings(patch);
        onSaved?.(next);
        toast('Settings saved');
        close();
      } catch (err) {
        toast(err.message, 'error', 6000);
      }
    };

    return el(
      'div',
      {},
      el('h2', { text: 'Settings' }),
      el('p', {
        class: 'sub',
        text: 'Summaries, explanations and drafted card backs go through OpenRouter with your own key, so any model on openrouter.ai works.',
      }),

      el(
        'div',
        { class: 'field' },
        el('label', { text: 'OpenRouter API key' }),
        keyInput,
        el('div', {
          class: 'hint',
          text:
            settings.keyStorage === 'encrypted'
              ? 'Stored encrypted in your macOS Keychain. Leave blank to keep the saved key.'
              : settings.keyStorage === 'plaintext'
                ? 'Stored in this app’s settings file; OS encryption was unavailable.'
                : 'Create one at openrouter.ai/keys. It never leaves your machine except in calls to OpenRouter.',
        })
      ),

      el(
        'div',
        { class: 'field' },
        el('label', { text: 'Model' }),
        modelSelect,
        el(
          'div',
          { class: 'checkbox-row', style: 'margin-top:8px;align-items:center;' },
          freeOnly,
          el('span', { style: 'font-size:12px;', text: 'Show free models only' })
        ),
        el('div', { class: 'hint' }, refreshModels, status),
        el('div', {
          class: 'hint',
          text: 'Free models cost nothing but are rate-limited and can be slower; pick a paid one if summaries start failing with 429s.',
        })
      ),

      el(
        'div',
        { class: 'field' },
        el(
          'div',
          { class: 'checkbox-row' },
          autoCheckbox,
          el(
            'div',
            {},
            el('label', { text: 'Summarize automatically when a document opens' }),
            el('div', {
              class: 'hint',
              text: 'Section summaries always stay on demand. Summaries are cached in the document’s annotations file, so each document is only summarized once.',
            })
          )
        )
      ),

      el(
        'div',
        { class: 'field' },
        el(
          'div',
          { class: 'checkbox-row' },
          studyCheckbox,
          el(
            'div',
            {},
            el('label', { text: 'Auto-study pages as you read' }),
            el('div', {
              class: 'hint',
              text:
                'Each page (or section) is sent to the model once. Vocabulary — people, events, documents and key terms — is highlighted blue and becomes a card with the name on the front; key facts are highlighted yellow and become question-and-answer cards, one fact per card, linked to the sentence they came from. Opening a document queues every unstudied page, with the page you are reading first.',
            })
          )
        ),
        el(
          'div',
          { style: 'margin-top:10px;' },
          el('label', { text: 'Study at most this many pages per document' }),
          studyCapInput,
          el('div', {
            class: 'hint',
            text: 'One request per page, so this is the ceiling on what opening a long book will spend. “Study the rest” picks up where it left off.',
          })
        ),
        el(
          'div',
          { style: 'margin-top:10px;' },
          el('label', { text: 'Question cards per page, at most' }),
          cardCapInput,
          el('div', {
            class: 'hint',
            text: 'The default for every reading. Cards ask why and how, on what a page most wants you to understand; the vocabulary (people, events, documents, terms) carries the rest and has no cap. Any single reading can override this from its Notes tab. “No cards” still highlights the key claims.',
          })
        )
      ),

      el(
        'div',
        { class: 'field' },
        el('label', { text: 'Model thinking' }),
        thinkingSelect,
        el('div', {
          class: 'hint',
          text:
            'On OpenRouter, a thinking model\u2019s reasoning and its answer share one output budget — so a reasoning model can spend the whole budget deliberating and return nothing. Off keeps the budget for the answer, which is what the study and summary passes need. Models without a thinking step ignore this.',
        })
      ),

      el(
        'div',
        { class: 'field' },
        el('label', { text: 'Maximum characters sent per request' }),
        contextInput,
        el('div', {
          class: 'hint',
          text: 'Longer documents are trimmed from the middle. Lower this to reduce token cost.',
        })
      ),

      el(
        'div',
        { class: 'modal-actions' },
        el('button', { class: 'btn', text: 'Cancel', onclick: close }),
        el('button', { class: 'btn btn-primary', text: 'Save', onclick: save })
      )
    );
  });
}
