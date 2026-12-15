import { describe, expect, test } from "bun:test"
import { CARD, CHECKING, SAVINGS, WALLET } from "../test/accounts"
import { recurringItem } from "../test/factories"
import { type CardBills, cardFlows, horizon, project, recurringFlows } from "./cashflow"

const TODAY = "2026-08-14"
const THROUGH = horizon(TODAY)
const CASH = new Set([CHECKING, SAVINGS])

const card = (overrides: Partial<CardBills> = {}): CardBills => ({
  account: CARD,
  lastClosed: { due: "2026-09-09", charges: 1_000, paidOn: null },
  current: { due: "2026-10-09", charges: 200 },
  ...overrides,
})

describe("the horizon", () => {
  test("runs to the end of next month", () => {
    expect(horizon("2026-08-14")).toBe("2026-09-30")
    expect(horizon("2026-12-14")).toBe("2027-01-31")
  })
})

describe("card bills", () => {
  test("an unpaid statement leaves on its due date", () => {
    expect(cardFlows([card()], TODAY, THROUGH)).toEqual([
      { on: "2026-09-09", label: "Card statement", amount: 1_000, kind: "statement" },
    ])
  })

  test("a paid statement leaves nothing more", () => {
    const paid = card({ lastClosed: { due: "2026-08-09", charges: 1_000, paidOn: "2026-08-09" } })
    expect(cardFlows([paid], TODAY, THROUGH)).toEqual([])
  })

  test("an overdue statement with no payment seen is owed today", () => {
    const late = card({ lastClosed: { due: "2026-08-09", charges: 1_000, paidOn: null } })
    expect(cardFlows([late], TODAY, THROUGH)[0]?.on).toBe(TODAY)
  })

  test("the accruing cycle counts what it has so far, when due inside the window", () => {
    const flows = cardFlows(
      [
        card({
          lastClosed: { due: "2026-08-09", charges: 1_000, paidOn: "2026-08-09" },
          current: { due: "2026-09-09", charges: 300 },
        }),
      ],
      TODAY,
      THROUGH
    )
    expect(flows).toEqual([
      { on: "2026-09-09", label: "Card so far", amount: 300, kind: "accruing" },
    ])
  })

  test("but not when it falls due after the window", () => {
    // Due 10/9, the window ends 9/30.
    expect(cardFlows([card()], TODAY, THROUGH).map((f) => f.kind)).toEqual(["statement"])
  })
})

describe("recurring items", () => {
  test("only the dates still to come, on a cash account", () => {
    const rent = recurringItem({
      payee: "A Landlord",
      amount: "2000.0000",
      account_name: CHECKING,
      missing_dates_within_range: ["2026-08-01", "2026-09-01"],
    })
    // 8/1 is in the past: arrived and never linked, most likely. Not counted.
    expect(recurringFlows([rent], CASH, TODAY, THROUGH).flows).toEqual([
      { on: "2026-09-01", label: "A Landlord", amount: 2_000, kind: "recurring" },
    ])
  })

  test("a matched date is not missing, so it is not counted again", () => {
    const salary = recurringItem({
      amount: "-4000.0000",
      account_name: CHECKING,
      expected_dates: ["2026-08-15", "2026-09-15"],
      transactions_within_range: [{ id: 1, date: "2026-08-14" }],
      missing_dates_within_range: ["2026-09-15"],
    })
    const { flows } = recurringFlows([salary], CASH, TODAY, THROUGH)
    expect(flows.map((f) => [f.on, f.amount])).toEqual([["2026-09-15", -4_000]])
  })

  test("items on a card arrive in its statement, so they are not counted here", () => {
    const sub = recurringItem({ account_name: CARD, missing_dates_within_range: ["2026-08-20"] })
    const onWallet = recurringItem({
      account_name: WALLET,
      missing_dates_within_range: ["2026-08-20"],
    })
    expect(recurringFlows([sub, onWallet], CASH, TODAY, THROUGH)).toEqual({
      flows: [],
      unplaced: [],
    })
  })

  test("an item with no account is unplaced, not guessed at", () => {
    const orphan = recurringItem({
      payee: "Somebody",
      amount: "-500.0000",
      account_name: null,
      missing_dates_within_range: ["2026-08-20"],
    })
    expect(recurringFlows([orphan], CASH, TODAY, THROUGH)).toEqual({
      flows: [],
      unplaced: [{ on: "2026-08-20", label: "Somebody", amount: -500, kind: "recurring" }],
    })
  })
})

describe("the low point", () => {
  const flow = (on: string, amount: number) =>
    ({ on, amount, label: on, kind: "recurring" }) as const

  test("is where the balance bottoms out before money comes in", () => {
    const p = project(
      3_000,
      [flow("2026-09-01", -7_000), flow("2026-08-20", 1_000), flow("2026-08-28", 1_500)],
      [],
      TODAY,
      THROUGH
    )
    expect(p.flows.map((f) => f.balance)).toEqual([2_000, 500, 7_500])
    expect(p.low).toEqual({ balance: 500, on: "2026-08-28" })
  })

  test("goes negative when the bills outrun the cash", () => {
    const p = project(1_000, [flow("2026-08-20", 1_500)], [], TODAY, THROUGH)
    expect(p.low).toEqual({ balance: -500, on: "2026-08-20" })
  })

  test("is today when nothing takes the balance lower", () => {
    const p = project(1_000, [flow("2026-09-01", -7_000)], [], TODAY, THROUGH)
    expect(p.low).toEqual({ balance: 1_000, on: TODAY })
  })

  test("assumes the bills clear before the salary on the same day", () => {
    const p = project(
      1_000,
      [flow("2026-09-01", -7_000), flow("2026-09-01", 2_000)],
      [],
      TODAY,
      THROUGH
    )
    expect(p.low).toEqual({ balance: -1_000, on: "2026-09-01" })
  })
})
