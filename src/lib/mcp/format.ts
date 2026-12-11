import { getCurrency } from '@/lib/currency'

type GroupCurrency = { currencyCode: string | null; currency: string }

/** Částka v drobných jednotkách → „1 234,50 CZK" (čárka, měna skupiny). */
export function formatMoney(
  minorUnits: number,
  currencyCode: string | null | undefined,
  fallbackSymbol = '',
): string {
  const currency = getCurrency(currencyCode)
  const digits = currency.decimal_digits
  const number = (minorUnits / 10 ** digits).toLocaleString('cs-CZ', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  return `${number} ${currencyCode || fallbackSymbol}`.trim()
}

export function formatGroupMoney(minorUnits: number, group: GroupCurrency) {
  return formatMoney(minorUnits, group.currencyCode, group.currency)
}

/** Datum → dd.mm.rrrr (výdaje jsou uložené jako UTC půlnoc). */
export function formatDate(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${dd}.${mm}.${date.getUTCFullYear()}`
}

/** Přijme rrrr-mm-dd nebo dd.mm.rrrr; vrací UTC půlnoc, nebo undefined. */
export function parseDate(input: string): Date | undefined {
  const value = input.trim()
  let y: number, m: number, d: number
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value)
  if (match) {
    ;[y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  } else if ((match = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/.exec(value))) {
    ;[d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])]
  } else {
    return undefined
  }
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
    ? date
    : undefined
}

/** Dnešní datum podle Prahy (server na Vercelu běží v UTC) jako UTC půlnoc. */
export function todayUtc(): Date {
  const prague = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Prague',
  }).format(new Date()) // rrrr-mm-dd
  return new Date(`${prague}T00:00:00.000Z`)
}

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}
