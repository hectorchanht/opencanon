// /mcp — OpenCanon's remote read-only MCP endpoint (Streamable HTTP, stateless).
// Thin Pages Functions wrapper: all logic is in surfaces/mcp.js, which reads through v1/canon.js.
import M from '../surfaces/mcp.js';
export function onRequest(ctx) { return M.handle(ctx.request, ctx.env); }
