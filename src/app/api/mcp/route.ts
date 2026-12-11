import { isMcpConfigured, verifyAccessToken } from '@/lib/mcp/oauth'
import { registerSpliitTools } from '@/lib/mcp/tools'
import { createMcpHandler, withMcpAuth } from 'mcp-handler'

// MCP server (Streamable HTTP) pro čtení a zápis výdajů z Claude.
// Autorizace: OAuth 2.1 (viz src/lib/mcp/oauth.ts a /api/mcp-oauth/*).
const mcpHandler = createMcpHandler(
  (server) => {
    registerSpliitTools(server)
  },
  {
    serverInfo: { name: 'spliit', version: '1.0.0' },
    instructions:
      'Spliit: sdílené výdaje. Začni get_overview. Zápisy vždy nejdřív navrhni (propose_expenses, update_expense, delete_expense, record_reimbursement), ukaž návrh uživateli a confirm_proposal zavolej až po jeho výslovném souhlasu.',
  },
)

const handler = withMcpAuth(
  async (req: Request) => {
    if (!isMcpConfigured())
      return new Response('MCP_OWNER_PASSWORD není nastavené.', { status: 503 })
    return mcpHandler(req)
  },
  async (_req, bearerToken) =>
    bearerToken ? verifyAccessToken(bearerToken) : undefined,
  {
    required: true,
    resourceMetadataPath: '/.well-known/oauth-protected-resource',
  },
)

export { handler as GET, handler as POST, handler as DELETE }
