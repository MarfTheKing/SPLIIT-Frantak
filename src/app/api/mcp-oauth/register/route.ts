import { corsPreflight, jsonResponse, oauthError } from '@/lib/mcp/http'
import {
  isAllowedRedirectUri,
  isMcpConfigured,
  registerClient,
} from '@/lib/mcp/oauth'

// RFC 7591: dynamická registrace klienta. Klient je podepsané JWT (bez tabulky).
export async function POST(req: Request) {
  if (!isMcpConfigured())
    return oauthError('server_error', 'MCP není nakonfigurované.', 503)

  const body = (await req.json().catch(() => null)) as {
    redirect_uris?: unknown
    client_name?: unknown
  } | null
  const redirectUris: unknown = body?.redirect_uris
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    redirectUris.length > 10 ||
    !redirectUris.every((u) => typeof u === 'string' && isAllowedRedirectUri(u))
  ) {
    return oauthError(
      'invalid_redirect_uri',
      'redirect_uris musí být https (nebo http na localhostu).',
    )
  }
  const name =
    typeof body?.client_name === 'string' ? body.client_name : 'MCP klient'
  const client = await registerClient(name, redirectUris as string[])

  return jsonResponse(
    {
      client_id: client.clientId,
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    { status: 201 },
  )
}

export function OPTIONS() {
  return corsPreflight()
}
