/**
 * OpenRouter chat completions endpoint for one prompt step.
 */
const OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';

const MODEL_GATEWAY_HEADERS = {
    contentType: 'Content-Type',
    authorization: 'Authorization',
} as const;

/**
 * Tells the model to return one function call or a GitHub-flavored Markdown answer.
 * Each rule is stated once. Filler and an example that only repeats a rule are omitted.
 * Tool and resource results are user messages because the provider's tool role needs a prior call id.
 * The format rules apply only when the model writes the answer and does not call a function.
 */
const STEP_INSTRUCTIONS = [
    'Call at most one function, or write the answer with no function call.',
    'Fill arguments from the messages.',
    'Tool and resource results are user messages labeled "Tool result" and "Resource result".',
    'When you write the answer, and only then, use GitHub-flavored Markdown.',
    'Do not wrap the whole answer in a code fence.',
    'Do not use HTML.',
].join(' ');

export { OPENROUTER_CHAT_COMPLETIONS_URL, MODEL_GATEWAY_HEADERS, STEP_INSTRUCTIONS };
