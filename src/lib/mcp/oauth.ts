import { createHash, hkdfSync, timingSafeEqual } from 'node:crypto'
import { jwtVerify, SignJWT } from 'jose'

/**
 * Bezstavové OAuth 2.1 pro MCP server (vlastní rozšíření forku).
 *
 * Klienti (dynamická registrace), autorizační kódy i tokeny jsou podepsané JWT.
 * Podpisový klíč se odvozuje z MCP_OWNER_PASSWORD, takže ve Vercelu stačí jedna
 * proměnná a žádná další tabulka. Změna hesla zneplatní všechny klienty a tokeny.
 */

export const MCP_SCOPE = 'expenses'
const CODE_TTL = '60s'
const ACCESS_TTL_SECONDS = 60 * 60 // 1 hodina
const REFRESH_TTL = '30d'
const MIN_PASSWORD_LENGTH = 12

export class McpAuthConfigError extends Error {}

function ownerPassword(): string {
  const password = process.env.MCP_OWNER_PASSWORD
  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    throw new McpAuthConfigError(
      `MCP_OWNER_PASSWORD musí být nastavené a mít aspoň ${MIN_PASSWORD_LENGTH} znaků.`,
    )
  }
  return password
}

export function isMcpConfigured(): boolean {
  try {
    ownerPassword()
    return true
  } catch {
    return false
  }
}

let cachedKey: { password: string; key: Uint8Array } | undefined
function signingKey(): Uint8Array {
  const password = ownerPassword()
  if (cachedKey?.password === password) return cachedKey.key
  const key = new Uint8Array(
    hkdfSync(
      'sha256',
      password,
      'spliit-mcp-salt',
      'spliit-mcp-jwt-hs256-v1',
      32,
    ),
  )
  cachedKey = { password, key }
  return key
}

/** Porovnání hesla v konstantním čase (přes hash, aby nevadila různá délka). */
export function checkOwnerPassword(candidate: string): boolean {
  const a = createHash('sha256').update(candidate).digest()
  const b = createHash('sha256').update(ownerPassword()).digest()
  return timingSafeEqual(a, b)
}

type TokenType = 'client' | 'code' | 'access' | 'refresh'

async function sign(
  typ: TokenType,
  claims: Record<string, unknown>,
  expiresIn?: string | number,
) {
  const jwt = new SignJWT({ ...claims, typ })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
  if (expiresIn !== undefined) jwt.setExpirationTime(expiresIn)
  return jwt.sign(signingKey())
}

async function verify(typ: TokenType, token: string) {
  try {
    const { payload } = await jwtVerify(token, signingKey(), {
      algorithms: ['HS256'],
    })
    return payload.typ === typ ? payload : undefined
  } catch {
    return undefined
  }
}

// --- Klienti (RFC 7591) ---

export type RegisteredClient = {
  clientId: string
  clientName: string
  redirectUris: string[]
}

/** Povolené redirect URI: https, nebo http na loopbacku (lokální klienti). */
export function isAllowedRedirectUri(uri: string): boolean {
  try {
    const url = new URL(uri)
    if (url.hash) return false
    if (url.protocol === 'https:') return true
    return (
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    )
  } catch {
    return false
  }
}

export async function registerClient(
  clientName: string,
  redirectUris: string[],
): Promise<RegisteredClient> {
  const name = clientName.slice(0, 100) || 'MCP klient'
  const clientId = await sign('client', { name, redirectUris })
  return { clientId, clientName: name, redirectUris }
}

export async function loadClient(
  clientId: string,
): Promise<RegisteredClient | undefined> {
  const payload = await verify('client', clientId)
  if (!payload) return undefined
  return {
    clientId,
    clientName: String(payload.name ?? 'MCP klient'),
    redirectUris: Array.isArray(payload.redirectUris)
      ? payload.redirectUris.map(String)
      : [],
  }
}

// --- Autorizační kód s PKCE ---

export async function issueCode(input: {
  clientId: string
  redirectUri: string
  codeChallenge: string
  resource?: string
}) {
  return sign('code', input, CODE_TTL)
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

export async function redeemCode(code: string) {
  const payload = await verify('code', code)
  if (!payload) return undefined
  return {
    clientId: String(payload.clientId),
    redirectUri: String(payload.redirectUri),
    codeChallenge: String(payload.codeChallenge),
    resource: payload.resource ? String(payload.resource) : undefined,
  }
}

// --- Tokeny ---

export async function issueTokens(clientId: string, resource?: string) {
  const [accessToken, refreshToken] = await Promise.all([
    sign(
      'access',
      { clientId, scope: MCP_SCOPE, resource },
      Math.floor(Date.now() / 1000) + ACCESS_TTL_SECONDS,
    ),
    sign('refresh', { clientId, scope: MCP_SCOPE, resource }, REFRESH_TTL),
  ])
  return {
    access_token: accessToken,
    token_type: 'Bearer' as const,
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: MCP_SCOPE,
  }
}

export async function verifyAccessToken(token: string) {
  const payload = await verify('access', token)
  if (!payload || typeof payload.exp !== 'number') return undefined
  return {
    token,
    clientId: String(payload.clientId),
    scopes: [MCP_SCOPE],
    expiresAt: payload.exp,
  }
}

export async function redeemRefreshToken(token: string) {
  const payload = await verify('refresh', token)
  if (!payload) return undefined
  return {
    clientId: String(payload.clientId),
    resource: payload.resource ? String(payload.resource) : undefined,
  }
}

// --- Omezení pokusů o heslo (best effort: paměť jedné instance) ---

const attempts = new Map<string, { count: number; resetAt: number }>()
const MAX_ATTEMPTS = 5
const WINDOW_MS = 15 * 60 * 1000

export function isRateLimited(key: string): boolean {
  const entry = attempts.get(key)
  if (!entry || entry.resetAt < Date.now()) return false
  return entry.count >= MAX_ATTEMPTS
}

export function recordFailedAttempt(key: string) {
  const now = Date.now()
  const entry = attempts.get(key)
  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS })
  } else {
    entry.count += 1
  }
}

export function clearAttempts(key: string) {
  attempts.delete(key)
}
