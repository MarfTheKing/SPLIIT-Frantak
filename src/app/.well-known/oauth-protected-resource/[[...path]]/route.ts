import { corsPreflight, jsonResponse, publicOrigin } from '@/lib/mcp/http'
import { MCP_SCOPE } from '@/lib/mcp/oauth'

// RFC 9728: metadata chráněného zdroje (MCP server na /api/mcp).
export async function GET(req: Request) {
  const origin = publicOrigin(req)
  return jsonResponse({
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Spliit MCP',
  })
}

export function OPTIONS() {
  return corsPreflight()
}
