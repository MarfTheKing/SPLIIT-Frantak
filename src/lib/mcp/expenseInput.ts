import { getExpense, getGroup } from '@/lib/api'
import { getCurrency } from '@/lib/currency'
import { convertToGroupCurrency } from '@/lib/currency-conversion'
import { McpUserError } from '@/lib/mcp/errors'
import { isoDay, parseDate, todayUtc } from '@/lib/mcp/format'
import { resolveParticipant } from '@/lib/mcp/participants'
import {
  EXPENSE_NOTES_MAX,
  ExpenseFormInput,
  expenseFormSchema,
  ExpenseFormValues,
} from '@/lib/schemas'
import { amountAsDecimal, amountAsMinorUnits } from '@/lib/utils'
import * as z from 'zod'

export type McpGroup = NonNullable<Awaited<ReturnType<typeof getGroup>>>
export type McpExistingExpense = NonNullable<
  Awaited<ReturnType<typeof getExpense>>
>
export type Category = { id: number; grouping: string; name: string }

// --- Vstupní schémata nástrojů ---

export const splitModeSchema = z
  .enum(['EVENLY', 'BY_SHARES', 'BY_PERCENTAGE', 'BY_AMOUNT'])
  .describe(
    'Způsob rozdělení: EVENLY = rovným dílem (value se ignoruje), BY_SHARES = podle podílů (value = počet podílů, výchozí 1), BY_PERCENTAGE = v procentech (value = procenta, součet musí být 100), BY_AMOUNT = pevnými částkami (value = částka v měně skupiny, součet musí být celý výdaj).',
  )

export const paidForItemSchema = z.object({
  participant: z.string().describe('Jméno nebo ID účastníka.'),
  value: z
    .number()
    .positive()
    .optional()
    .describe('Podíl / procenta / částka podle splitMode. U EVENLY vynech.'),
})

export const moneyFields = {
  amount: z
    .number()
    .positive()
    .optional()
    .describe(
      'Celková částka v měně skupiny (např. 249,5 = 249 Kč 50 h), ne v haléřích. U cizí měny se dopočítá z originalAmount × conversionRate; zadej ji jen pro přesnou částku z účtu.',
    ),
  originalAmount: z
    .number()
    .positive()
    .optional()
    .describe('Částka v cizí měně (např. 20 pro 20 EUR).'),
  originalCurrency: z
    .string()
    .length(3)
    .optional()
    .describe('Kód cizí měny ISO 4217 (např. EUR).'),
  conversionRate: z
    .number()
    .positive()
    .optional()
    .describe(
      'Kurz: kolik měny skupiny je 1 jednotka cizí měny (např. 25,2 pro EUR→CZK).',
    ),
}

export const newExpenseSchema = z.object({
  title: z.string().min(2).max(200).describe('Název výdaje.'),
  ...moneyFields,
  date: z
    .string()
    .optional()
    .describe('Datum rrrr-mm-dd nebo dd.mm.rrrr. Výchozí: dnes.'),
  paidBy: z.string().describe('Kdo platil: jméno nebo ID.'),
  paidFor: z
    .array(paidForItemSchema)
    .min(1)
    .max(100)
    .describe('Za koho se platilo (kdo se na výdaji podílí).'),
  splitMode: splitModeSchema.optional(),
  category: z
    .union([z.string(), z.number()])
    .optional()
    .describe('Kategorie: ID nebo název (viz get_overview).'),
  notes: z.string().max(EXPENSE_NOTES_MAX).optional(),
})
export type NewExpense = z.infer<typeof newExpenseSchema>

export const expensePatchSchema = z.object({
  title: z.string().min(2).max(200).optional(),
  ...moneyFields,
  date: z.string().optional(),
  paidBy: z.string().optional().describe('Jméno nebo ID.'),
  paidFor: z
    .array(paidForItemSchema)
    .min(1)
    .max(100)
    .optional()
    .describe('Při změně rozdělení pošli celý nový seznam účastníků.'),
  splitMode: splitModeSchema.optional(),
  category: z.union([z.string(), z.number()]).optional(),
  notes: z.string().max(EXPENSE_NOTES_MAX).optional(),
})
export type ExpensePatch = z.infer<typeof expensePatchSchema>

// --- Částky a cizí měna ---

type Money = {
  amount: number
  originalAmount?: number
  originalCurrency?: string
  conversionRate?: number
}

/** Vstupy v hlavních jednotkách → drobné jednotky + případná cizí měna. */
export function resolveMoney(
  group: McpGroup,
  input: {
    amount?: number
    originalAmount?: number
    originalCurrency?: string
    conversionRate?: number
  },
): Money {
  const groupCurrency = getCurrency(group.currencyCode)
  const foreignCode = input.originalCurrency?.toUpperCase()
  const isForeign =
    !!foreignCode && foreignCode !== (group.currencyCode ?? '').toUpperCase()

  if (!isForeign) {
    if (input.originalAmount != null && foreignCode === undefined)
      throw new McpUserError(
        'Chybí originalCurrency (kód cizí měny) k originalAmount.',
      )
    if (input.amount == null)
      throw new McpUserError('Chybí amount (částka v měně skupiny).')
    return { amount: amountAsMinorUnits(input.amount, groupCurrency) }
  }

  if (input.originalAmount == null)
    throw new McpUserError(`Chybí originalAmount (částka v ${foreignCode}).`)
  if (input.conversionRate == null)
    throw new McpUserError(
      `Chybí conversionRate: kolik ${group.currencyCode ?? 'měny skupiny'} je 1 ${foreignCode}.`,
    )
  const foreign = getCurrency(foreignCode)
  if (foreign.code !== foreignCode)
    throw new McpUserError(`Neznámá měna „${foreignCode}".`)

  const converted = convertToGroupCurrency(
    input.originalAmount,
    input.conversionRate,
    groupCurrency,
  )
  if (converted == null)
    throw new McpUserError('Částku se nepodařilo převést kurzem.')
  let amount = amountAsMinorUnits(Number(converted), groupCurrency)

  if (input.amount != null) {
    const explicit = amountAsMinorUnits(input.amount, groupCurrency)
    if (Math.abs(explicit - amount) > Math.max(1, Math.round(amount * 0.02)))
      throw new McpUserError(
        `amount (${input.amount}) se liší od originalAmount × conversionRate (${converted}) o víc než 2 %. Oprav kurz nebo amount, případně amount vynech.`,
      )
    amount = explicit
  }

  return {
    amount,
    originalAmount: amountAsMinorUnits(input.originalAmount, foreign),
    originalCurrency: foreignCode,
    conversionRate: input.conversionRate,
  }
}

// --- Rozdělení ---

export function buildPaidFor(
  group: McpGroup,
  items: z.infer<typeof paidForItemSchema>[],
  mode: z.infer<typeof splitModeSchema>,
): { participant: string; shares: number }[] {
  const groupCurrency = getCurrency(group.currencyCode)
  const seen = new Set<string>()
  return items.map((item) => {
    const participant = resolveParticipant(group, item.participant)
    if (seen.has(participant))
      throw new McpUserError(
        `Účastník „${item.participant}" je v paidFor víckrát.`,
      )
    seen.add(participant)

    let shares: number
    switch (mode) {
      case 'EVENLY':
        shares = 100
        break
      case 'BY_SHARES':
        shares = Math.round((item.value ?? 1) * 100)
        break
      case 'BY_PERCENTAGE':
        if (item.value == null)
          throw new McpUserError(
            `U BY_PERCENTAGE chybí value (procenta) pro „${item.participant}".`,
          )
        shares = Math.round(item.value * 100)
        break
      case 'BY_AMOUNT':
        if (item.value == null)
          throw new McpUserError(
            `U BY_AMOUNT chybí value (částka) pro „${item.participant}".`,
          )
        shares = amountAsMinorUnits(item.value, groupCurrency)
        break
    }
    return { participant, shares }
  })
}

// --- Kategorie ---

function norm(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
}

export function resolveCategory(
  categories: Category[],
  input: string | number | undefined,
): number {
  if (input === undefined || input === '') return 0
  const asNumber = typeof input === 'number' ? input : Number(input)
  if (Number.isInteger(asNumber) && categories.some((c) => c.id === asNumber))
    return asNumber
  const wanted = norm(String(input))
  const match = categories.filter(
    (c) =>
      norm(c.name) === wanted || norm(`${c.grouping} ${c.name}`) === wanted,
  )
  if (match.length === 1) return match[0].id
  throw new McpUserError(
    `Kategorie „${input}" nenalezena. Dostupné: ${categories
      .slice(0, 60)
      .map((c) => `${c.id}=${c.grouping}/${c.name}`)
      .join(', ')}.`,
  )
}

// --- Sestavení a validace ---

const ISSUE_MESSAGES: Record<string, string> = {
  amountSum: 'Součet částek v paidFor se musí rovnat celkové částce výdaje.',
  percentageSum: 'Procenta v paidFor musí dát dohromady 100 %.',
  noZeroShares: 'Podíly musí být kladné.',
  amountNotZero: 'Částka nesmí být nulová.',
  amountTenMillion: 'Částka je příliš vysoká.',
  titleRequired: 'Chybí název výdaje.',
  min2: 'Název musí mít aspoň 2 znaky.',
  max200: 'Název je příliš dlouhý.',
  paidForMin1: 'Výdaj musí mít aspoň jednoho účastníka v paidFor.',
  ratePositive: 'Kurz musí být kladný.',
}

/** Zvaliduje stejným schématem jako webový formulář; chyby vrací česky. */
export function parseExpense(input: ExpenseFormInput): ExpenseFormValues {
  const result = expenseFormSchema.safeParse(input)
  if (result.success) return result.data
  const messages = [
    ...new Set(
      result.error.issues.map((i) => ISSUE_MESSAGES[i.message] ?? i.message),
    ),
  ]
  throw new McpUserError(`Neplatný výdaj: ${messages.join(' ')}`)
}

function dateOrToday(input: string | undefined): Date {
  if (input === undefined) return todayUtc()
  const date = parseDate(input)
  if (!date)
    throw new McpUserError(
      `Neplatné datum „${input}". Použij rrrr-mm-dd nebo dd.mm.rrrr.`,
    )
  return date
}

/** Nový výdaj z vstupu nástroje → vstup formulářového schématu (JSON-safe). */
export function buildNewExpenseInput(
  group: McpGroup,
  categories: Category[],
  input: NewExpense,
  options: { isReimbursement?: boolean } = {},
): ExpenseFormInput {
  const money = resolveMoney(group, input)
  const splitMode = input.splitMode ?? 'EVENLY'
  return {
    expenseDate: isoDay(dateOrToday(input.date)),
    title: input.title,
    category: resolveCategory(categories, input.category),
    amount: money.amount,
    originalAmount: money.originalAmount,
    originalCurrency: money.originalCurrency ?? '',
    conversionRate: money.conversionRate,
    paidBy: resolveParticipant(group, input.paidBy),
    paidFor: buildPaidFor(group, input.paidFor, splitMode),
    splitMode,
    saveDefaultSplittingOptions: false,
    isReimbursement: options.isReimbursement ?? false,
    documents: [],
    notes: input.notes,
    recurrenceRule: 'NONE',
  }
}

/** Existující výdaj + změny → vstup formulářového schématu (nezadané zůstává). */
export function buildUpdatedExpenseInput(
  group: McpGroup,
  categories: Category[],
  existing: McpExistingExpense,
  patch: ExpensePatch,
): ExpenseFormInput {
  const base: ExpenseFormInput = {
    expenseDate: isoDay(existing.expenseDate),
    title: existing.title,
    category: existing.categoryId,
    amount: existing.amount,
    originalAmount: existing.originalAmount ?? undefined,
    originalCurrency: existing.originalCurrency ?? '',
    conversionRate: existing.conversionRate?.toNumber(),
    paidBy: existing.paidById,
    paidFor: existing.paidFor.map((p) => ({
      participant: p.participantId,
      shares: p.shares,
    })),
    splitMode: existing.splitMode,
    saveDefaultSplittingOptions: false,
    isReimbursement: existing.isReimbursement,
    // Dokumenty se musí přenést, jinak je updateExpense smaže.
    documents: existing.documents.map((d) => ({
      id: d.id,
      url: d.url,
      width: d.width,
      height: d.height,
    })),
    notes: existing.notes ?? undefined,
    recurrenceRule: existing.recurrenceRule ?? 'NONE',
  }

  const next = { ...base }
  if (patch.title !== undefined) next.title = patch.title
  if (patch.date !== undefined)
    next.expenseDate = isoDay(dateOrToday(patch.date))
  if (patch.notes !== undefined) next.notes = patch.notes
  if (patch.category !== undefined)
    next.category = resolveCategory(categories, patch.category)
  if (patch.paidBy !== undefined)
    next.paidBy = resolveParticipant(group, patch.paidBy)

  const touchesMoney =
    patch.amount !== undefined ||
    patch.originalAmount !== undefined ||
    patch.originalCurrency !== undefined ||
    patch.conversionRate !== undefined
  if (touchesMoney) {
    // Samotné nové amount zruší původní cizí měnu (už by neseděla). Změna
    // originalAmount nebo kurzu naopak převezme zbytek z původního výdaje.
    const keepForeign =
      patch.originalAmount !== undefined || patch.conversionRate !== undefined
    const oldCode = existing.originalCurrency ?? undefined
    const money = resolveMoney(group, {
      amount: patch.amount,
      originalCurrency:
        patch.originalCurrency ?? (keepForeign ? oldCode : undefined),
      conversionRate:
        patch.conversionRate ??
        (keepForeign ? existing.conversionRate?.toNumber() : undefined),
      originalAmount:
        patch.originalAmount ??
        (keepForeign && oldCode && existing.originalAmount != null
          ? amountAsDecimal(existing.originalAmount, getCurrency(oldCode))
          : undefined),
    })
    next.amount = money.amount
    next.originalAmount = money.originalAmount
    next.originalCurrency = money.originalCurrency ?? ''
    next.conversionRate = money.conversionRate
  }

  if (patch.paidFor !== undefined) {
    const mode = patch.splitMode ?? 'EVENLY'
    next.splitMode = mode
    next.paidFor = buildPaidFor(group, patch.paidFor, mode)
  } else if (
    patch.splitMode !== undefined &&
    patch.splitMode !== existing.splitMode
  ) {
    throw new McpUserError(
      'Při změně splitMode pošli i celý nový seznam paidFor.',
    )
  }
  return next
}
