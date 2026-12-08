// Models you can pick in the page. Edit this list to add or change models.
// Prices are USD per 1M tokens. Check them against each provider's pricing page.
// If a provider renames a model, change its `id` here.

export const MODELS = [
  {
    key: 'claude-sonnet',
    label: 'Claude Sonnet 5.5',
    provider: 'anthropic',
    id: 'claude-sonnet-5-5',
    price: { input: 2.0, output: 10.0 },
    // Thinking is always on for current Claude models and billed as output. Effort sets how much:
    // low | medium | high | xhigh | max. Low keeps it comparable with Gemini's LOW thinking.
    claude: { effort: 'low' },
    note: 'Recommended pick #1',
  },
  {
    key: 'gemini-pro',
    label: 'Gemini 3.1 Pro (preview)',
    provider: 'google',
    id: 'gemini-3.1-pro-preview',
    price: { input: 2.0, output: 12.0 },
    // Gemini 3: "thinking" tokens are billed as output. Keep it low for transcription.
    gemini: { thinkingLevel: 'LOW', mediaResolution: 'MEDIA_RESOLUTION_HIGH' },
    note: 'Recommended pick #2',
  },
  {
    key: 'claude-opus',
    label: 'Claude Opus 5.5',
    provider: 'anthropic',
    id: 'claude-opus-5-5',
    price: { input: 4.0, output: 20.0 },
    claude: { effort: 'low' },
    note: 'Upgrade if both picks struggle',
  },
  {
    key: 'claude-haiku',
    label: 'Claude Haiku 5.5',
    provider: 'anthropic',
    id: 'claude-haiku-5-5',
    price: { input: 0.1, output: 0.5 }, // up to 100K-token prompts
    claude: { effort: 'low' },
    note: 'Cheapest Claude',
  },
  {
    key: 'gemini-flash',
    label: 'Gemini 3.5 Flash',
    provider: 'google',
    id: 'gemini-3.5-flash',
    price: { input: 1.5, output: 9.0 },
    gemini: { thinkingLevel: 'LOW', mediaResolution: 'MEDIA_RESOLUTION_HIGH' },
    note: 'Cheaper Gemini',
  },
];
