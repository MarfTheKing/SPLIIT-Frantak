/**
 * HTML přihlašovací stránky pro MCP OAuth (vlastní rozšíření forku).
 * Světlé minimalistické provedení s „liquid glass" panelem a přepínačem
 * telefon / notebook (náhled šířky). Stránka je samostatná, bez závislostí.
 */

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const STYLE = `
:root{color-scheme:light;--ink:#1d1d1f;--muted:#6e6e73;--blue:#0071e3;--red:#d70015}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{font:100%/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",system-ui,sans-serif;color:var(--ink);
background:radial-gradient(1200px 700px at 15% 10%,#e8f1ff 0,transparent 60%),radial-gradient(900px 600px at 90% 90%,#f3e9ff 0,transparent 55%),#f5f5f7;
min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:1.5rem 1rem 3rem;gap:1.25rem}
.seg{display:inline-flex;padding:.2rem;border-radius:999px;background:rgba(255,255,255,.55);
backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%);
border:1px solid rgba(255,255,255,.7);box-shadow:0 1px 6px rgba(0,0,0,.06)}
.seg button{font:inherit;font-size:.875rem;border:0;background:transparent;color:var(--muted);padding:.4rem 1rem;border-radius:999px;cursor:pointer;transition:background 140ms ease,color 140ms ease}
.seg button:active{transform:scale(.97)}
.seg button[aria-pressed=true]{background:#fff;color:var(--ink);box-shadow:0 1px 4px rgba(0,0,0,.12)}
.stage{width:100%;display:flex;justify-content:center;margin:auto 0}
.card{width:100%;max-width:26rem;padding:2rem 1.75rem;border-radius:1.75rem;background:rgba(255,255,255,.6);
backdrop-filter:blur(28px) saturate(180%);-webkit-backdrop-filter:blur(28px) saturate(180%);
border:1px solid rgba(255,255,255,.75);border-top-color:rgba(255,255,255,.95);
box-shadow:0 18px 50px rgba(30,40,80,.12),0 2px 6px rgba(30,40,80,.06);transition:max-width 280ms cubic-bezier(.2,.8,.2,1)}
body[data-device=phone] .card{max-width:22rem}
body[data-device=laptop] .card{max-width:30rem}
h1{font-size:1.75rem;line-height:1.1;letter-spacing:-.02em;margin:0 0 .5rem;font-weight:650}
p{margin:0 0 1.25rem;color:var(--muted);font-size:1rem}
p b{color:var(--ink);font-weight:600}
label{display:block;font-size:.875rem;font-weight:600;margin-bottom:.4rem}
input[type=password]{width:100%;font:inherit;font-size:1.0625rem;padding:.8rem 1rem;border-radius:.9rem;border:1px solid rgba(0,0,0,.12);background:rgba(255,255,255,.85);color:var(--ink);outline:none}
input[type=password]:focus{border-color:var(--blue);box-shadow:0 0 0 3px rgba(0,113,227,.2)}
.btn{margin-top:1rem;width:100%;font:inherit;font-weight:600;font-size:1.0625rem;color:#fff;background:var(--blue);border:0;border-radius:.9rem;padding:.85rem 1rem;cursor:pointer;transition:transform 100ms ease-out,filter 140ms ease}
.btn:active{transform:scale(.97);filter:brightness(.94)}
.err{margin:0 0 1rem;color:var(--red);font-size:.9375rem;font-weight:500}
.small{margin:1rem 0 0;font-size:.8125rem;color:var(--muted)}
@media (prefers-reduced-motion:reduce){.card,.btn,.seg button{transition:none}.btn:active,.seg button:active{transform:none}}
@media (prefers-reduced-transparency:reduce){.card,.seg{background:#fff;backdrop-filter:none;-webkit-backdrop-filter:none}}
@media (prefers-contrast:more){.card{background:#fff;border-color:#000}input[type=password]{border-color:#000}}
`

const TOGGLE_SCRIPT = `
(function(){
  var b=document.body,btns=document.querySelectorAll('[data-set-device]');
  function set(d){b.setAttribute('data-device',d);btns.forEach(function(x){x.setAttribute('aria-pressed',String(x.getAttribute('data-set-device')===d))})}
  btns.forEach(function(x){x.addEventListener('click',function(){set(x.getAttribute('data-set-device'))})});
  set(window.matchMedia('(max-width:600px)').matches?'phone':'laptop');
})();
`

function shell(title: string, body: string, script = TOGGLE_SCRIPT): string {
  return `<!doctype html>
<html lang="cs"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)}</title><style>${STYLE}</style></head>
<body data-device="laptop">
<div class="seg" role="group" aria-label="Náhled zařízení">
<button type="button" data-set-device="phone" aria-pressed="false">Telefon</button>
<button type="button" data-set-device="laptop" aria-pressed="true">Notebook</button>
</div>
<main class="stage"><section class="card">${body}</section></main>
<script>${script}</script>
</body></html>`
}

export type AuthorizeFields = {
  client_id: string
  redirect_uri: string
  code_challenge: string
  state: string
  resource: string
}

export function renderLoginPage(opts: {
  clientName: string
  fields: AuthorizeFields
  error?: string
}): string {
  const hidden = Object.entries(opts.fields)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`,
    )
    .join('')
  return shell(
    'Spliit – přihlášení',
    `<h1>Spliit</h1>
<p><b>${esc(opts.clientName)}</b> chce číst a zapisovat výdaje ve tvém Spliitu. Zadej heslo majitele.</p>
${opts.error ? `<p class="err" role="alert">${esc(opts.error)}</p>` : ''}
<form method="post" autocomplete="off">
${hidden}
<label for="pw">Heslo</label>
<input id="pw" name="password" type="password" required autofocus autocomplete="current-password">
<button class="btn" type="submit">Povolit přístup</button>
</form>
<p class="small">Zápisy vždy nejdřív proběhnou jako návrh a zapíšou se až po tvém potvrzení.</p>`,
  )
}

export function renderErrorPage(message: string): string {
  return shell('Spliit – chyba', `<h1>Nejde to</h1><p>${esc(message)}</p>`)
}

/**
 * Přesměrování zpět na klienta. Záměrně HTML + skript místo HTTP 302:
 * CSP `form-action 'self'` z next.config.mjs by přesměrování po odeslání
 * formuláře na cizí doménu (claude.ai) zablokovalo.
 */
export function renderRedirectPage(url: string): string {
  const safe = esc(url)
  return shell(
    'Spliit – hotovo',
    `<h1>Hotovo</h1><p>Vracím tě zpět do aplikace. Když se nic nestane, <a href="${safe}">pokračuj zde</a>.</p>`,
    `${TOGGLE_SCRIPT}window.location.replace(${JSON.stringify(url).replace(/</g, '\\u003c')});`,
  )
}
