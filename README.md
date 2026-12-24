# Marginalia

A desktop reading app for PDFs, web pages, and Word documents. Highlight, annotate, ask
questions about what you're reading, and turn highlights into Anki flashcards. Group a course's
readings into a folder to study across all of them at once — pooled notes, one consolidated deck,
quizzes over the readings you choose. Everything you
add is saved as plain JSON in a per-document folder inside the app's library; originals are never modified.

## Running it

Requires Node 22+ and macOS (it will run on Linux/Windows too, but only macOS is tested).

```bash
npm install
npm start
```

`npm start` builds the renderer bundle and launches Electron. For iterating on the UI, run
`npm run dev` in one terminal (esbuild in watch mode) and `npx electron .` in another.

To produce a distributable `.dmg`:

```bash
npm run dist
```

## First run

Open **Settings** (`⌘,`) and paste an [OpenRouter](https://openrouter.ai/keys) API key.
Summaries, explanations, and drafted card backs go through OpenRouter's OpenAI-compatible
endpoint directly from your machine with that key, so any model on openrouter.ai works. Settings
loads the live catalogue and groups it into **Free** and **Paid**; the free-tier models
(OpenRouter's `:free` variants) cost nothing but are rate-limited. A built-in list is used if
the catalogue can't be reached. The key is encrypted with Electron's `safeStorage`, which is backed by the macOS
Keychain. If you'd rather not store it at all, set `OPENROUTER_API_KEY` in the environment
instead.

Everything except the AI features works without a key.

## What leaves your machine

Marginalia is local-first: your documents, annotations, and cards never leave your computer,
and OCR runs entirely on-device. The exceptions are the AI features, and only when you use
them:

- **AI requests go to OpenRouter, under your own key.** When you ask for a summary, an
  explanation, an answer in the Ask tab, study items, or a quiz, the relevant document text
  (the page, section, or excerpts the feature works on) is sent to OpenRouter and to the
  model you picked there. Ask's web fallback additionally runs OpenRouter's web search.
- **The automatic features are off by default.** *Auto-overview* and *Auto-study* would send
  document text as you open and read, spending your key without a click — both are opt-in in
  Settings, and stay off until you turn them on.
- **The model catalogue is fetched from OpenRouter** when Settings loads it (no document
  content, just the request for the list).
- **HTML files can reference remote images.** Opening a saved web page inlines its local
  images; an image still pointing at an `https://` address is not fetched by the renderer
  (the Content-Security-Policy blocks it), so opening a page fires no tracking pixels.

There is no analytics, telemetry, or update check.

## How it works

### Documents

| Format | Handling |
| --- | --- |
| `.pdf` | Rendered with pdf.js. Pages render lazily as you scroll, with a real text layer so text is selectable. **Scanned PDFs** (image-only, no text layer) are OCR'd on the fly — see below. |
| `.html` `.htm` `.xhtml` | Sanitized with DOMPurify, then rendered. Images sitting next to the file are inlined; scripts and event handlers are stripped. |
| `.docx` | Converted to HTML once by mammoth, then cached in the document's library folder. Reopening the same file reuses the identical HTML, so your highlights never drift. |

Legacy `.doc` is not supported — open it in Word and save as `.docx`.

### Scanned PDFs

A page with no text in the PDF is recognized with Tesseract (fully offline — the English model
ships with the app) the first time it scrolls into view. The recognized lines are laid over the
page image as an invisible text layer with the same geometry contract pdf.js uses, so
selection, highlighting, anchoring, flashcards and summaries all work exactly as they do on a
born-digital PDF. Each page is only ever recognized once: results are cached in the document's library folder
under `cache/ocr/`, so reopening is instant.

Recognition takes a few seconds per page; a status pill at the bottom of the viewer shows
progress, and each scanned page is labelled `scanned · text recognized`. Generating the overview
summary of a long scanned document recognizes every page first, so expect that to take a while
the first time.

### Annotations

Select any text to get a toolbar: the three highlight types plus **…** for one of your own, and
**Note**, **Card**, and **Explain**. Number keys `1`–`4` apply the types directly. A type is a color — see *What a highlight is* below.

Highlights are stored as character offsets **plus** a text-quote selector — the exact text with
about 48 characters of context on each side. On reopening, the app first checks whether the
stored offset still holds the exact text; if not, it scores every occurrence of the quote by how
much of the recorded context it reproduces and picks the best one. This means:

A highlight's **note is written by clicking it**. Click the passage on its card, or the *Add a
note…* line under it, and the caret lands in the note ready to type — there is no button to press
and no Save: what you write is stored as you write it, the way the notes sheet is, and the box
closes when you click away. `Esc` puts back what was there before, for a change you did not mean
to make. The passage itself is never editable: it is what the document says, and the anchor
matches on it.

- Highlights survive a document being re-flowed, re-paginated, or lightly edited.
- Repeated sentences resolve to the *right* occurrence, not the first one.
- Text that was deleted resolves to nothing rather than silently to the wrong place. Those
  annotations are flagged `not found` in the sidebar instead of being dropped.

Highlights re-anchored by text match rather than exact offset are flagged `approximate`.

No pixel coordinates are ever stored. Rectangles are recomputed from the live DOM, so zooming
and resizing keep highlights on the right words.

**Hovering a highlight dims it** — every line of it, not just the one under the pointer — so it
reads as something you can click. **Clicking it opens a small menu**: the five colors with the
current one ringed, **Create flashcard** (or, when the highlight already has one, **Open its
flashcard** with an *Already a card* hint, so you never make a duplicate by accident), **Add a
note** / **Open note**, and **Delete highlight**. Deleting a highlight that has a card keeps the
card — it just loses its link back to the passage, and the menu says so before you click.
`Esc`, scrolling, or clicking anywhere else closes the menu.

### Notes

Highlights live in the margin of the document; **notes** are the other half — the page you write
*about* a reading rather than on it. The **Notes** button in the header (`⌘⇧N`) opens one: the
sheet takes the right side of the window over from the tabs, the document narrows beside it, and
closing it brings the tabs back. One pane at a time, so the reading column stays wide enough to
actually read in.

The sheet is a single continuous document, not markdown and not one box per page: bold, italic,
underline, headings and lists, typed the way you would type them anywhere else. What it
adds is **where you were**. Each paragraph is quietly attributed to the place in the reading it
was written at — page 12 of a PDF, or, in an HTML or DOCX reading that has no pages, the heading
in view — and the first paragraph of each run prints that label in the left margin. Scroll to a
new page and keep typing: the next paragraph is filed under the new page, without interrupting the
sentence you are in. The label is stored on the paragraph itself, so the margin can never drift
out of step with the text, and the header says where writing lands right now.

A passage gets into the sheet from the **document**, not from the sheet's own toolbar. Select it
in the reading and press **Note** in the selection toolbar: with the sheet open, that button reads
*To notes* and drops the passage in as a quote, where you were last writing, with a line under it
to carry on in. Nothing is painted on the document — a quote in the sheet is a note, not a
highlight. Clicking the quote later scrolls the reading back to that passage and flashes it, using
the same anchoring highlights use, so it survives a zoom change and a reflow. Deleting the quote
from the sheet drops its stored anchor with it.

With the sheet **closed**, Note does what it always did: highlights the passage as a *key point*
and puts the caret in its margin note on the Highlights tab. One button, and it says which of the
two it will do before you press it.

Everything autosaves as you type, into the reading's own `annotations.json`. A sheet written
before this feature became one continuous document is folded into one on open, each old page
section becoming a run under its page label.

A folder has **a sheet of its own** as well, on its Notes tab: the place for the thinking that
spans readings rather than sitting inside any one of them. Below it, each reading's sheet is
previewed read-only under the same margin labels, with a link through to the reading.

### Known terms

Once a word has a flashcard, every later mention of it is **underlined in green**, and hovering
the underline shows the card — front, back, and which reading it came from. Auto-study highlights
the first mention green and writes the card; from then on the word is explained wherever it recurs,
including in the *next* reading: a term counts as known if it has a card in the open document or
in **any reading that shares a folder with it**. A term defined in this reading gets a solid
underline; one defined elsewhere in the folder gets a dotted underline, and clicking a solid one
jumps to its card.

These markers are an **overlay, never stored**. They are recomputed from the flashcards every
time a page paints, so deleting a card removes its underlines, nothing shows up in Notes, and
nothing feeds a quiz. A mention that is already inside a highlight is left alone — the
green first occurrence stays as it is.

Only fronts that look like terms are searched for: at most six words and sixty characters, so a
card made from a highlighted sentence doesn't try to find itself again. A handful of function
words are excluded so a stray card can't underline every line, and longer terms claim their span
first (*Gibbs free energy* wins over *free energy*). The matching is word-boundary aware and
case-insensitive: *load* never underlines *Workload*.

### Auto-study

With **Auto-study pages as you read** on (Settings, off by default — it spends your key as you read), every page — or every heading
section of an HTML/DOCX document — is sent to the model once as it comes into view. The model
returns the **vocabulary** worth learning, as verbatim spans, and the app anchors each one with
the same engine used for manual highlights: the term is **highlighted green** at its first
occurrence with the definition attached as the highlight's note, and a flashcard is created with
the name on the front and the definition on the back. From then on every later mention of that
word is underlined wherever it recurs (see *Known terms*). Vocabulary is not only technical terms
— see *What counts as vocabulary* below.

That is the whole of it. Auto-study used to do a second thing: pull out each page's key claims,
highlight the sentences they rested on in yellow, and write *why*/*how* question cards about them.
It is gone. Two colors of machine markup left a page harder to read than the reading, and the
question cards were about understanding — the part worth writing yourself, in the notes sheet,
where a passage can be quoted under the page it came from. What a machine is genuinely better at
than a tired reader at midnight is never missing a name, and that is what it now does.

A reading studied under the old behaviour is **swept clean the first time it is opened**: the
yellow fact highlights go, and the question cards that hung off them go with them, since a card
whose sentence is no longer marked has lost the thing that explained where it came from.
Vocabulary is untouched, and so is everything you made yourself — your own highlights, your own
notes, your own cards.

#### Background study

Right-click any PDF in the library and choose **Background study…** to study it without opening
it. A popup asks for the page range — defaulting to the pages not yet studied — and the job runs
in the background, one page at a time, using the same pipeline as auto-study (including OCR for
scanned pages). Jobs queue in the order you start them and are listed on their library row, where
you can also cancel them.

Auto-study always wins: if you open a document and auto-study starts working, a background job
finishes its current page and then pauses, resuming on its own once auto-study goes idle. Opening
a document that has a background job hands its remaining pages straight to auto-study. Queued jobs
survive quitting the app and resume on the next launch.

#### Never twice for the same thing

Auto-study runs page by page, and each page is studied with no memory of the last, so the same
subject comes back wearing a different hat: **Super PAC** on page 4 and **Super PACs** on page 9;
a term already carded two pages ago coming back under a slightly different wording. Each is
defensible on its own page and useless in the deck.

Before anything is written, the candidate is checked against everything the reading already
covers. The check is **cheap by construction** — no embeddings, no second model call, nothing that
scales with the size of the deck:

1. **An exact key on the normalised front**, which folds case, punctuation, leading articles,
   parenthetical glosses and plurals — so *Super PACs* is already *super pac*. (The same key the
   folder-level consolidation uses, so a page and a folder never disagree about what "the same
   card" means.)
2. **An inverted index from anchor to card**, where an anchor is a number or a longer content
   word. A candidate is only ever scored against the handful of cards sharing an uncommon word
   with it — usually none — never against the whole deck.
3. **Token-set containment plus a shared anchor.** Two cards count as the same topic when most of
   the smaller one's content words appear in the larger *and* they share a real anchor. The 2055
   cards score 0.7–0.9 against each other; *"why did Cleveland lose in 1888"* and *"what does the
   Cleveland–Trump parallel suggest"* score well below, and both are kept.

Cheapest of all, the request for each page carries a short list of what earlier pages already
covered, so the model spends the page on something new instead of proposing repeats for the
app to throw away. Whatever still slips through is counted in the page's ledger and in the
run's toast (*"3 already covered"*). Creating a card by hand from a highlight is checked too: if
the deck already has that term, the existing card is opened instead of a second one being made.

#### Staying on the subject

Every page of a textbook carries text that is not the reading, and every chapter reaches outside
its field for an illustration. Both turn into confident, useless cards — **Sage** as a key term in
a political science chapter, **The Big Short** as vocabulary in one on campaign finance.

The model is asked to name the document's **subject** in two to five words and told that
everything it selects must belong to it: never the publisher or imprint, the copyright line, ISBN,
series editors, acknowledgements or permissions; never a film, novel or TV show named only to
illustrate a point, unless the passage actually analyses it.

Underneath that sits a net of pure string checks in `electron/lib/relevance.js`, applied to the
reply: a list of imprints and front-matter headings (*Sage*, *Routledge*, *Oxford University
Press*, *University of … Press*, *ISBN*, *Acknowledgments*, *Further reading*), a definition that
describes its item as the book's apparatus, and —
when the stated subject is not a media one — an item whose own definition calls it a film, novel,
TV series or album. Imprints match as whole names, so a think tank called *Sage Institute for
Policy* survives, and with no subject stated nothing is dropped on the media rule.

#### What counts as vocabulary

Vocabulary is everything with a name the reading expects you to recognize later. Four kinds,
and every item is tagged with its kind (so typing `person` or `event` into the card search finds
every card of that kind, and each card shows a small kind label):

| Kind | What it is | What the back leads with |
| --- | --- | --- |
| **person** | a named individual, or a named group acting as one (a party, a court, a dynasty) | who they were — role, place, era — and the one thing they did that this text leans on |
| **event** | a dated happening: a battle, treaty signing, election, discovery, ruling, law passed | the date first, as precise as the text gives it, then what happened |
| **document** | a named text: a treaty, act, charter, constitution, paper, letter, speech, ruling | who issued it and when, and what it established |
| **term** | a technical term, named concept, doctrine, principle, jargon | the plain-language gist, then the precise statement of it |

The front is always the name **as printed in the text**, which is what lets the app anchor it,
underline it wherever it recurs, and search it. A date on its own is never an item — the event
is, and the date goes on the back. People, events and documents merely mentioned in passing are
left alone; the ones the passage is about or leans on are listed.

The guide ships with two worked examples the model sees on every page — a Magna Carta paragraph
and a DNA paragraph — that between them show all four kinds and the shape of a good back, e.g.

> **King John** *(person)* — King of England (r. 1199–1216), whose conflict with his barons
> forced him to seal Magna Carta in 1215; he had it annulled by the pope within weeks.
>
> **First Barons' War** *(event)* — 1215–1217. The civil war between King John and the rebel
> barons that broke out after the pope annulled Magna Carta.
>
> **Photograph 51** *(document)* — Rosalind Franklin's 1952 X-ray diffraction image of DNA, whose
> X-shaped pattern revealed the helical structure Watson and Crick built their 1953 model on.
>
> **complementary base pairing** *(term)* — The rule that adenine pairs with thymine and guanine
> with cytosine across the two DNA strands, so each strand specifies the other.

The guide and examples are in `electron/lib/prompts/vocab.js`; a test checks that every example
item appears verbatim in its example text (so the app could anchor it), that the examples cover
all four kinds, and that an event's back leads with its date. **Vocabulary has no cap**: the
model is asked for as many items as the page needs — every person, event, document and term the
student would be expected to recognize later, none mentioned merely in passing. (A sanity ceiling
of sixty per page guards against a runaway reply.)

### Model thinking (why a bigger model can make things worse)

On OpenRouter a reasoning model's thinking tokens and its visible answer **share one output
budget**: "the request's `max_tokens` limit applies to reasoning and visible output combined."
A model that deliberates for the whole budget returns `finish_reason: "length"` with empty
content — and you are billed for it. Switching to a *larger* model does not help, because a
larger model may think for longer.

So every request sends `reasoning: { effort: "none" }` by default, keeping the budget for the
answer. The study and summary passes want extraction, not deliberation. **Settings → Model
thinking** changes this (Off / Low / Medium / High / the model's own default); models without a
thinking step ignore it, and a provider that rejects the parameter is retried without it
automatically. If a reply still comes back empty with `finish_reason: "length"`, the request is
retried once with a materially larger budget before anything is reported as a failure.

### Reliability of model calls

Every model call is serialized through one queue with a small gap between requests, so a summary
and a batch of page studies can't rate-limit each other. Each request has a hard timeout
(120 s by default, `requestTimeoutMs` in settings) enforced with an `AbortController`, and is
retried up to three times with exponential backoff on 429s and 5xx responses, honouring
`Retry-After`. Auto-study adds a per-page backstop timeout covering OCR plus the model call, and
stops the run after three consecutive failures rather than grinding through the rest of the
document. A page that fails is left unmarked in the ledger, so **Study document** picks it up
again. OCR is likewise serialized — a Tesseract worker takes one job at a time — with its own
timeout that rebuilds the worker if a page wedges.

### Flashcards

**+ New card** (or `⌘N`) creates a blank card you fill in yourself. Choosing **Card** on a
highlight creates one with the highlighted text as the front. If
you have an API key, a back is drafted automatically; you can edit
either face in place, or rewrite the back yourself. Cards keep a link back to the passage they
came from.

#### A back is read in a few seconds

Every back in the app — the one **Draft back** writes for a card you made, and the one auto-study
writes for each vocabulary term — has the same shape, because they are read the same way: at
midnight, in a stack of forty, with no document at hand.

> **ONE sentence saying what it is: the plain-language gist first, then the precise statement of
> it in the same breath. Then at most one more sentence, and only if there is a fact worth
> carrying — a date, the mechanism, what it contrasts with, who is associated with it.**

Plain first, precise second, so the card is understood before it is parsed, without giving up the
vocabulary an exam would use:

> **federalism** — Two levels of government share power, each with a sphere of its own —
> formally, authority is constitutionally divided between a national government and regional
> units, neither able to abolish the other's. In the US that division dates from 1787.

Never a third sentence, and **forty-five words is the ceiling** — most terms need half of that.
No preamble ("This refers to…"), no hedging, no second way of saying the same thing. The ceiling
is enforced on the way back as well: `isConcise` in `electron/lib/cardtext.js` counts words and
sentences (an abbreviation like *r. 1199–1216* or *cf.* is not a sentence end), and a back that
overruns it earns the same single retry a thin or self-referential one does — told, in as many
words, that it rambled. The request's token ceiling is set to match, because a reply that cannot
fit in it was going to ramble anyway.

A drafted back also has to be **a definition, not a description of the reading**. Asking a model for
"the definition according to this passage" reliably produces backs like *"a concept the reading
introduces in the context of the author's argument"* — true, and useless three weeks later when
the reading isn't in front of you. So the card prompt is deliberately the opposite of the reading
prompt used everywhere else in the app: it is allowed to draw on what is commonly known about the
term in its field, and the surrounding passage is used only to decide **which sense of the term is
meant and which details matter**. A back should state the established meaning plus the concrete
facts, figures, mechanisms or named examples anyone working in that area would treat as ordinary
knowledge.

That is enforced rather than requested. A draft is rejected if it refers to its own source —
"this reading", "the text", "the passage", "the author", "according to", "as used here" — if it
is too thin to teach anything on its own (mostly restating the front, or just a fragment), or if
it rambles past the ceiling above. On rejection the model is asked again, told which of the three
was the problem, and the retry is only kept if it is better on every count than the first attempt.
The phrase list, the substance check and the length check are plain functions in
`electron/lib/cardtext.js`, so they are unit-tested instead of hoped for.

#### What a highlight is — and what color it is

A highlight has **one type**, and the type is the color. There is nothing to remember about what
yellow meant three weeks ago:

| Type | Color | For |
| --- | --- | --- |
| **vocab** | green | a term worth learning — what auto-study marks |
| **key point** | yellow | the claim the passage rests on |
| **quote** | purple | words worth keeping verbatim |
| *your own* | pink | anything you name: *ask in class*, *exam*, *disagree* |

Highlighting is choosing a type: the selection toolbar offers the three, plus a fourth pink
bubble — **…** — for a type of your own. It opens a small picker with the types you have already
named in this reading, one click each, and a box for a new one. Keys `1`–`3` are the three, `4` is
the pink one, and the **Note**, **Card** and **Explain** buttons make a *key point*.
Clicking a highlight offers the same list, plus the types you have named yourself in this reading,
so changing one is a click — and because the type is the color, **the passage repaints**. A
highlight that stops being vocabulary stops being green.

The chip on the Highlights tab shows the type in its own color and opens the same picker; an
untyped highlight shows a quiet **+ type** instead. Removing a type leaves the highlight painted
as it was, so a page never goes colorless underneath you.

One consequence worth knowing: *vocab* is also what auto-study reads to know a term is already
covered, so retyping a vocabulary highlight as something else — or removing its type — lets a
later **Study again** propose that term afresh. That is the point. Auto-study's own record of how
it found the passage is kept either way, and the card it wrote is untouched: a card's label is
separate, and has its own four kinds.

#### Labelling a card#### Labelling a card

Auto-study tags every card it writes with what the term is — *person*, *event*, *document*,
*term* — and that word shows as a small chip on the card. A card you made yourself can carry one
too: the chip is a **button**, and an unlabelled card shows a faint **+ label** in its place.
Clicking it opens a small picker with those four and a box for a word of your own — *case law*,
*formula*, *statute*. Any card can be relabelled or cleared, including one auto-study wrote.

The label is stored as a **tag**, which is why it needs nothing new to be useful: the card search
already searches tags, so typing `statute` finds every card you labelled that way, and the Anki
export already carries tags, so the label travels with the card into Anki (spaces become
underscores there, as Anki requires). A folder's consolidated deck shows it too, and when two
cards merge the merged card keeps the label its sources carried.

Tags that say *where a card came from* — `vocab`, `auto` — are not labels: they are never shown
as a chip and never overwritten, so relabelling an auto-study card changes the label and nothing
else. The rules are pure functions in `src/cardlabel.js` and unit-tested.

The list runs **newest first**, so a card you just made — by hand, from a highlight, or by
auto-study — is at the top where you are already looking, rather than at the end of a deck of
ninety. That is a view, not a reordering: the sidecar keeps its chronological order, so the Anki
export and everything else that reads it are unaffected. Cards written in one go (a study pass
doing a page's terms) keep their order among themselves, so a page's terms stay together.

**Search** (the box at the top of the tab) filters the list as you type. Every word you enter has
to appear somewhere on a card — front, back, page or tags, in any order, ignoring case and
accents — so *contract locke* finds the card whose front is *Social contract* and whose back
mentions Locke.

Results are **ranked, not just filtered**: the card whose front *is* what you typed comes first,
then cards whose front carries every word, then cards that match somewhere else — a back, a
source, a tag. Typing *marbury v. madison* puts that card at the top rather than three rows below
another card that happens to mention the case. Nothing is dropped by the ranking: a card that
only mentions your words is still in the list, just below the card they name. Cards of equal rank
keep the list's own order (newest first). Matches are marked on the cards, the count reads *n of m match*, and `Esc` clears
it. The same box sits on a folder's Flashcards tab, where it searches the consolidated deck, or
every reading's own cards until one has been built.

**Export cards** writes a real Anki `.apkg`: a SQLite collection zipped with a `media` manifest,
using a three-field note type (Front / Back / Source) and a deck named after the document. Cards
import as new, with a `marginalia` tag plus any tags you added.

### Quizzes

The **Quiz** tab builds a multiple-choice quiz from your Notes — every highlight and note in the
document, whether auto-study made it or you did.

Pick how many questions you want. The count is bounded by coverage, because **no annotated part
of the reading is ever left out**: the floor is one question per annotated unit (a PDF page, or a
heading section elsewhere), and the ceiling is what your notes can support, roughly one question
per note. Ask for fewer than the floor and it is raised, with the reason shown; ask for more than
the ceiling and it is lowered. The setup screen shows the exact allocation before you commit —
each part, its note count, and how many questions it will contribute.

Coverage is structural, not hoped for: **one request per unit**, each asked for that unit's share.
Asking a single prompt to cover twelve pages reliably skews to the first two, the same failure
the summary had. Extra questions beyond the floor go to the note-richest units by largest
remainder. A unit whose generation fails is listed in the quiz's `missed` and shows `0` in its
coverage row, rather than quietly vanishing.

Questions are interleaved so consecutive ones come from different parts of the reading, and each
question's choices are shuffled — models put the correct answer first far too often to leave the
order alone. A question with duplicate choices, or whose stated answer isn't among its choices,
is dropped rather than shown: a quiz with two right answers is worse than a shorter quiz.

Take it one question at a time; the results screen scores it, breaks the score down **by part of
the reading** so you can see where you're weak, and shows every question with the correct answer,
an explanation, and a link back to the notes it came from. Quizzes and every attempt are saved in
the sidecar, so you can retake them and compare.

### Folders

A **folder** collects the readings for one class, so you can study across them instead of one
document at a time. Create one from the library, drop readings into it, and it gets four tabs of
its own: **Readings**, **Notes**, **Flashcards** and **Quiz**.

A folder is a **named set of reading ids — it owns no files and moves nothing on disk**. That is
the whole design, and it buys three things: a reading can sit in several folders at once (a paper
assigned in two courses), deleting a folder never touches a reading, and every folder view reads
the readings' own sidecars rather than keeping a second copy that could drift. If you delete a
reading from the library, it simply stops appearing in the folders that listed it.

**Notes** pools every highlight and note from every reading in the folder, grouped under the
reading and part they came from, so a term you met in week two and again in week nine sits in one
list. Clicking a note opens that reading at that passage.

**Flashcards** lists every reading's cards, grouped by reading and searchable, and adds
**Consolidate flashcards** — see below. Once a deck has been built, the tab shows the deck.

**Quiz** works like the document quiz, except you first **choose which readings to draw from** —
checkboxes, so you can quiz the two chapters that are actually on the midterm. Coverage is
guaranteed the same way, one request per unit, but the floor is different: across a folder, one
question per *unit* would force an 80-question quiz out of four twenty-page readings, so the
default floor is **one question per selected reading**, with each reading's share spread over its
note-richest parts. **Cover every part** puts the strict floor back and tells you the resulting
count before you commit. Folder quizzes and their attempts are saved with the folder, not in any
reading's sidecar.

#### Consolidating flashcards

By the end of a course you have the same term defined four times, slightly differently, because
four readings each introduced it. **Consolidate flashcards** builds a single folder deck with no
overlapping cards: where cards overlap, their backs are summarized and simplified into one card.

It is **non-destructive**. Each reading keeps its own cards exactly as they were; the consolidated
deck is a separate artifact you can rebuild, or delete, at any time. Nothing you wrote can be lost
by pressing the button, and every card in the deck records which cards it came from and from which
reading, so you can always see what was folded together.

Overlap is found in two stages, because a class folder can hold hundreds of cards and sending them
all to a model in one prompt is both expensive and worse:

1. **Locally, for free.** Fronts are normalized — case, punctuation, accents, leading articles,
   parenthetical glosses (`gross domestic product (GDP)`), and simple plurals including the
   academic irregulars that actually turn up (`criteria` → `criterion`, `analyses` → `analysis`,
   `indices` → `index`). Anything that matches after that is certainly the same card.
2. **Then the model, batched, on the leftovers only** — the cards no local rule could pair — to
   catch duplicates worded differently (*"Separation of powers"* and *"Division of governmental
   authority"*).

Merging is just as frugal: a group is only sent to be rewritten when its backs **actually differ**.
If every other back is already contained in the longest one, the group merges locally for nothing —
shortest front, fullest back. A rewrite that fails falls back to that same local merge, so a bad
model reply costs you a slightly clumsier card rather than a broken deck. Before anything is spent,
the screen tells you how many cards will be compared, how many groups will be rewritten, and how
many requests that is.

The whole planning half is pure and unit-tested (`src/consolidate.js`), including that it never
mutates the cards it was handed.

### Summaries and questions

If **Auto-overview** is on in Settings (off by default), an overview summary is generated
automatically when a document opens and cached in the sidecar file, so each document is only
ever summarized once. It gives a paragraph of orientation, key points, and key terms.

Documents longer than ~14 000 characters are summarized **map-reduce**: the app digests
contiguous chunks (page ranges for a PDF, runs of heading sections otherwise), then writes the
overview from those digests. A single prompt holding twenty pages gets skimmed — small models in
particular lean on whatever came first — so this is what makes the summary reflect the last page
as much as the first. The footer under the summary records how many excerpts it drew on and the
page range they covered. Chunk count is capped so a 300-page book costs a dozen requests, not
seventy-five.

Sections are detected from the PDF outline, or from `h1`–`h3` headings in HTML and DOCX, and
fall back to page or length-based chunks. Section summaries are always on demand — click a
section, then **Summarize this section**.

**Explain** on a highlight opens a passage-scoped conversation grounded in the text around it.
The **Ask** tab also takes questions about the document as a whole. Conversations are saved to
the sidecar so they're still there next time.

### Where your data lives

Opening a file **copies it into the library** and works on the copy. Your original is read once
at import and never touched again — no sidecar files appear beside it. Running from source, the
library is `library/` inside the project folder (a packaged build uses the app's data directory).
Each document gets its own self-contained folder:

```
library/
  chapter-5-3fa9c1d2/
    Chapter 5.pdf          ← copy of the original
    annotations.json       ← highlights, notes sheet, cards, summaries, conversations
    meta.json              ← where it came from, when it was imported / last opened
    cache/                 ← DOCX→HTML render, OCR results (safe to delete; rebuilt on demand)
```

Folders live alongside the readings, in files whose names start with an underscore — a reading id
is always a slug plus a hash, so it can never collide with them:

```
library/
  _folders.json                    ← the index: id, name, and the reading ids in each folder
  _folders/pol-theory-210-k3n9x/
    deck.json                      ← the consolidated flashcard deck (rebuildable)
    quizzes.json                   ← folder quizzes and their attempts
    notes.json                     ← the folder's own notes sheet
```

Deleting a folder removes only its own directory and its line in the index. The readings, their
annotations and their cards are untouched, which is why the grouping is stored as ids rather than
by moving files.

The folder name is the file's name plus the first eight characters of its content hash, so
importing the same bytes twice reuses the existing entry, and two different files with the same
name never collide. A legacy `<file>.annotations.json` sitting beside an original (from earlier
versions of this app) is carried into the library on import.

`annotations.json` looks like this:

```jsonc
{
  "version": 1,
  "document": { "name": "Chapter 5.pdf", "contentHash": "…", "docType": "pdf" },
  "summary": { "overview": { … }, "sections": [ … ] },
  "annotations": [ { "id": "hl_…", "scope": "page:3", "selector": { … }, "color": "green", "note": "…" } ],
  "flashcards": [ { "id": "fc_…", "front": "…", "back": "…", "annotationId": "hl_…" } ],
  "conversations": [ … ]
}
```

Writes are atomic, so an interrupted save leaves the previous file intact rather than a
truncated one. If the file is ever corrupted, it's moved aside as `.corrupt-<timestamp>` and a
fresh one is started rather than failing to open the document.

The library screen lists every imported document with its highlight and card counts. **Show
files** reveals an entry's folder in Finder; **Remove** deletes the library copy and everything
in its folder (never the original). The whole `library/` folder is portable — copy or sync it
and every document, annotation and card goes with it.

App-level state (API key, model) lives in Electron's `userData` directory.

### The width of the panel

The divider between the document and the panel on its right can be **dragged** to any width you
like, from 280px to 720px. Double-click it to go back to the default, or focus it and use the
arrow keys — left widens, right narrows — for the same thing without a mouse.

One width serves **both** panels: the tabs and the notes sheet. That is deliberate, so the
document column does not jump sideways when you open or close notes. The width is saved with your
settings and restored on the next launch, written once when you let go rather than on every pixel
of the drag. A window too narrow for the stored width gives the reading column its room back —
the panel never takes more than 60% of what is on screen — without forgetting what you asked for,
so it returns at full width on a larger screen.

## Keyboard shortcuts

| | |
| --- | --- |
| `⌘O` | Open a document |
| `⌘N` | New blank flashcard |
| `⌘⇧N` | Notes sheet for this reading |
| `←` / `→` | Widen / narrow the panel (with the divider focused) |
| `⌘,` | Settings |
| `⌘+` / `⌘-` | Zoom |
| `1`–`3` | Highlight the selection as vocab / key point / quote |
| `4` | Highlight it as a type of your own |
| `Esc` | Dismiss the selection toolbar |
| `⌘↵` | Commit a card edit |

## Tests

```bash
npm test          # 171 unit tests: OpenRouter transport (timeouts, retries, reasoning budget),
                  # quiz allocation and validation, folder quiz coverage, flashcard consolidation,
                  # card-back self-reference checks, the Anki card prompt and its card validator,
                  # the vocabulary guide (people, events, documents, terms) and its examples,
                  # per-reading card-count resolution, duplicate detection (keys, anchors,
                  # containment) and subject relevance,
                  # folder CRUD and aggregation, known-term index and placement, card search,
                  # anchoring, phrase location, chunk planning, study JSON, Anki export, library,
                  # sidecar, conversion
npm run test:browser   # drives the real viewer in headless Chromium
npm run test:electron   # boots the real Electron app headlessly (xvfb on Linux) via
                        # Playwright's Electron support: asserts the renderer starts
                        # error-free, then walks the Background study… context-menu flow
                        # on a fixture PDF — range dialog defaults, Cancel queues
                        # nothing, Start queues the job, and a rejected API key
                        # surfaces the breaker failure on the library row
```

The browser harness renders an actual PDF (and a rasterized, text-free copy of it, to exercise OCR), checks the pdf.js text layer is scaled correctly,
anchors a phrase, paints the highlight, and asserts the painted rectangle overlaps the glyphs it
belongs to — before and after a zoom change. It does the same for HTML, including that repeated
text resolves to the correct occurrence and that injected `<script>` and `onerror` handlers do
not execute. It also runs auto-study end to end against a canned model reply — checking the green
vocabulary highlights land on the printed glyphs, that a term the model invented is dropped, that
auto-study marks nothing but vocabulary and writes nothing but vocabulary cards, that a term
already in the deck is not highlighted or carded a second time while a genuinely new one still
gets through, that the request carries the already-covered list, that
the publisher and a film named in passing never reach the page, and
that a quiz covers every annotated unit even when fewer questions were asked for, distributes
extras to the note-richest units, interleaves across units, scores per unit, and reports a unit
whose generation failed; that a re-run creates no duplicates; that per-page retry removes the auto items while leaving
the reader's own highlight and card intact, and that the button is laid out above the page,
labelled from the ledger, and wired to the retry action — plus two failure drills: a request that never answers must
time out and let the queue continue, repeated failures must trip the circuit breaker, an
abandoned request must not write into the page after the fact, a successful retry must clear the
failure, and a timeout arriving for an already-studied page must not mark it failed. Three
more guard responsiveness: twenty repaint requests must cost one paint and no rescan, a hidden
window must paint nothing and keep the work for its return, and a repaint with a 120-card deck
must stay inside a frame.

It also exercises the folder flows in the real bundle: that consolidation collapses overlapping
cards without mutating the input, that a contained back merges for free while differing backs go
to the model, that the model is asked once and only about the leftovers, and that every merged
card still traces back to all the cards it absorbed; that a folder quiz plans only the readings
you selected, drops a reading with no notes rather than failing, raises the count under **Cover
every part**, namespaces unit keys per reading so two readings can't collide, and reports coverage
per reading; and that a folder quiz renders, scores and breaks down by reading through the same
runner the document quiz uses.

The HTML pass also covers the interactions: that a known term is underlined at its later mention
and not at the highlighted one, that a term from another reading in the folder is marked
distinguishably, that the hover tooltip shows the card back and its source, that the click menu offers the palette with the current color
ringed and says *Already a card* rather than offering a duplicate, that a color change repaints,
that deleting a highlight keeps its card and frees the mention to be underlined, and that
deleting the card removes its underlines. Hover and click are then driven with a **real pointer**
from Playwright — moving over a highlight dims it and switches the cursor, clicking opens the
menu, dragging to select text across it does not, hovering a term shows its tooltip — on the HTML
document and through the pdf.js text layer alike. That matters because the text sits *above* the
highlight layer (it must, to stay selectable), so highlights are found by hit-testing through the
stack rather than by pointer events on the nodes; synthetic events on the nodes would pass while
the real thing failed, which is exactly the bug this caught. It types into the flashcard search and checks the list
filters live, keeps focus, marks matches, ignores accents, and saves plain text when a marked
card is edited. Screenshots land in `build/harness-pdf.png`, `build/harness-html.png` and
`build/harness-html-menu.png` (the menu and a term tooltip open).

## Staying responsive

Three things used to lock the window up, and all three had the same shape: work proportional to
the whole document being done synchronously, over and over, for changes nobody could see.

**A studied page emits a dozen times.** Each vocabulary item and each card is a separate store
event, and each one rebuilt the known-term index, repainted *every page ever rendered*, and
re-rendered the sidebar. A 20-page document with a 150-card deck meant several seconds of
scanning per page studied. Now a burst of events collapses into **one animation frame**: the term
index is rebuilt at most once, the paint happens once, the sidebar renders once.

**Painting is lazy and bounded.** A repaint request marks scopes *dirty* rather than painting
them. When the frame runs, only scopes **within a viewport's margin of the screen** are painted;
the rest stay dirty until they scroll in. Repaint cost is proportional to what you can see, not to
how long you have been reading.

**Nothing is painted that cannot be seen.** Minimising the window (or switching Space, or being
fully occluded) collapses the viewer to a zero-sized box and fires a resize for every page at
once. Both the `visibilitychange` state and a zero-height container now short-circuit the frame:
the work stays queued and is done once, when the window comes back.

**Nothing waits only for an animation frame.** A minimised window is given no frames, and the
frame requested on the way out is never delivered — so a scheduler that waits for it, and refuses
to schedule another while one is "pending", latches shut. That is what made the app unresponsive
after a minimise during auto-study: painting stopped, the sidebar stopped redrawing, clicks
landed on a screen that never updated, and pdf.js — whose own render loop runs on animation
frames — stalled mid-page. Every request now arms a timer alongside the frame and takes whichever
arrives first; coming back from minimised drops what was queued and does the work immediately;
and the window is created with `backgroundThrottling: false`, because an app that studies in the
background should not have its clocks stopped.

**Work already done is not done again.** Recognising a scanned page means rasterising it at OCR
resolution and encoding a megabyte of PNG — on the renderer's main thread — then sending it to the
main process. The cache lived on the far side of that: the renderer did all the work, and only
then was told the answer had been on disk all along. Auto-study asks *every* page in the document
for its text, so a study run over an already-recognised chapter paid that toll thirty-four times.
Measured on a real 34-page scanned chapter, three pages cost **728 ms with 74 ms stalls**; asking
the cache first costs **126 ms with 21 ms stalls** — about eight seconds of pure waste removed
from a single sweep, and the hitches that made the app feel frozen with it. When a page does need
recognising, the PNG is now encoded asynchronously (`toBlob`) and sent as bytes rather than a
base64 data URL, which keeps another ~90 ms per page off the main thread and a third off the
payload.

Alongside those:

- The term scan for a page is **cached** against the identity of the term list and the page's
  text, so a resize — or another card being added elsewhere — repaints from the cached scan
  instead of re-scanning. Phrase patterns are compiled once and reused across pages.
- **Card search is debounced** (140 ms, or `Enter` to search at once) and the list renders in
  bounded pages with a **Show more**, so typing into a 400-card deck no longer rebuilds 400
  contenteditable rows per keystroke.
- The OCR cache is written asynchronously and atomically, like the sidecar.
- **Saving the sidecar is asynchronous and queued.** It used to be a synchronous write in the
  main process, on a file that grows with every card, every few hundred milliseconds during a
  study run — which stalls the whole window. Writes to one file queue behind each other, so two
  saves can never interleave, and the atomic temp-and-rename guarantee is unchanged.

The highlighter keeps counters (`stats()`: paints, scans, skipped-hidden, skipped-offscreen) so a
future "why is this slow?" has an answer rather than a guess; the browser harness asserts on them
directly — twenty changes must cost one paint, a hidden window must cost none, and an animation
frame that is requested but never delivered must not strand the work or block the next change. The
scanned-document run additionally asserts that a page recognised once is answered from the cache
and never rasterised for recognition again.

Because painting is now driven by the viewer telling the highlighter a page is ready, the harness
also paints a page through **that path and nothing else**, and checks that the highlighter exposes
every method the app calls on it. Both exist because a highlighter that defined `invalidate` but
never exported it passed every other check — each of those calls `paintScope` or `flush` by hand —
while a reader opening a scanned chapter saw no highlights at all. A listener that throws can no
longer take the rest of the page render down with it either.

## Architecture

```
electron/
  main.js          window, custom app:// scheme, IPC surface
  preload.cjs      the only bridge into the renderer
  lib/
    docs.js        format detection, DOCX→HTML, image inlining
    library.js     import copies, per-document folders, listing, removal
    folders.js     class folders: the id index, aggregation, consolidated deck, folder quizzes
    cardtext.js    card-back checks: self-reference phrases, substance
    sidecar.js     read/write/migrate annotations.json
    settings.js    settings, encrypted API key, recents, cache paths
    openrouter.js  transport: timeouts, retries, pacing, reasoning-budget recovery
    ai.js          prompts and settings glue over openrouter.js
    studyjson.js   tolerant JSON extraction for the study pass
    relevance.js   dropping the publisher, the front matter and off-subject illustrations
    prompts/study.js the auto-study prompt: vocabulary only, with its rules
    prompts/vocab.js what counts as vocabulary (person, event, document, term), with examples
    quizjson.js    quiz parsing, answer validation, choice shuffling
    groupjson.js   tolerant parsing of overlap groups and merged cards
    anki.js        .apkg builder (SQLite collection + zip)
    ocr.js         Tesseract OCR for scanned pages, cached per page
src/
  anchor/text.js   the anchoring engine — quote matching, DOM index, rect math
  viewer/pdf.js    pdf.js integration, lazy pages, outline sections, OCR text layer
  viewer/html.js   sanitized HTML rendering, heading sections
  highlights.js    paints annotations and the term overlay; batches, caches and defers the work
  terms.js         which card fronts count as terms, and where they recur on a page
  cardsearch.js    keyword filter and match marking for card lists
  textkey.js       normalising terms into comparable keys and token sets
  dedupe.js        the cheap "have we covered this already?" index
  store.js         renderer state + debounced sidecar persistence
  autostudy.js     per-page vocabulary extraction, anchoring, dedupe, watchdogs
  chunks.js        chunk planning for the map-reduce summary
  quiz.js          quiz generation from the Notes, one request per unit
  quizplan.js      per-unit question allocation (the coverage guarantee)
  folderquiz.js    allocation across several readings (per-reading vs per-unit floor)
  consolidate.js   two-stage overlap detection and merge planning for a folder deck
  ui/              sidebar panels, the folder screen, the shared quiz runner, the highlight
                   menu and term tooltip, settings
  main.js          orchestration, selection handling, actions
```

Both viewers implement the same small adapter interface (`listScopes`, `scopeIndex`,
`scopeParts`, `getSections`, …), so anchoring, highlighting and the sidebar are written once and
work for every format. A *scope* is the addressable unit for an anchor: one PDF page, or the
whole body of an HTML document.

The renderer is served over a custom `app://` scheme rather than `file://` so that ES module
workers and `fetch` behave normally, with `contextIsolation` on and no Node integration. pdf.js
uses its **legacy** build, which carries polyfills for very new JS features the modern build
assumes — it keeps the app working across Electron versions instead of only the newest.

## Known limitations

- Highlights can't span two PDF pages; a selection crossing a page break is clipped to the page
  it started on.
- OCR is English-only for now; other languages need their `@tesseract.js-data/<lang>` package and a `lang` setting.
- OCR accuracy follows scan quality: skewed or low-resolution scans may produce a few misread words, which then show up in the anchor text and in summaries.
- `.apkg` export writes new cards each time; re-exporting the same deck creates duplicates in
  Anki rather than updating the previous import.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability. In short: Marginalia opens
files you may not trust, so the renderer is sandboxed and isolated, document HTML is sanitized
and stripped of the app's own element ids/classes, and every file path the main process builds
from renderer input is containment-checked. Your OpenRouter key is encrypted at rest and never
exposed to the renderer.

## License

MIT — see [LICENSE](LICENSE).
