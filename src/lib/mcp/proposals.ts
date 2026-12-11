import type { Prisma } from '@/generated/prisma/client'
import {
  createExpense,
  deleteExpense,
  getExpense,
  updateExpense,
} from '@/lib/api'
import { McpUserError } from '@/lib/mcp/errors'
import { parseExpense } from '@/lib/mcp/expenseInput'
import { prisma } from '@/lib/prisma'
import { randomId } from '@/lib/random'
import type { ExpenseFormInput } from '@/lib/schemas'

const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000

export type ProposalKind = 'CREATE' | 'UPDATE' | 'DELETE' | 'REIMBURSEMENT'

/** Operace uložená v návrhu. `input` je JSON a při potvrzení se znovu validuje. */
export type ProposalOp =
  | { op: 'create'; expenseId: string; input: ExpenseFormInput }
  | { op: 'update'; expenseId: string; input: ExpenseFormInput }
  | { op: 'delete'; expenseId: string; title: string }

export async function createProposal(args: {
  groupId: string
  kind: ProposalKind
  summary: string
  ops: ProposalOp[]
}): Promise<{ id: string; expiresAt: Date }> {
  const id = randomId()
  const expiresAt = new Date(Date.now() + PROPOSAL_TTL_MS)
  await prisma.mcpProposal.create({
    data: {
      id,
      groupId: args.groupId,
      kind: args.kind,
      summary: args.summary,
      payload: { ops: args.ops } as unknown as Prisma.InputJsonValue,
      expiresAt,
    },
  })
  return { id, expiresAt }
}

function readOps(payload: unknown): ProposalOp[] {
  const ops = (payload as { ops?: ProposalOp[] } | null)?.ops
  if (!Array.isArray(ops)) throw new McpUserError('Návrh je poškozený.')
  return ops
}

/**
 * Potvrdí a zapíše návrh přes funkce z src/lib/api.ts. Návrh se „zabere"
 * atomicky (PENDING → CONFIRMED), takže ho nejde zapsat dvakrát.
 */
export async function confirmProposal(proposalId: string): Promise<{
  groupId: string
  summary: string
  applied: string[]
}> {
  const claimed = await prisma.mcpProposal.updateMany({
    where: {
      id: proposalId,
      status: 'PENDING',
      expiresAt: { gt: new Date() },
    },
    data: { status: 'CONFIRMED' },
  })

  if (claimed.count === 0) {
    const found = await prisma.mcpProposal.findUnique({
      where: { id: proposalId },
    })
    if (!found) throw new McpUserError(`Návrh „${proposalId}" neexistuje.`)
    if (found.status === 'CONFIRMED')
      throw new McpUserError('Tento návrh už byl potvrzen a zapsán.')
    if (found.status === 'FAILED')
      throw new McpUserError(
        `Tento návrh dřív selhal (${found.error ?? 'neznámá chyba'}). Připrav nový.`,
      )
    throw new McpUserError('Návrh vypršel (platí 24 hodin). Připrav nový.')
  }

  const proposal = await prisma.mcpProposal.findUniqueOrThrow({
    where: { id: proposalId },
  })
  const ops = readOps(proposal.payload)
  const applied: string[] = []

  try {
    for (const op of ops) {
      if (op.op === 'create') {
        const values = parseExpense(op.input)
        await createExpense(values, proposal.groupId, undefined, op.expenseId)
        applied.push(`vytvořeno: ${values.title}`)
      } else if (op.op === 'update') {
        const existing = await getExpense(proposal.groupId, op.expenseId)
        if (!existing || existing.groupId !== proposal.groupId)
          throw new McpUserError(`Výdaj ${op.expenseId} už neexistuje.`)
        const values = parseExpense(op.input)
        await updateExpense(proposal.groupId, op.expenseId, values)
        applied.push(`upraveno: ${values.title}`)
      } else {
        const existing = await getExpense(proposal.groupId, op.expenseId)
        if (!existing || existing.groupId !== proposal.groupId)
          throw new McpUserError(`Výdaj ${op.expenseId} už neexistuje.`)
        await deleteExpense(proposal.groupId, op.expenseId)
        applied.push(`smazáno: ${op.title}`)
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await prisma.mcpProposal.update({
      where: { id: proposalId },
      data: { status: 'FAILED', error: message.slice(0, 500) },
    })
    const done = applied.length
      ? ` Už zapsáno: ${applied.join('; ')}.`
      : ' Nic se nezapsalo.'
    throw new McpUserError(`Potvrzení selhalo: ${message}.${done}`)
  }

  return { groupId: proposal.groupId, summary: proposal.summary, applied }
}
