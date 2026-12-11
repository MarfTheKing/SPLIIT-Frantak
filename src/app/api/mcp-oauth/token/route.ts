import { timingSafeEqual } from 'node:crypto'
import { corsPreflight, jsonResponse, oauthError } from '@/lib/mcp/http'
import {
  isMcpConfigured,
  issueTokens,
  pkceChallenge,
  redeemCode,
  redeemRefreshToken,
} from '@/lib/mcp/oauth'

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export async function POST(req: Request) {
  if (!isMcpConfigured())
    return oauthError('server_error', 'MCP není nakonfigurované.', 503)

  const form = await req.formData().catch(() => null)
  if (!form) return oauthError('invalid_request', 'Očekává se formulář.')
  const get = (n: string) => {
    const v = form.get(n)
    return typeof v === 'string' ? v : ''
  }

  const grant = get('grant_type')

  if (grant === 'authorization_code') {
    const data = await redeemCode(get('code'))
    if (!data)
      return oauthError('invalid_grant', 'Kód je neplatný nebo vypršel.')
    if (
      data.clientId !== get('client_id') ||
      data.redirectUri !== get('redirect_uri')
    )
      return oauthError('invalid_grant', 'Kód nepatří tomuto klientovi.')
    const verifier = get('code_verifier')
    if (!verifier || !safeEqual(pkceChallenge(verifier), data.codeChallenge))
      return oauthError('invalid_grant', 'PKCE ověření selhalo.')
    return jsonResponse(await issueTokens(data.clientId, data.resource))
  }

  if (grant === 'refresh_token') {
    const data = await redeemRefreshToken(get('refresh_token'))
    if (!data || (get('client_id') && data.clientId !== get('client_id')))
      return oauthError('invalid_grant', 'Refresh token je neplatný.')
    return jsonResponse(await issueTokens(data.clientId, data.resource))
  }

  return oauthError('unsupported_grant_type', 'Nepodporovaný grant_type.')
}

export function OPTIONS() {
  return corsPreflight()
}
