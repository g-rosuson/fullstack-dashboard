# Prompt compression

How a prompt is shortened before the model sees it, while the meaning that prompt needs is kept. Which turns are included is [context](./context.md). The text actually passed is [record](./record.md). The techniques are [prompt compression](../../../../guides/mcp/prompt-compression.md). The decision is [ADR-0001](../../../architecture/adr/0001-prompt-input.md).

- **FR-MCP-CMP-001** — Instructions the system writes for the model shall state each rule once and shall omit filler.
- **FR-MCP-CMP-002** — The system shall express a record it places in the prompt as JSON or as a field list.
- **FR-MCP-CMP-003** — When the current prompt, an included turn's prompt, an included turn's answer, or a tool or resource result is longer than 8000 characters, the system shall pass a shorter brief of that text, written before the main model sees it. The brief shall include the identifiers and quantities from that text.
- **FR-MCP-CMP-004** — When a brief of a long text cannot be written, the system shall pass that original text.
