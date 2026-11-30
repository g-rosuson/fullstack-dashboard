# ADR-0001 — Which prompt compression to build

Status: accepted

## Context

Prompt compression makes the text the model reads shorter, and keeps the meaning that text needs to carry. The techniques are [prompt compression](../../../guides/mcp/prompt-compression.md). A technique is built only when both of these stay true: the shorter text still has the facts the model needs, and the model can read it as ordinary words.

## Decision

Build three techniques.

- **Hard pruning** applies to instructions the system writes. Each rule is said once, and filler is left out. Behavior: [FR-MCP-CMP-001](../../requirements/fr/mcp/compression.md).
- **Structured formatting** applies to a record, which is a set of named fields. Those fields are written as JSON or as `field: value` lines, so every name and value is still there. Behavior: [FR-MCP-CMP-002](../../requirements/fr/mcp/compression.md). Acceptance: [HTTP-MCP-CMP-002](../http/mcp/compression.md).
- **LLM summarization** applies to one long text: the current prompt, an included turn's prompt, an included turn's answer, or a tool or resource result, when that text is longer than 8000 characters. A cheaper model writes a shorter brief before the main model reads it. The brief keeps the identifiers and the quantities from the source. If the brief cannot be written, that text is sent as it is. Behavior: [FR-MCP-CMP-003](../../requirements/fr/mcp/compression.md) and [FR-MCP-CMP-004](../../requirements/fr/mcp/compression.md). Acceptance: [HTTP-MCP-CMP-001](../http/mcp/compression.md) and [HTTP-MCP-CMP-003](../http/mcp/compression.md).

## Consequences

On a long text, the model reads the brief. A fact the brief left out is missing for that step. The tool or resource result saved on the call is still the full payload that came back. If the brief cannot be written, that one text stays at its original length.
