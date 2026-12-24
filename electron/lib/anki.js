import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { zipSync } from 'fflate';
import initSqlJs from 'sql.js';

const require = createRequire(import.meta.url);

/* ------------------------------------------------------------------ */
/* Anki collection schema (schema version 11 / legacy .apkg)           */
/* ------------------------------------------------------------------ */

const SCHEMA = `
CREATE TABLE col (
  id integer primary key, crt integer not null, mod integer not null,
  scm integer not null, ver integer not null, dty integer not null,
  usn integer not null, ls integer not null, conf text not null,
  models text not null, decks text not null, dconf text not null, tags text not null
);
CREATE TABLE notes (
  id integer primary key, guid text not null, mid integer not null,
  mod integer not null, usn integer not null, tags text not null,
  flds text not null, sfld integer not null, csum integer not null,
  flags integer not null, data text not null
);
CREATE TABLE cards (
  id integer primary key, nid integer not null, did integer not null,
  ord integer not null, mod integer not null, usn integer not null,
  type integer not null, queue integer not null, due integer not null,
  ivl integer not null, factor integer not null, reps integer not null,
  lapses integer not null, left integer not null, odue integer not null,
  odid integer not null, flags integer not null, data text not null
);
CREATE TABLE revlog (
  id integer primary key, cid integer not null, usn integer not null,
  ease integer not null, ivl integer not null, lastIvl integer not null,
  factor integer not null, time integer not null, type integer not null
);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`;

const DEFAULT_DECK_CONF = {
  1: {
    id: 1,
    name: 'Default',
    mod: 0,
    usn: 0,
    maxTaken: 60,
    autoplay: true,
    timer: 0,
    replayq: true,
    new: { bury: true, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], order: 1, perDay: 20 },
    rev: {
      bury: true,
      ease4: 1.3,
      fuzz: 0.05,
      ivlFct: 1,
      maxIvl: 36500,
      minSpace: 1,
      perDay: 200,
      hardFactor: 1.2,
    },
    lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 },
    dyn: 0,
  },
};

const CARD_CSS = `.card {
  font-family: -apple-system, Georgia, serif;
  font-size: 20px;
  text-align: left;
  color: #1c1b19;
  background-color: #fbfaf7;
  padding: 16px 20px;
  line-height: 1.5;
}
.source {
  margin-top: 18px;
  font-size: 13px;
  color: #7a756c;
  font-style: italic;
}
hr#answer { border: none; border-top: 1px solid #ddd8cf; margin: 18px 0; }`;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const B91 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!#$%&()*+,-./:;<=>?@[]^_`{|}~';

/** Anki note GUIDs are short random base91 strings; uniqueness is all that matters. */
function guid() {
  let out = '';
  const bytes = crypto.randomBytes(10);
  for (const byte of bytes) out += B91[byte % B91.length];
  return out;
}

/** Anki's field checksum: first 8 hex digits of the sha1 of the sort field. */
export function fieldChecksum(text) {
  const sha = crypto.createHash('sha1').update(text, 'utf8').digest('hex');
  return parseInt(sha.slice(0, 8), 16);
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Plain text -> Anki field HTML, preserving the user's line breaks. */
export function toField(text) {
  return escapeHtml(text).replace(/\r\n|\r|\n/g, '<br>');
}

export function stripHtml(html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/** Anki tags are whitespace-delimited, so a tag can never contain a space. */
export function normalizeTag(tag) {
  return String(tag ?? '')
    .trim()
    .replace(/["\s]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** "::" means subdeck in Anki, so it must not leak in from a filename. */
export function sanitizeDeckName(name) {
  const cleaned = String(name ?? 'Marginalia')
    .replace(/::/g, '-')
    .replace(/[\u0000-\u001f]/g, '')
    .trim();
  return cleaned || 'Marginalia';
}

async function loadSql() {
  const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
  const wasmBinary = fs.readFileSync(wasmPath);
  return initSqlJs({ wasmBinary });
}

/* ------------------------------------------------------------------ */
/* main entry                                                          */
/* ------------------------------------------------------------------ */

/**
 * Build an Anki .apkg from flashcards.
 *
 * @param {object}   opts
 * @param {string}   opts.outPath    where to write the .apkg
 * @param {string}   opts.deckName   deck name (usually the document title)
 * @param {Array}    opts.cards      [{ front, back, tags?, source? }]
 * @param {string[]} opts.extraTags  tags applied to every card
 */
export async function buildApkg({ outPath, deckName, cards, extraTags = [] }) {
  if (!Array.isArray(cards) || cards.length === 0) {
    throw new Error('Nothing to export: this document has no flashcards yet.');
  }

  const SQL = await loadSql();
  const db = new SQL.Database();
  db.run(SCHEMA);

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const deck = sanitizeDeckName(deckName);

  // Anki's day cutoff is derived from `crt`; midnight today keeps scheduling sane.
  const crt = Math.floor(new Date(new Date().setHours(0, 0, 0, 0)).getTime() / 1000);

  const modelId = nowMs;
  const deckId = nowMs + 1;

  const models = {
    [modelId]: {
      id: modelId,
      name: 'Marginalia Basic',
      type: 0,
      mod: nowSec,
      usn: -1,
      sortf: 0,
      did: deckId,
      tmpls: [
        {
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}}',
          afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}\n\n<div class="source">{{Source}}</div>',
          did: null,
          bqfmt: '',
          bafmt: '',
        },
      ],
      flds: [
        { name: 'Front', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
        { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
        { name: 'Source', ord: 2, sticky: false, rtl: false, font: 'Arial', size: 14, media: [] },
      ],
      css: CARD_CSS,
      latexPre:
        '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n' +
        '\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n' +
        '\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
      latexPost: '\\end{document}',
      latexsvg: false,
      req: [[0, 'any', [0]]],
      tags: [],
      vers: [],
    },
  };

  const decks = {
    1: {
      id: 1,
      name: 'Default',
      mod: nowSec,
      usn: -1,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: true,
      browserCollapsed: true,
      desc: '',
      dyn: 0,
      conf: 1,
      extendNew: 10,
      extendRev: 50,
    },
    [deckId]: {
      id: deckId,
      name: deck,
      mod: nowSec,
      usn: -1,
      lrnToday: [0, 0],
      revToday: [0, 0],
      newToday: [0, 0],
      timeToday: [0, 0],
      collapsed: false,
      browserCollapsed: false,
      desc: 'Exported from Marginalia',
      dyn: 0,
      conf: 1,
      extendNew: 10,
      extendRev: 50,
    },
  };

  const conf = {
    nextPos: 1,
    estTimes: true,
    activeDecks: [deckId],
    sortType: 'noteFld',
    timeLim: 0,
    sortBackwards: false,
    addToCur: true,
    curDeck: deckId,
    newBury: true,
    newSpread: 0,
    dueCounts: true,
    curModel: String(modelId),
    collapseTime: 1200,
  };

  const allTags = {};

  db.run(
    'INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, ?)',
    [
      crt,
      nowSec,
      nowMs,
      JSON.stringify(conf),
      JSON.stringify(models),
      JSON.stringify(decks),
      JSON.stringify(DEFAULT_DECK_CONF),
      '{}',
    ]
  );

  const noteStmt = db.prepare(
    'INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, "")'
  );
  const cardStmt = db.prepare(
    'INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, "")'
  );

  let idCursor = nowMs;
  let exported = 0;
  const skipped = [];

  cards.forEach((card, index) => {
    const front = String(card.front ?? '').trim();
    const back = String(card.back ?? '').trim();
    if (!front) {
      skipped.push({ index, reason: 'empty front' });
      return;
    }

    const tags = [...extraTags, ...(card.tags ?? [])]
      .map(normalizeTag)
      .filter(Boolean);
    for (const tag of tags) allTags[tag] = -1;
    const tagField = tags.length ? ` ${tags.join(' ')} ` : '';

    const fields = [toField(front), toField(back), toField(card.source ?? '')];
    const noteId = ++idCursor;

    noteStmt.run([
      noteId,
      guid(),
      modelId,
      nowSec,
      tagField,
      fields.join('\u001f'),
      front,
      fieldChecksum(front),
    ]);

    cardStmt.run([++idCursor, noteId, deckId, nowSec, exported]);
    exported += 1;
  });

  noteStmt.free();
  cardStmt.free();

  if (exported === 0) {
    db.close();
    throw new Error('Nothing to export: every card was missing a front.');
  }

  db.run('UPDATE col SET tags = ?', [JSON.stringify(allTags)]);

  const collection = Buffer.from(db.export());
  db.close();

  // fflate replaced adm-zip (which carries an unfixed high-severity DoS
  // advisory for its extraction path; this app only ever writes zips, but
  // a maintained writer removes the alert entirely).
  const zipBytes = zipSync({
    'collection.anki2': collection,
    media: new TextEncoder().encode('{}'),
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, zipBytes);

  return { path: outPath, deck, exported, skipped };
}
