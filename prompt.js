// The same instructions and output shape are sent to every model, so the comparison is fair.
// This is the Pass 1 contract from AGENTS.md.

export function buildPrompt({ pageNo, layoutHint }) {
  return `You are digitizing one page of a Cambodian Grade 12 math exam paper (Khmer text with math).
Transcribe this page (page ${pageNo}) into structured pieces. Do not solve, correct, summarise or translate anything: copy exactly what is printed.

Layout of this paper: ${layoutHint === 'mixed' ? 'questions and solutions are mixed on the same pages' : 'all questions come first, then all solutions'}.

Rules:
- Split the page into pieces. A piece is one question, one solution, or one heading. A problem with sub-parts (ក, ខ, គ, ឃ, ង, ច …) gets one piece for its shared intro text (part = null) and one piece per sub-part.
- type: "question", "solution" or "heading". Paper titles and section titles are "heading".
- label: copy labels exactly as printed. section = section heading label if the paper has sections (else null); problem = problem number as printed (e.g. "I", "VII", "7", "៧"); part = sub-part label as printed (e.g. "ក") or null.
- continuation: true only if this piece continues a piece that started on the previous page (for example the page starts mid-solution).
- content: Khmer text as Unicode Khmer, math as LaTeX inside $…$ (never $$…$$). Use KaTeX-compatible LaTeX only. Khmer words inside a formula go in \\text{…} (e.g. piecewise "បើ"). Keep line breaks of multi-line derivations with \\\\ inside an aligned block, or as separate sentences.
- Sign tables and variation tables: do NOT transcribe them; add a figure instead.
- figures: graphs, tables, diagrams on the page. bbox = [x1, y1, x2, y2] as fractions of the page width/height (0 to 1). description = one short line.
- unsure: short notes for anything you could not read with confidence (e.g. "exponent in part ខ unclear"). Empty list if none.
- Ignore page headers, footers, page numbers and watermarks.

Return only the JSON object, matching this shape:
{"page": ${pageNo}, "pieces": [{"type": "question", "label": {"section": null, "problem": "I", "part": "ក"}, "continuation": false, "content": "…", "figures": [], "unsure": []}]}`;
}

// JSON Schema for the output (used as Claude's tool schema).
export const PAGE_SCHEMA = {
  type: 'object',
  properties: {
    page: { type: 'integer' },
    pieces: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['question', 'solution', 'heading'] },
          label: {
            type: 'object',
            properties: {
              section: { type: ['string', 'null'] },
              problem: { type: ['string', 'null'] },
              part: { type: ['string', 'null'] },
            },
            required: ['section', 'problem', 'part'],
          },
          continuation: { type: 'boolean' },
          content: { type: 'string' },
          figures: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                kind: { type: 'string', enum: ['graph', 'table', 'diagram', 'other'] },
                bbox: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
                description: { type: 'string' },
              },
              required: ['kind', 'bbox'],
            },
          },
          unsure: { type: 'array', items: { type: 'string' } },
        },
        required: ['type', 'label', 'continuation', 'content', 'figures', 'unsure'],
      },
    },
  },
  required: ['page', 'pieces'],
};

// Light shape check so a broken answer is reported, not shown as success.
export function checkShape(obj) {
  const problems = [];
  if (!obj || typeof obj !== 'object') return ['Not a JSON object'];
  if (!Array.isArray(obj.pieces)) return ['Missing "pieces" array'];
  obj.pieces.forEach((p, i) => {
    if (!['question', 'solution', 'heading'].includes(p?.type)) problems.push(`piece ${i + 1}: bad type`);
    if (typeof p?.content !== 'string') problems.push(`piece ${i + 1}: content is not text`);
    if (!p?.label || typeof p.label !== 'object') problems.push(`piece ${i + 1}: missing label`);
  });
  return problems;
}
