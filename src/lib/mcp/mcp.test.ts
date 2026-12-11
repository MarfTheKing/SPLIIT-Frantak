import { McpUserError } from '@/lib/mcp/errors'
import {
  buildPaidFor,
  parseExpense,
  resolveMoney,
  type McpGroup,
} from '@/lib/mcp/expenseInput'
import { formatDate, formatMoney, parseDate } from '@/lib/mcp/format'
import { resolveParticipant } from '@/lib/mcp/participants'

const group = {
  id: 'g1',
  name: 'Test',
  currency: 'Kč',
  currencyCode: 'CZK',
  participants: [
    { id: 'p1', name: 'Franťák' },
    { id: 'p2', name: 'Kristýna' },
    { id: 'p3', name: 'Kristián' },
  ],
} as unknown as McpGroup

describe('resolveParticipant', () => {
  it('bere ID, jméno bez diakritiky i jednoznačný začátek', () => {
    expect(resolveParticipant(group, 'p2')).toBe('p2')
    expect(resolveParticipant(group, 'frantak')).toBe('p1')
    expect(resolveParticipant(group, 'KRISTÝNA')).toBe('p2')
    expect(resolveParticipant(group, 'kristy')).toBe('p2')
  })
  it('nejednoznačné jméno vrátí chybu se seznamem jmen', () => {
    expect(() => resolveParticipant(group, 'Krist')).toThrow(
      /Kristýna, Kristián/,
    )
  })
  it('neznámé jméno vrátí chybu se seznamem jmen', () => {
    expect(() => resolveParticipant(group, 'Pepa')).toThrow(McpUserError)
    expect(() => resolveParticipant(group, 'Pepa')).toThrow(/Franťák/)
  })
})

describe('resolveMoney', () => {
  it('částka v měně skupiny → drobné', () => {
    expect(resolveMoney(group, { amount: 249.5 })).toEqual({ amount: 24950 })
  })
  it('cizí měna: částka se dopočítá z kurzu', () => {
    expect(
      resolveMoney(group, {
        originalAmount: 20,
        originalCurrency: 'eur',
        conversionRate: 25.2,
      }),
    ).toEqual({
      amount: 50400,
      originalAmount: 2000,
      originalCurrency: 'EUR',
      conversionRate: 25.2,
    })
  })
  it('cizí měna bez kurzu je chyba', () => {
    expect(() =>
      resolveMoney(group, { originalAmount: 20, originalCurrency: 'EUR' }),
    ).toThrow(/conversionRate/)
  })
  it('explicitní amount se liší o víc než 2 % = chyba, do 2 % projde', () => {
    const base = {
      originalAmount: 20,
      originalCurrency: 'EUR',
      conversionRate: 25,
    }
    expect(() => resolveMoney(group, { ...base, amount: 600 })).toThrow(/2 %/)
    expect(resolveMoney(group, { ...base, amount: 505 }).amount).toBe(50500)
  })
  it('měna shodná s měnou skupiny cizí měnu zahodí', () => {
    expect(
      resolveMoney(group, { amount: 100, originalCurrency: 'CZK' }),
    ).toEqual({ amount: 10000 })
  })
})

describe('rozdělení + validace formulářovým schématem', () => {
  const base = {
    expenseDate: '2026-12-11',
    title: 'Večeře',
    category: 0,
    amount: 30000,
    originalCurrency: '',
    paidBy: 'p1',
    saveDefaultSplittingOptions: false,
    isReimbursement: false,
    documents: [],
    recurrenceRule: 'NONE' as const,
  }

  it('EVENLY dá všem 100', () => {
    expect(
      buildPaidFor(
        group,
        [{ participant: 'p1' }, { participant: 'Kristýna' }],
        'EVENLY',
      ),
    ).toEqual([
      { participant: 'p1', shares: 100 },
      { participant: 'p2', shares: 100 },
    ])
  })
  it('BY_SHARES: 2 podíly = 200', () => {
    expect(
      buildPaidFor(
        group,
        [{ participant: 'p1', value: 2 }, { participant: 'p2' }],
        'BY_SHARES',
      ).map((x) => x.shares),
    ).toEqual([200, 100])
  })
  it('BY_PERCENTAGE: 60 + 40 projde, 60 + 30 ne', () => {
    const ok = buildPaidFor(
      group,
      [
        { participant: 'p1', value: 60 },
        { participant: 'p2', value: 40 },
      ],
      'BY_PERCENTAGE',
    )
    expect(
      parseExpense({
        ...base,
        paidFor: ok,
        splitMode: 'BY_PERCENTAGE',
      }).paidFor.map((x) => x.shares),
    ).toEqual([6000, 4000])
    const bad = buildPaidFor(
      group,
      [
        { participant: 'p1', value: 60 },
        { participant: 'p2', value: 30 },
      ],
      'BY_PERCENTAGE',
    )
    expect(() =>
      parseExpense({ ...base, paidFor: bad, splitMode: 'BY_PERCENTAGE' }),
    ).toThrow(/100 %/)
  })
  it('BY_AMOUNT: částky v drobných, součet musí sedět', () => {
    const ok = buildPaidFor(
      group,
      [
        { participant: 'p1', value: 100 },
        { participant: 'p2', value: 200 },
      ],
      'BY_AMOUNT',
    )
    expect(ok.map((x) => x.shares)).toEqual([10000, 20000])
    expect(
      parseExpense({ ...base, paidFor: ok, splitMode: 'BY_AMOUNT' }).amount,
    ).toBe(30000)
    const bad = buildPaidFor(
      group,
      [
        { participant: 'p1', value: 100 },
        { participant: 'p2', value: 100 },
      ],
      'BY_AMOUNT',
    )
    expect(() =>
      parseExpense({ ...base, paidFor: bad, splitMode: 'BY_AMOUNT' }),
    ).toThrow(/Součet částek/)
  })
  it('duplicitní účastník je chyba', () => {
    expect(() =>
      buildPaidFor(
        group,
        [{ participant: 'p1' }, { participant: 'Franťák' }],
        'EVENLY',
      ),
    ).toThrow(/víckrát/)
  })
})

describe('formát', () => {
  it('čárka, měna a datum dd.mm.rrrr', () => {
    expect(formatMoney(123450, 'CZK').replace(/\s/g, ' ')).toBe('1 234,50 CZK')
    expect(formatDate(parseDate('11.12.2026')!)).toBe('11.12.2026')
    expect(parseDate('2026-02-30')).toBeUndefined()
  })
})
