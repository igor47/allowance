/**
 * Where the cash goes between now and the end of next month.
 *
 * The question this answers is the one otherwise done in your head: there is
 * this much in the bank, salary lands on these days, the card bills and the
 * rent leave on those — does the balance dip anywhere uncomfortable before the
 * money comes in? So the figure that matters is not where the balance ends but
 * the **low point**: the least it will hold, and the day it gets there.
 *
 * Three kinds of flow, all of which touch a cash account:
 *
 * - **A closed statement not yet paid**, for its billed charges, on its due
 *   date. The same figure the Due box shows.
 * - **The statement still accruing**, for what it has charged so far, on the
 *   date it will be due. It is a floor rather than a forecast — the cycle has
 *   not closed, and it only grows — but it is the best guess there is, and
 *   leaving it out would read the weeks after an autopay as flush.
 * - **Recurring items on a cash account** — salary, rent, a loan — on each date
 *   Lunch Money still expects them and has not seen them arrive.
 *
 * Recurring items on a *card* are deliberately absent: they reach the bank as
 * part of that card's statement, and counting them too would double them. The
 * cost is that a subscription which has not charged yet is missing from the
 * accruing figure; that is the same floor-not-forecast as above.
 *
 * An item that names no account at all cannot be placed — it might be on a
 * card or in the bank — so it is reported as unplaced rather than guessed at.
 * Wrong small and visible, not wrong invisibly.
 *
 * Positive is money leaving, as everywhere else in the app.
 */

import type { LmRecurringItem } from "../lunchmoney/types"
import { addMonths, endOfMonth, type IsoDate } from "./dates"

export type FlowKind = "statement" | "accruing" | "recurring"

export interface Flow {
  on: IsoDate
  label: string
  /** Positive is money leaving. */
  amount: number
  kind: FlowKind
}

export interface ProjectedFlow extends Flow {
  /** Cash on hand once this flow has landed. */
  balance: number
}

export interface Projection {
  /** Cash on hand today, which the projection starts from. */
  start: number
  through: IsoDate
  /** In date order, outflows before inflows on the same day. */
  flows: ProjectedFlow[]
  /**
   * The least the balance holds, and when. Today's balance on today when
   * nothing takes it lower.
   */
  low: { balance: number; on: IsoDate }
  /** Recurring items expected in the window that name no account. */
  unplaced: Flow[]
}

/** The rest of this month and all of next: always one payday and one round of bills. */
export function horizon(today: IsoDate): IsoDate {
  return endOfMonth(addMonths(today, 1))
}

/** What the projection needs to know about a card, and no more. */
export interface CardBills {
  account: string
  /** The statement that last closed: what it billed, and whether it is paid. */
  lastClosed: { due: IsoDate; charges: number; paidOn: IsoDate | null }
  /** The cycle still open: what it has charged so far, and when it falls due. */
  current: { due: IsoDate; charges: number }
}

/**
 * The card bills that will leave the bank by `through`.
 *
 * A closed statement past its due date with no payment seen is still owed —
 * the autopay is late, or not imported yet — so it lands today rather than
 * vanishing into the past.
 */
export function cardFlows(cards: CardBills[], today: IsoDate, through: IsoDate): Flow[] {
  const flows: Flow[] = []
  for (const card of cards) {
    const { lastClosed, current } = card
    if (lastClosed.paidOn === null && lastClosed.charges !== 0) {
      flows.push({
        on: lastClosed.due < today ? today : lastClosed.due,
        label: `${card.account} statement`,
        amount: lastClosed.charges,
        kind: "statement",
      })
    }
    if (current.charges !== 0 && current.due <= through) {
      flows.push({
        on: current.due,
        label: `${card.account} so far`,
        amount: current.charges,
        kind: "accruing",
      })
    }
  }
  return flows
}

/**
 * Recurring items still expected to hit a cash account by `through`.
 *
 * Reads `missing_dates_within_range`: Lunch Money reports every expected date
 * it has not matched a transaction to, future ones included, which is exactly
 * "still to come". Dates before today are dropped rather than counted — a bill
 * that arrived but was never linked would otherwise be paid twice on paper,
 * and on a salary that error is five figures in the wrong direction.
 */
export function recurringFlows(
  items: LmRecurringItem[],
  cashAccounts: ReadonlySet<string>,
  today: IsoDate,
  through: IsoDate
): { flows: Flow[]; unplaced: Flow[] } {
  const flows: Flow[] = []
  const unplaced: Flow[] = []
  for (const item of items) {
    const onCash = item.account_name !== null && cashAccounts.has(item.account_name)
    if (!onCash && item.account_name !== null) continue
    const target = onCash ? flows : unplaced
    const amount = Number.parseFloat(item.amount)
    const label = item.payee ?? item.description ?? "Recurring item"
    for (const on of item.missing_dates_within_range ?? []) {
      if (on < today || on > through) continue
      target.push({ on, label, amount, kind: "recurring" })
    }
  }
  return { flows, unplaced }
}

/**
 * Run the balance forward and find its lowest point.
 *
 * Outflows go before inflows on the same day. Whether the rent or the salary
 * clears first on the 1st is up to the bank, and the low point is a warning:
 * it should assume the order that makes it lower.
 */
export function project(
  start: number,
  flows: Flow[],
  unplaced: Flow[],
  today: IsoDate,
  through: IsoDate
): Projection {
  const ordered = [...flows].sort((a, b) =>
    a.on === b.on ? b.amount - a.amount : a.on.localeCompare(b.on)
  )
  let balance = start
  let low = { balance: start, on: today }
  const projected = ordered.map((flow) => {
    balance -= flow.amount
    if (balance < low.balance) low = { balance, on: flow.on }
    return { ...flow, balance }
  })
  return {
    start,
    through,
    flows: projected,
    low,
    unplaced: [...unplaced].sort((a, b) => a.on.localeCompare(b.on)),
  }
}
