import {
  getCategories,
  getExpense,
  getGroup,
  getGroupExpenses,
  randomId,
} from '@/lib/api'
import { getBalances, getSuggestedReimbursements } from '@/lib/balances'
import { getCurrency } from '@/lib/currency'
import { McpUserError } from '@/lib/mcp/errors'
import {
  buildNewExpenseInput,
  buildUpdatedExpenseInput,
  expensePatchSchema,
  moneyFields,
  newExpenseSchema,
  parseExpense,
  resolveMoney,
  type McpGroup,
} from '@/lib/mcp/expenseInput'
import {
  formatDate,
  formatGroupMoney,
  formatMoney,
  parseDate,
} from '@/lib/mcp/format'
import { participantName, resolveParticipant } from '@/lib/mcp/participants'
import {
  confirmProposal,
  createProposal,
  type ProposalOp,
} from '@/lib/mcp/proposals'
import type { ExpenseFormValues } from '@/lib/schemas'
import { getExpenseShares } from '@/lib/shares'
import { amountAsDecimal } from '@/lib/utils'
import type { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'

const groupIdField = z
  .string()
  .optional()
  .describe(
    'ID skupiny (z adresy /groups/<ID>). Vynech, pokud je nastavená výchozí skupina.',
  )

type ToolResult = {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

const ok = (text: string): ToolResult => ({
  content: [{ type: 'text', text }],
})

async function guard(fn: () => Promise<string>): Promise<ToolResult> {
  try {
    return ok(await fn())
  } catch (error) {
    if (error instanceof McpUserError)
      return { isError: true, content: [{ type: 'text', text: error.message }] }
    console.error('[mcp] chyba nástroje', error)
    return {
      isError: true,
      content: [{ type: 'text', text: 'Interní chyba serveru.' }],
    }
  }
}

async function loadGroup(groupId: string | undefined): Promise<McpGroup> {
  const id = groupId?.trim() || process.env.MCP_DEFAULT_GROUP_ID?.trim()
  if (!id)
    throw new McpUserError(
      'Chybí groupId a není nastavená výchozí skupina (MCP_DEFAULT_GROUP_ID).',
    )
  const group = await getGroup(id)
  if (!group) throw new McpUserError(`Skupina „${id}" neexistuje.`)
  return group
}

type ListedExpense = Awaited<ReturnType<typeof getGroupExpenses>>[number]

function expenseLine(group: McpGroup, e: ListedExpense): string {
  const foreign =
    e.originalAmount != null && e.originalCurrency
      ? ` (${formatMoney(e.originalAmount, e.originalCurrency)})`
      : ''
  const forNames = e.paidFor.map((p) => p.participant.name).join(', ')
  return `${e.id} | ${formatDate(e.expenseDate)} | ${e.title}${e.isReimbursement ? ' [vyrovnání]' : ''} | ${formatGroupMoney(e.amount, group)}${foreign} | platil ${e.paidBy.name} | pro ${forNames} | ${e.splitMode}`
}

/** Čitelný popis výdaje včetně toho, kolik komu vychází. */
function describeValues(
  group: McpGroup,
  values: ExpenseFormValues,
  expenseId: string,
): string {
  const foreign =
    values.originalAmount != null && values.originalCurrency
      ? ` (původně ${formatMoney(values.originalAmount, values.originalCurrency)}, kurz ${String(values.conversionRate).replace('.', ',')})`
      : ''
  const shares = getExpenseShares({
    id: expenseId,
    amount: values.amount,
    splitMode: values.splitMode,
    paidFor: values.paidFor.map((p) => ({
      participantId: p.participant,
      shares: p.shares,
    })),
  })
  const split = [...shares.entries()]
    .map(
      ([id, amount]) =>
        `${participantName(group, id)} ${formatGroupMoney(amount, group)}`,
    )
    .join(', ')
  return [
    `• ${values.title}: ${formatGroupMoney(values.amount, group)}${foreign}, ${formatDate(values.expenseDate)}${values.isReimbursement ? ' [vyrovnání]' : ''}`,
    `  platil ${participantName(group, values.paidBy)}; rozdělení ${values.splitMode}: ${split}`,
  ].join('\n')
}

const CONFIRM_HINT =
  'NIC SE ZATÍM NEZAPSALO. Ukaž návrh uživateli a po jeho souhlasu zavolej confirm_proposal s tímto ID.'

export function registerSpliitTools(server: McpServer) {
  server.registerTool(
    'get_overview',
    {
      title: 'Přehled skupiny',
      description:
        'Zůstatky všech účastníků, navržená vyrovnání a poslední výdaje skupiny. Začni tímhle: vrací i jména účastníků a kategorie, které pak používáš v ostatních nástrojích.',
      inputSchema: z.object({
        groupId: groupIdField,
        recentCount: z.number().int().min(0).max(50).optional(),
      }),
    },
    ({ groupId, recentCount }) =>
      guard(async () => {
        const group = await loadGroup(groupId)
        const [expenses, categories] = await Promise.all([
          getGroupExpenses(group.id),
          getCategories(),
        ])
        const balances = getBalances(expenses)
        const reimbursements = getSuggestedReimbursements(balances)

        const balanceLines = group.participants.map((p) => {
          const total = balances[p.id]?.total ?? 0
          const sign =
            total > 0 ? 'má dostat' : total < 0 ? 'dluží' : 'vyrovnaný'
          return `• ${p.name} (${p.id}): ${sign} ${formatGroupMoney(Math.abs(total), group)}`
        })
        const reimbursementLines = reimbursements.length
          ? reimbursements.map(
              (r) =>
                `• ${participantName(group, r.from)} → ${participantName(group, r.to)}: ${formatGroupMoney(r.amount, group)}`,
            )
          : ['• nic k vyrovnání']
        const recent = expenses
          .slice(0, recentCount ?? 10)
          .map((e) => expenseLine(group, e))

        return [
          `Skupina: ${group.name} (${group.id}), měna ${group.currencyCode ?? group.currency}, výdajů celkem ${expenses.length}`,
          '',
          'Zůstatky:',
          ...balanceLines,
          '',
          'Navržená vyrovnání:',
          ...reimbursementLines,
          '',
          `Poslední výdaje (id | datum | název | částka | kdo platil | pro koho | rozdělení):`,
          ...(recent.length ? recent : ['• žádné']),
          '',
          `Kategorie (id=skupina/název): ${categories.map((c) => `${c.id}=${c.grouping}/${c.name}`).join(', ')}`,
        ].join('\n')
      }),
  )

  server.registerTool(
    'find_expenses',
    {
      title: 'Hledání výdajů',
      description:
        'Najde výdaje podle textu v názvu/poznámce, data, plátce nebo částky. Vrací ID, které potřebují update_expense a delete_expense.',
      inputSchema: z.object({
        groupId: groupIdField,
        text: z
          .string()
          .optional()
          .describe('Hledaný text v názvu nebo poznámce.'),
        from: z
          .string()
          .optional()
          .describe('Od data (rrrr-mm-dd nebo dd.mm.rrrr).'),
        to: z.string().optional().describe('Do data včetně.'),
        paidBy: z.string().optional().describe('Jméno nebo ID plátce.'),
        minAmount: z
          .number()
          .optional()
          .describe('Minimální částka v měně skupiny.'),
        maxAmount: z
          .number()
          .optional()
          .describe('Maximální částka v měně skupiny.'),
        isReimbursement: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
    },
    (args) =>
      guard(async () => {
        const group = await loadGroup(args.groupId)
        const from = args.from ? parseDate(args.from) : undefined
        const to = args.to ? parseDate(args.to) : undefined
        if (args.from && !from) throw new McpUserError('Neplatné datum „from".')
        if (args.to && !to) throw new McpUserError('Neplatné datum „to".')
        const payer = args.paidBy
          ? resolveParticipant(group, args.paidBy)
          : undefined

        const all = await getGroupExpenses(group.id, { filter: args.text })
        const found = all.filter((e) => {
          if (from && e.expenseDate < from) return false
          if (to && e.expenseDate > to) return false
          if (payer && e.paidBy.id !== payer) return false
          const major = amountAsDecimal(
            e.amount,
            getCurrency(group.currencyCode),
          )
          if (args.minAmount != null && major < args.minAmount) return false
          if (args.maxAmount != null && major > args.maxAmount) return false
          if (
            args.isReimbursement != null &&
            e.isReimbursement !== args.isReimbursement
          )
            return false
          return true
        })
        const limit = args.limit ?? 20
        if (found.length === 0) return 'Nic nenalezeno.'
        return [
          `Nalezeno ${found.length}${found.length > limit ? `, zobrazeno ${limit}` : ''} (id | datum | název | částka | kdo platil | pro koho | rozdělení):`,
          ...found.slice(0, limit).map((e) => expenseLine(group, e)),
        ].join('\n')
      }),
  )

  server.registerTool(
    'propose_expenses',
    {
      title: 'Navrhnout nové výdaje',
      description:
        'Připraví návrh jednoho nebo více nových výdajů. NIC NEZAPÍŠE. Vrátí ID návrhu a náhled včetně toho, kolik komu vychází; zapíše ho až confirm_proposal po souhlasu uživatele. Podporuje cizí měnu (originalAmount + originalCurrency + conversionRate), jména místo ID a všechny způsoby rozdělení.',
      inputSchema: z.object({
        groupId: groupIdField,
        expenses: z.array(newExpenseSchema).min(1).max(20),
      }),
    },
    ({ groupId, expenses }) =>
      guard(async () => {
        const group = await loadGroup(groupId)
        const categories = await getCategories()
        const ops: ProposalOp[] = []
        const previews: string[] = []
        for (const expense of expenses) {
          const input = buildNewExpenseInput(group, categories, expense)
          const values = parseExpense(input)
          const expenseId = randomId()
          ops.push({ op: 'create', expenseId, input })
          previews.push(describeValues(group, values, expenseId))
        }
        const summary = `Nové výdaje (${ops.length})`
        const { id } = await createProposal({
          groupId: group.id,
          kind: 'CREATE',
          summary,
          ops,
        })
        return [`Návrh ${id}: ${summary}`, ...previews, '', CONFIRM_HINT].join(
          '\n',
        )
      }),
  )

  server.registerTool(
    'update_expense',
    {
      title: 'Navrhnout úpravu výdaje',
      description:
        'Připraví návrh úpravy existujícího výdaje (pošli jen to, co se mění). NIC NEZAPÍŠE; zapíše až confirm_proposal. Nové samotné amount zruší původní cizí měnu. Při změně rozdělení pošli celý nový paidFor.',
      inputSchema: expensePatchSchema.extend({
        groupId: groupIdField,
        expenseId: z.string().describe('ID výdaje (z find_expenses).'),
      }),
    },
    ({ groupId, expenseId, ...patch }) =>
      guard(async () => {
        const group = await loadGroup(groupId)
        const existing = await getExpense(group.id, expenseId)
        if (!existing || existing.groupId !== group.id)
          throw new McpUserError(`Výdaj „${expenseId}" ve skupině není.`)
        const categories = await getCategories()
        const input = buildUpdatedExpenseInput(
          group,
          categories,
          existing,
          patch,
        )
        const values = parseExpense(input)
        const summary = `Úprava výdaje „${existing.title}"`
        const { id } = await createProposal({
          groupId: group.id,
          kind: 'UPDATE',
          summary,
          ops: [{ op: 'update', expenseId, input }],
        })
        const before = `${existing.title}: ${formatGroupMoney(existing.amount, group)}, ${formatDate(existing.expenseDate)}, platil ${participantName(group, existing.paidById)}`
        return [
          `Návrh ${id}: ${summary}`,
          `Dřív: ${before}`,
          'Po úpravě:',
          describeValues(group, values, expenseId),
          '',
          CONFIRM_HINT,
        ].join('\n')
      }),
  )

  server.registerTool(
    'delete_expense',
    {
      title: 'Navrhnout smazání výdaje',
      description:
        'Připraví návrh smazání výdaje. NIC NESMAŽE; smaže až confirm_proposal po souhlasu uživatele.',
      inputSchema: z.object({
        groupId: groupIdField,
        expenseId: z.string().describe('ID výdaje (z find_expenses).'),
      }),
    },
    ({ groupId, expenseId }) =>
      guard(async () => {
        const group = await loadGroup(groupId)
        const existing = await getExpense(group.id, expenseId)
        if (!existing || existing.groupId !== group.id)
          throw new McpUserError(`Výdaj „${expenseId}" ve skupině není.`)
        const summary = `Smazání výdaje „${existing.title}"`
        const { id } = await createProposal({
          groupId: group.id,
          kind: 'DELETE',
          summary,
          ops: [{ op: 'delete', expenseId, title: existing.title }],
        })
        return [
          `Návrh ${id}: ${summary}`,
          `• ${existing.title}: ${formatGroupMoney(existing.amount, group)}, ${formatDate(existing.expenseDate)}, platil ${participantName(group, existing.paidById)}`,
          '',
          CONFIRM_HINT.replace('NEZAPSALO', 'NESMAZALO'),
        ].join('\n')
      }),
  )

  server.registerTool(
    'record_reimbursement',
    {
      title: 'Navrhnout vyrovnání dluhu',
      description:
        'Připraví návrh vyrovnání: „from" poslal peníze účastníkovi „to". NIC NEZAPÍŠE; zapíše až confirm_proposal. Podporuje i platbu v cizí měně.',
      inputSchema: z.object({
        groupId: groupIdField,
        from: z.string().describe('Kdo platil (jméno nebo ID).'),
        to: z.string().describe('Komu poslal (jméno nebo ID).'),
        ...moneyFields,
        date: z.string().optional(),
        notes: z.string().max(5000).optional(),
      }),
    },
    ({ groupId, from, to, date, notes, ...money }) =>
      guard(async () => {
        const group = await loadGroup(groupId)
        const categories = await getCategories()
        const fromId = resolveParticipant(group, from)
        const toId = resolveParticipant(group, to)
        if (fromId === toId)
          throw new McpUserError('Plátce a příjemce nesmí být stejný.')
        // Ověří částku a měnu dřív, než se sestaví výdaj.
        resolveMoney(group, money)
        const input = buildNewExpenseInput(
          group,
          categories,
          {
            title: 'Vyrovnání',
            ...money,
            date,
            notes,
            paidBy: fromId,
            paidFor: [{ participant: toId }],
            splitMode: 'EVENLY',
          },
          { isReimbursement: true },
        )
        const values = parseExpense(input)
        const expenseId = randomId()
        const summary = `Vyrovnání ${participantName(group, fromId)} → ${participantName(group, toId)}`
        const { id } = await createProposal({
          groupId: group.id,
          kind: 'REIMBURSEMENT',
          summary,
          ops: [{ op: 'create', expenseId, input }],
        })
        return [
          `Návrh ${id}: ${summary}`,
          describeValues(group, values, expenseId),
          '',
          CONFIRM_HINT,
        ].join('\n')
      }),
  )

  server.registerTool(
    'confirm_proposal',
    {
      title: 'Potvrdit a zapsat návrh',
      description:
        'Zapíše dřív připravený návrh. Volej až po výslovném souhlasu uživatele. Návrh jde potvrdit jen jednou a platí 24 hodin.',
      inputSchema: z.object({
        proposalId: z
          .string()
          .describe(
            'ID návrhu z propose_expenses, update_expense, delete_expense nebo record_reimbursement.',
          ),
      }),
    },
    ({ proposalId }) =>
      guard(async () => {
        const result = await confirmProposal(proposalId.trim())
        return [
          `Hotovo: ${result.summary}`,
          ...result.applied.map((a) => `• ${a}`),
        ].join('\n')
      }),
  )
}
