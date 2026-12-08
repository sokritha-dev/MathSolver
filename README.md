# Math Solver · Model test

A small local tool to compare AI models on **Pass 1**: reading one exam page image into Khmer + LaTeX JSON pieces. Upload the client's PDF (or page images), tick the models, run, and compare each model's output next to the original page.

## How it works

1. **Browser:** renders each PDF page to a PNG with PDF.js (pdfjs-dist), at the dpi you choose.
2. **Local server (`server.js`):** keeps your API keys, sends the page image + the same prompt to each model, and returns the JSON, token usage and cost. One automatic retry if the answer is not valid JSON.
3. **Browser:** shows the page image beside each model's pieces, renders every `$…$` with KaTeX (broken formulas in red), and sums up tokens, cost and errors per model.

Keys are typed in the page and travel only to the local server. The prompt and output shape live in `prompt.js` (same contract as AGENTS.md), and the model list with prices in `models.js`.

## Run it

Needs Node 20 or newer.

```bash
npm install
npm start                 # open http://localhost:3000
```

In **Models & API key**, models are grouped by provider. Tick a model and a key field appears under its group; you only need a key for the providers you picked:

- Anthropic key: from console.anthropic.com (Claude models)
- Gemini key: from aistudio.google.com (Gemini models)

Run stays disabled until every picked provider has a key. Keys are sent only to this local server with each request, which passes them to the provider; they are not written to disk. Tick **Remember keys in this browser** to keep them in localStorage between visits.

Each model row also has an editable **model ID** (e.g. to try a newer version). Your edits are remembered in the browser; clear the field to go back to the default from `models.js`.

Optional: keys in `.env` (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) are still used as a fallback when the page sends none. To click through the page without spending anything: `npm run mock` (fake answers, one formula broken on purpose).

## Using it

1. Choose the exam PDF (or PNG/JPG pages). Pick the layout and page resolution (150 dpi is a good default).
2. Optional: limit pages, e.g. `1-2,6`, for a cheap first try.
3. Tick models: Gemini 3.5 Flash is ticked by default (change `DEFAULT_PICKED` in `public/app.js`).
4. Run. Each page shows the original on the left and one column per model. Use **JSON** to see the raw answer and **Re-run** to retry one page.
5. **Download results (JSON)** saves everything for later comparison.

## Checking and history

- Every piece has **✓** (correct) and **✗** (wrong) buttons; click again to clear. **Rest ✓** marks every unmarked piece in that column as correct. **Missed** counts questions or solutions on the page that the model left out.
- **Accuracy** = pieces marked ✓ ÷ (pieces checked + missed). It shows per page/model in the column header and per model in the summary.
- Each run is saved automatically to `history/<run id>/` (page images, model answers, your checks), and saved again after every check. Open **History** to reopen a run (keep checking, or re-run a page) or delete it.
- `history/` holds the exam page images, so treat it like the exam file itself.

## What to score

The summary counts broken formulas, unsure notes, tokens and cost. Accuracy still needs your eyes. For each model check:

- Khmer spelling matches the page
- Labels are right (I, II … and ក, ខ, គ)
- Each solution has the right problem / part label (so Pass 2 can match it)
- Figure boxes point at the graph or table
- Nothing invented or "fixed"

Compare against page 6 checked by hand, as planned.

## Editing

- **Change or add a model:** edit `models.js` (provider, default model id, prices). To try another ID quickly, edit it in the page instead. Prices stay those of the row in `models.js`, so cost is only right if the new ID is priced the same.
- **Gemini thinking:** set per model in `models.js` (`thinkingLevel`). Thinking tokens are billed as output.
- **Prompt:** edit `prompt.js`; every model gets the same text.
