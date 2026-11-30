# HTTP — MCP prompt compression

What was passed to the model, on the prompt stream ([HTTP-MCP-PRG-001](./prompt.md)). On `answer`, `error`, and `stopped`, `messages` is that text ([HTTP-MCP-REC-003](./record.md)). The tool or resource payload stays on the `call` result ([HTTP-MCP-REC-002](./record.md)).

## HTTP-MCP-CMP-001 — Long text is a brief

The current prompt, an included turn's prompt, an included turn's answer, and a tool or resource result are each a text. The message for the current prompt or for a turn's prompt is `user`. The message for a turn's answer is `assistant`. The message for a tool or resource result is `tool` or `resource`.

That text is longer than 8000 characters and contains `id-100` and `42`.

- On `answer`, `error`, or `stopped`, that message `content` is shorter than that text
- `content` contains `id-100` and `42`

Traces:

- [FR-MCP-CMP-003](../../../requirements/fr/mcp/compression.md)

## HTTP-MCP-CMP-002 — A record is JSON or a field list

A succeeded tool or resource result is a record of named fields.

- On `answer`, `error`, or `stopped`, the `tool` or `resource` message `content` is JSON or lines of `field: value`
- Each field name and each field value appears in that `content`
- When that formatted record is longer than 8000 characters, that `content` is the brief ([HTTP-MCP-CMP-001](#http-mcp-cmp-001--long-text-is-a-brief))

Traces:

- [FR-MCP-CMP-002](../../../requirements/fr/mcp/compression.md)
- [FR-MCP-CMP-003](../../../requirements/fr/mcp/compression.md)

## HTTP-MCP-CMP-003 — A failed brief sends the original text

A text from [HTTP-MCP-CMP-001](#http-mcp-cmp-001--long-text-is-a-brief) is longer than 8000 characters, and its brief cannot be written.

- On `answer`, `error`, or `stopped`, that message `content` equals the original text

Traces:

- [FR-MCP-CMP-004](../../../requirements/fr/mcp/compression.md)
