import { clientIp, htmlResponse } from '@/lib/mcp/http'
import {
  renderErrorPage,
  renderLoginPage,
  renderRedirectPage,
  type AuthorizeFields,
} from '@/lib/mcp/loginPage'
import {
  checkOwnerPassword,
  clearAttempts,
  isMcpConfigured,
  isRateLimited,
  issueCode,
  loadClient,
  recordFailedAttempt,
} from '@/lib/mcp/oauth'

type Validated =
  | { ok: true; clientName: string; fields: AuthorizeFields }
  | { ok: false; message: string }

async function validate(get: (name: string) => string): Promise<Validated> {
  if (!isMcpConfigured())
    return { ok: false, message: 'MCP server není nakonfigurovaný.' }

  const fields: AuthorizeFields = {
    client_id: get('client_id'),
    redirect_uri: get('redirect_uri'),
    code_challenge: get('code_challenge'),
    state: get('state'),
    resource: get('resource'),
  }
  const client = await loadClient(fields.client_id)
  // Neplatný klient nebo redirect_uri: nikdy nepřesměrovávat, jen ukázat chybu.
  if (!client || !client.redirectUris.includes(fields.redirect_uri))
    return { ok: false, message: 'Neznámý klient nebo adresa přesměrování.' }
  if (get('response_type') && get('response_type') !== 'code')
    return { ok: false, message: 'Podporovaný je jen response_type=code.' }
  if (get('code_challenge_method') !== 'S256' || !fields.code_challenge)
    return { ok: false, message: 'Vyžaduje se PKCE (S256).' }
  return { ok: true, clientName: client.clientName, fields }
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams
  const result = await validate((n) => params.get(n) ?? '')
  if (!result.ok) return htmlResponse(renderErrorPage(result.message), 400)
  return htmlResponse(
    renderLoginPage({ clientName: result.clientName, fields: result.fields }),
  )
}

export async function POST(req: Request) {
  const form = await req.formData()
  const get = (n: string) => {
    const v = form.get(n)
    return typeof v === 'string' ? v : ''
  }
  // Při POST se code_challenge_method neposílá znovu, S256 je jediná varianta.
  const result = await validate((n) =>
    n === 'code_challenge_method' ? 'S256' : get(n),
  )
  if (!result.ok) return htmlResponse(renderErrorPage(result.message), 400)

  const ip = clientIp(req)
  if (isRateLimited(ip)) {
    return htmlResponse(
      renderLoginPage({
        clientName: result.clientName,
        fields: result.fields,
        error: 'Příliš mnoho pokusů. Zkus to za 15 minut.',
      }),
      429,
    )
  }
  if (!checkOwnerPassword(get('password'))) {
    recordFailedAttempt(ip)
    return htmlResponse(
      renderLoginPage({
        clientName: result.clientName,
        fields: result.fields,
        error: 'Špatné heslo.',
      }),
      401,
    )
  }
  clearAttempts(ip)

  const code = await issueCode({
    clientId: result.fields.client_id,
    redirectUri: result.fields.redirect_uri,
    codeChallenge: result.fields.code_challenge,
    resource: result.fields.resource || undefined,
  })
  const target = new URL(result.fields.redirect_uri)
  target.searchParams.set('code', code)
  if (result.fields.state) target.searchParams.set('state', result.fields.state)
  return htmlResponse(renderRedirectPage(target.toString()))
}
