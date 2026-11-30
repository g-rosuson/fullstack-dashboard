# TKT-MCP-007 — Compress long prompt context

`feat/tkt-mcp-007-prompt-compression`

Labels: `feature`

## User story

The system shortens long prompt text and keeps the meaning that text carries, so that the model reads fewer tokens.

## Definition of done

- [x] [FR-MCP-CMP-001](../../specs/requirements/fr/mcp/compression.md) holds for instructions the system writes
- [x] [FR-MCP-CMP-002](../../specs/requirements/fr/mcp/compression.md) holds
- [ ] [HTTP-MCP-CMP-002](../../specs/architecture/http/mcp/compression.md) holds
- [ ] A cheaper model writes the brief in [FR-MCP-CMP-003](../../specs/requirements/fr/mcp/compression.md)
- [ ] [HTTP-MCP-CMP-001](../../specs/architecture/http/mcp/compression.md) holds
- [ ] [HTTP-MCP-CMP-003](../../specs/architecture/http/mcp/compression.md) holds
- [x] The technique catalog is [prompt compression](../../guides/mcp/prompt-compression.md), and [ADR-0001](../../specs/architecture/adr/0001-prompt-input.md) records only the techniques this slice builds

## Traces

- [FR-MCP-CMP-001](../../specs/requirements/fr/mcp/compression.md)
- [FR-MCP-CMP-002](../../specs/requirements/fr/mcp/compression.md)
- [FR-MCP-CMP-003](../../specs/requirements/fr/mcp/compression.md)
- [FR-MCP-CMP-004](../../specs/requirements/fr/mcp/compression.md)
- [HTTP-MCP-CMP-001](../../specs/architecture/http/mcp/compression.md)
- [HTTP-MCP-CMP-002](../../specs/architecture/http/mcp/compression.md)
- [HTTP-MCP-CMP-003](../../specs/architecture/http/mcp/compression.md)
- [Prompt compression](../../guides/mcp/prompt-compression.md)
- [ADR-0001](../../specs/architecture/adr/0001-prompt-input.md)
