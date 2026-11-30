# MCP

Functional requirements for calling the MCP server from the application.

Acceptance (not FRs): [HTTP](../../../architecture/http/mcp/index.md) · [Client](../../../architecture/client/mcp/index.md).

How the Express client is built, layer by layer: [guides/mcp](../../../../guides/mcp/index.md).

## Exposure

- [exposure.md](./exposure.md) — `FR-MCP-EXP-*`

## Prompt

- [order.md](./order.md) — `FR-MCP-ORD-*`
- [selection.md](./selection.md) — `FR-MCP-SEL-*`
- [progress.md](./progress.md) — `FR-MCP-PRG-*`
- [queue.md](./queue.md) — `FR-MCP-QUE-*`
- [status.md](./status.md) — `FR-MCP-QST-*`
- [failure.md](./failure.md) — `FR-MCP-FLR-*`
- [record.md](./record.md) — `FR-MCP-REC-*`
- [context.md](./context.md) — `FR-MCP-CTX-*`
- [compression.md](./compression.md) — `FR-MCP-CMP-*`
- [stop.md](./stop.md) — `FR-MCP-STP-*`
- [ownership.md](./ownership.md) — `FR-MCP-OWN-*`

## Conversation

- [conversation.md](./conversation.md) — `FR-MCP-CNV-*`
- [conversation-status.md](./conversation-status.md) — `FR-MCP-CST-*`
- [answer.md](./answer.md) — `FR-MCP-ANS-*`

Security qualities live under [nfr/security/mcp.md](../../nfr/security/mcp.md). How long a permission ask waits lives under [nfr/reliability/mcp.md](../../nfr/reliability/mcp.md).
