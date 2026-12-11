import { corsPreflight, jsonResponse, publicOrigin } from '@/lib/mcp/http'
import { MCP_SCOPE } from '@/lib/mcp/oauth'

// RFC 8414: metadata autorizačního serveru (dynamická registrace, PKCE S256).
export async function GET(req: Request) {
  const origin = publicOrigin(req)
  return jsonResponse({
    issuer: origin,
    authorization_endpoint: `${origin}/api/mcp-oauth/authorize`,
    token_endpoint: `${origin}/api/mcp-oauth/token`,
    registration_endpoint: `${origin}/api/mcp-oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [MCP_SCOPE],
  })
}

export function OPTIONS() {
  return corsPreflight()
}
