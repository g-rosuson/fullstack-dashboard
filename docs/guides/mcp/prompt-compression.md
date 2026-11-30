# Prompt compression

Ways to make the text a model reads shorter while keeping the meaning it needs.

In this client, that text is the step instructions, the included turns, the current prompt, and each tool or resource result. One step sends it to OpenRouter as a chat completion. Which of these techniques this client builds is [ADR-0001](../../specs/architecture/adr/0001-prompt-input.md). The behavior is [FR-MCP-CMP-001](../../specs/requirements/fr/mcp/compression.md).

- **Hard pruning.** Authored instructions are edited by hand before they are sent. Filler words, a rule stated twice, and an example that only repeats a rule are removed. What remains is the same instruction, with less text around it. Here, that text is the step instructions.

- **LLM summarization.** A cheaper model reads a long document and writes a short brief. The main model then sees the brief in place of the source. The brief is new prose, so a detail can be missing and a statement can appear that the source did not contain. The source here is one text: the current prompt, a turn's prompt, a turn's answer, or a tool or resource result.

- **Token-level compression.** Each token is scored for how little information it adds, and the low-scoring tokens are removed. Function words such as "the" and "please" are the usual targets. The model receives the remaining tokens in order, with gaps where words were removed, on the claim that it can recover those words from what is left.

- **Semantic compression.** The source text is replaced by a stand-in for its meaning. An embedding is a list of numbers. A gist token is a special marker that a model must be trained to expand. The chat request no longer contains the original sentences. This call sends ordinary text and does not train a model.

- **Structured formatting.** Facts that share a shape, such as a name and a value, are written as a table, as JSON, or as `field: value` lines. The names and values stay. The surrounding sentences are what disappear, which is where the tokens are saved. In this prompt, a record is a tool or resource result made of named fields.

- **Turn selection.** The prompt is built from a chosen set of earlier turns. A turn that is not chosen is absent. A turn that is chosen is copied as it was saved. Nothing inside a turn is rewritten. Which turns this client includes is [context](../../specs/requirements/fr/mcp/context.md).

- **Byte compression.** A codec such as gzip packs the raw bytes so the file occupies less space. A model counts tokens of text, not packed bytes. The packed form is a different value from the sentences, and it has to be unpacked before those sentences exist again. It shows up when bytes are stored or transferred, not when a chat completion is read.

- **Prompt caching.** The provider stores a repeated opening of the request and reuses that work on the next request with the same opening. The bill and the latency can drop. The token sequence the model reads is the same length as the full text. On OpenRouter this depends on the model. This client sends the chat completion and does not set a cache breakpoint.

- **In-model cache compression.** While the model is reading, it keeps an internal memory of the tokens it has seen, called a key-value cache. This technique drops some of those memory entries inside the model server. The application still sends the full text. The model then attends to a smaller memory of it.

- **Tool-list retrieval.** Descriptions of the available tools are searched for the ones that match the task, and only those tool definitions are placed in the prompt. A tool left out of that set cannot be selected on that step. The saving is the schemas that were not included. This client sends the MCP list, and each tool or resource becomes one function.

- **Observation masking.** In a loop of several steps, a tool result that an earlier step already used is replaced with a short marker. The latest result stays in full. Later steps no longer carry the raw text of the older result. In this loop, each result is appended to the messages and sent again on the next step.

- **Sliding window.** The prompt keeps a fixed amount of the most recent text, counted in turns or in tokens. Text older than that window is removed. No brief is written in its place. Turn selection keeps a chosen set. A window keeps whatever is newest and drops the rest.

- **Extractive compression.** Sentences are ranked by how close they are to the question, and the closest ones are kept in their original wording. Closeness is measured by word overlap or by embedding similarity. Sentences that rank lower are absent from the prompt.

- **Compaction.** When the running prompt reaches a length limit, the steps so far are summarized into one message. The next step starts from that summary. The messages from before the summary are no longer in the prompt. A brief of one long text leaves the other messages in place.

- **Whitespace collapsing.** Repeated spaces and blank lines are folded into single spaces or single line breaks. The token saving is small. A line break or an indent can carry structure, as in a list or a block of code, and that structure changes when the whitespace is folded.
