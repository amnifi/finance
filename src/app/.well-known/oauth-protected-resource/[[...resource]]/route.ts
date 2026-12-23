import { auth } from "@/lib/auth";

/**
 * RFC 9728 protected resource metadata for /api/mcp, which points MCP clients
 * at this app's authorization server. The `mcp()` plugin builds the document
 * for this path, and the auth handler only needs the request handed to it.
 */
export const GET = (request: Request) => auth.handler(request);
