import { McpUserError } from '@/lib/mcp/errors'

type Group = { participants: { id: string; name: string }[] }

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Převede ID nebo jméno účastníka na ID. Jméno se porovnává bez ohledu na
 * velikost písmen a diakritiku (Franťák = frantak). Pořadí: přesné ID, přesné
 * jméno, jednoznačný začátek jména. Žádná nebo víc shod = chyba se seznamem jmen.
 */
export function resolveParticipant(group: Group, input: string): string {
  const raw = input.trim()
  const byId = group.participants.find((p) => p.id === raw)
  if (byId) return byId.id

  const wanted = normalize(raw)
  const names = group.participants.map((p) => p.name).join(', ')
  if (!wanted)
    throw new McpUserError(`Chybí jméno účastníka. Ve skupině jsou: ${names}.`)

  const exact = group.participants.filter((p) => normalize(p.name) === wanted)
  if (exact.length === 1) return exact[0].id
  if (exact.length > 1)
    throw new McpUserError(
      `Jméno „${raw}" je nejednoznačné (${exact.map((p) => p.name).join(', ')}). Použij ID. Ve skupině jsou: ${names}.`,
    )

  const prefix = group.participants.filter((p) =>
    normalize(p.name).startsWith(wanted),
  )
  if (prefix.length === 1) return prefix[0].id
  if (prefix.length > 1)
    throw new McpUserError(
      `Jméno „${raw}" je nejednoznačné (${prefix.map((p) => p.name).join(', ')}). Ve skupině jsou: ${names}.`,
    )

  throw new McpUserError(
    `Účastník „${raw}" ve skupině není. Ve skupině jsou: ${names}.`,
  )
}

export function participantName(group: Group, id: string): string {
  return group.participants.find((p) => p.id === id)?.name ?? id
}
