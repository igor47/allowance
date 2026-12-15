/**
 * What the credit card is going to cost, split into "already committed" and
 * "still accruing".
 *
 * This is a different question from the allowance: the bill includes recurring
 * and irregular charges too, so it ignores the tag buckets entirely and sums
 * everything on the card except payments.
 *
 * Cycles are bucketed by *posted* date, not the Lunch Money date. Lunch Money
 * reports Plaid's authorized date — when the card was swiped — and the issuer
 * bills on the date the charge posts, one or two days later. Using the posted
 * date matches the statement exactly, and `reconcile()` below re-checks that
 * against the issuer every month. Using the Lunch Money date is off by a few
 * hundred dollars a month.
 *
 * Which account is the card is configuration: every function here takes the
 * display name, and `statementAccount()` in `policy.ts` is where it comes from.
 */

import { postedDate } from "../lunchmoney/details"
import type { LmTransaction } from "../lunchmoney/types"
import { accountNameOf } from "../lunchmoney/types"
import type { Cycle } from "./cycle"
import { addDays, addMonths, type IsoDate } from "./dates"
import { isCardPayment, type TransferCategories, type TransferIndex } from "./policy"

export interface CycleTotal {
  charges: number
  credits: number
  net: number
  count: number
}

const EMPTY: CycleTotal = { charges: 0, credits: 0, net: 0, count: 0 }

/**
 * The statement bills everything actually charged. Lunch Money's exclude flag
 * and category are not consulted — a $196 hotel deposit is on the bill whether
 * or not it got filed as a transfer — so only payments are taken out.
 */
/**
 * Something bought with the card, as opposed to a payment against its balance.
 *
 * Two ways to be a payment, and the second is not redundant. The category is
 * the stated answer, and it is the only one available when the far leg is
 * outside the window. But on the *card* side the category is unreliable — the
 * row Lunch Money files as "Credit card payment" is usually the bank debit,
 * while the card's own credit arrives as a transfer or as income — so a leg
 * matched to an equal and opposite debit on another account we own is a
 * payment regardless of what it was called.
 *
 * Without the second test a smoke run showed the month's bill as $705 against
 * a reported balance of five figures: the autopay credit had stopped being
 * excluded and was netting itself out of the cycle.
 */
export function isCardCharge(
  txn: LmTransaction,
  account: string,
  categories: TransferCategories,
  transfers?: TransferIndex
): boolean {
  if (accountNameOf(txn) !== account) return false
  return !isCardPayment(txn, categories) && !transfers?.has(txn.id)
}

export function cycleTotal(
  txns: LmTransaction[],
  start: IsoDate,
  end: IsoDate,
  account: string,
  categories: TransferCategories,
  transfers?: TransferIndex
): CycleTotal {
  const total = { ...EMPTY }
  for (const txn of txns) {
    const posted = postedDate(txn)
    if (posted < start || posted > end) continue
    if (!isCardCharge(txn, account, categories, transfers)) continue
    const amount = Number.parseFloat(txn.amount)
    if (amount > 0) total.charges += amount
    else total.credits += amount
    total.net += amount
    total.count += 1
  }
  return total
}

/**
 * Checking the reconstruction against the issuer, every month, forever.
 *
 * `cycleTotal()` rebuilds a statement Lunch Money does not store, and until now
 * that reconstruction was validated once, by hand, against a downloaded PDF.
 * A number quietly wrong by a few hundred dollars is exactly the sort of thing
 * that goes unnoticed for months, so it is worth an oracle that is not us.
 *
 * The oracle is already in the data. Statements are paid in full, so the
 * autopay the issuer debits *is* the issuer stating what the statement came
 * to. Their own identity for a statement is
 *
 *     NewBalance = PreviousBalance − Payments − Credits + Purchases
 *
 * and when the previous balance clears, `NewBalance == Purchases`. What the
 * autopay then debits depends on the issuer, and there are two kinds.
 *
 * One pays the balance *as of the day it runs*, and so takes every credit
 * that posted since the debit before it:
 *
 *     purchases(cycle) + credits posted after the previous payment, up to this one
 *       == the payment that settled it
 *
 * This comment used to say "credits posted between the close and the payment",
 * which is right only when no credit posts inside the cycle after the previous
 * autopay. The counterexample was a $160 refund posted two days after the
 * previous debit and three days before the close: it came off the statement,
 * and so off the autopay, and the check reported it as a shortfall. Bounding at
 * the previous payment rather than the close also says where a credit that
 * posts after the close goes: into this debit, and not into the next one,
 * although it sits inside the next cycle. Verified against three consecutive
 * real statements, to the penny, including both of those.
 *
 * The other debits the statement balance as printed, whatever has happened
 * since. This comment used to say the first kind was the only kind. The
 * counterexample was a second card, from a different issuer, on which two
 * rewards credits posted three days after the close and the autopay ignored
 * them: it matched the cycle to the cent without them and was reported as a
 * discrepancy of exactly their sum. On such a card a credit waits for the
 * statement it posts in, so
 *
 *     purchases(cycle) + credits posted inside the cycle
 *       == the payment that settled it
 *
 * which is `cycleTotal().net`. `reconcile()` accepts either, and says which in
 * `basis`. Nothing in the feed says which kind a card is, and a config key for
 * it would be a question nobody can answer until the month it matters. The
 * price is a second way to agree by accident — an error equal to the cent to
 * that cycle's credits — which is a fair trade against a warning that fires
 * every time a refund lands in the gap.
 *
 * Two honest limits. It only means anything while the balance is paid in full —
 * a partial payment carries no information about the bill's size — so a
 * mismatch is reported as information rather than as an error. And it lags a
 * cycle: this is a drift detector, not a live figure.
 */

/** A payment can post a day early when the due date falls on a weekend. */
const PAYMENT_SLACK_DAYS = 3

/** Floating-point sums of hundreds of decimals; agreement means to the cent. */
const A_CENT = 0.005

export interface Reconciliation {
  /**
   * Whether the comparison could be made at all.
   *
   * False when the data does not reach back far enough to reconstruct the
   * statement — browsing a month near the start of the linked history, where
   * the payment is visible but the charges it settled are not. Reporting that
   * as a five-figure discrepancy is the one failure this must never have.
   */
  checkable: boolean
  /** What we say the statement billed: the cycle's purchases. */
  billed: number
  /**
   * Credits that landed after the previous payment and by the time this one
   * ran — what an issuer that debits the balance on the day takes off. Negative.
   */
  creditsSincePayment: number
  /**
   * Which of the two kinds of issuer `expected` was worked out for: one that
   * debits the balance as it stands on the day, or one that debits the
   * statement as it closed. Whichever the payment is nearer to — see above.
   */
  basis: "at-debit" | "at-close"
  /** What the autopay should therefore have been. */
  expected: number
  /** What actually left, positive. Null until the payment lands. */
  paid: number | null
  paidOn: IsoDate | null
  /** expected − paid. Zero while the reconstruction is right. */
  delta: number | null
  /** True when they agree to the cent, or when there is nothing to compare. */
  agrees: boolean
}

export interface ReconcileOptions {
  /** The card's display name. Required: there is no default card any more. */
  account: string
  /** Which categories mark the settling payment. */
  categories: TransferCategories
  /**
   * Matched transfer legs, from `findTransfers()`. The card's own side of an
   * autopay is routinely categorised as something other than a payment, and
   * its partner on the bank account is what identifies it.
   */
  transfers?: TransferIndex
  /**
   * The earliest date the caller asked the API for.
   *
   * Given, the data is checked for actually reaching that far back. A window
   * that runs past the start of the linked history returns "not checkable"
   * rather than reporting the whole statement as missing — which is what a
   * past month near the edge of the history would otherwise do.
   */
  windowStart?: IsoDate
}

/** A payment is a credit to the card. A charge matched to a credit elsewhere
 * is still a charge, and counting it here would shrink what was paid. */
function isSettlingPayment(
  t: LmTransaction,
  categories: TransferCategories,
  transfers?: TransferIndex
): boolean {
  return Number.parseFloat(t.amount) < 0 && (isCardPayment(t, categories) || !!transfers?.has(t.id))
}

/*
 * The window this statement's payment must fall in.
 *
 * It runs a little past the due date, and opens at whichever is later of the
 * close and a month before the due date. That second bound is the one that
 * matters, and the comment here used to deny it was needed: it claimed a
 * neighbouring cycle's payment could not be caught, "because those are a
 * month apart and this window is under a week".
 *
 * The window is only under a week when the grace period is. `[accounts]`
 * spells `due_day` as a day of the *following* month, so a card closing on
 * the 5th and debiting on the 10th has a 36-day grace — and then the window
 * opened on the 5th and swallowed the previous statement's payment on the
 * 10th as well as its own. Two statements were summed and reported as one,
 * which reads as a discrepancy the size of a whole month's bill. A demo card
 * configured exactly that way is how this surfaced.
 *
 * Cycles are monthly, so a payment more than a month before this statement's
 * due date settled the statement before it, whatever the grace period.
 * Exclusive at the start, inclusive at the end.
 */
function paymentWindow(cycle: Cycle): { start: IsoDate; end: IsoDate } {
  const previousDue = addMonths(cycle.due, -1)
  return {
    start: cycle.end > previousDue ? cycle.end : previousDue,
    end: addDays(cycle.due, PAYMENT_SLACK_DAYS),
  }
}

/**
 * The payment that settled a statement, or null while none has landed.
 *
 * Separate from `reconcile()` because "has this been paid?" must not depend on
 * whether the history reaches back far enough to rebuild the statement: the
 * Due box asks it of the statement that has just closed, and a paid bill
 * shown as owed is the bug this exists to fix. Statements are paid in full —
 * see `reconcile()` — so any settling payment in the window settles it.
 */
export function settlement(
  txns: LmTransaction[],
  cycle: Cycle,
  options: Pick<ReconcileOptions, "account" | "categories" | "transfers">
): { paid: number; paidOn: IsoDate } | null {
  const { account, categories, transfers } = options
  const window = paymentWindow(cycle)
  const payments = txns.filter((t) => {
    if (accountNameOf(t) !== account) return false
    const posted = postedDate(t)
    if (posted <= window.start || posted > window.end) return false
    return isSettlingPayment(t, categories, transfers)
  })
  if (payments.length === 0) return null
  return {
    paid: -payments.reduce((sum, t) => sum + Number.parseFloat(t.amount), 0),
    paidOn: payments.map(postedDate).sort().at(-1) as IsoDate,
  }
}

export function reconcile(
  txns: LmTransaction[],
  cycle: Cycle,
  options: ReconcileOptions
): Reconciliation {
  const { account, categories, transfers } = options
  const onCard = txns.filter((t) => accountNameOf(t) === account)
  const total = cycleTotal(txns, cycle.start, cycle.end, account, categories, transfers)
  const billed = total.charges

  const unchecked: Reconciliation = {
    checkable: false,
    billed,
    creditsSincePayment: 0,
    basis: "at-debit",
    expected: billed,
    paid: null,
    paidOn: null,
    delta: null,
    agrees: true,
  }
  // Across every account there is something in any given few days, so the
  // oldest row we hold is a fair reading of how far the history actually goes.
  if (options.windowStart !== undefined) {
    const earliest = txns.reduce<string | null>(
      (min, t) => (min === null || t.date < min ? t.date : min),
      null
    )
    if (earliest === null || earliest > cycle.start) return unchecked
  }

  const settled = settlement(txns, cycle, options)
  // Not yet due, or not yet imported. Either way there is nothing to compare.
  if (settled === null) return unchecked
  const { paid, paidOn } = settled
  const isPayment = (t: LmTransaction) => isSettlingPayment(t, categories, transfers)
  const previousDue = addMonths(cycle.due, -1)
  const windowStart = paymentWindow(cycle).start

  /*
   * When the previous statement's payment ran. A credit up to then went to
   * that debit. Where it is not in the data — the window starts after it, or
   * the feed missed it — its due date stands in, which is where it lands
   * almost every month.
   */
  const previousPaidOn =
    onCard
      .filter((t) => {
        const posted = postedDate(t)
        return posted > addDays(previousDue, -PAYMENT_SLACK_DAYS) && posted <= windowStart
      })
      .filter(isPayment)
      .map(postedDate)
      .sort()
      .at(-1) ?? previousDue

  // Only credits that had actually landed by the time the debit ran: a refund
  // that posts the day after cannot have reduced it.
  const creditsSincePayment = onCard.reduce((sum, t) => {
    const posted = postedDate(t)
    if (posted <= previousPaidOn || posted > paidOn) return sum
    if (isCardPayment(t, categories) || transfers?.has(t.id)) return sum
    const amount = Number.parseFloat(t.amount)
    return amount < 0 ? sum + amount : sum
  }, 0)

  // Rounded to the cent, and past negative zero: summing hundreds of decimals
  // leaves a residue that formats as "-$0", which reads as a discrepancy.
  const off = (expected: number) => (Math.round((expected - paid) * 100) || 0) / 100
  const atDebit = billed + creditsSincePayment
  const atClose = total.net
  // Whichever the issuer's own figure is nearer to. A tie — no credits at all,
  // almost every month — reads as the first kind, which changes nothing.
  const basis = Math.abs(off(atClose)) < Math.abs(off(atDebit)) ? "at-close" : "at-debit"
  const expected = basis === "at-close" ? atClose : atDebit
  const delta = off(expected)
  return {
    checkable: true,
    billed,
    creditsSincePayment,
    basis,
    expected,
    paid,
    paidOn,
    delta,
    agrees: Math.abs(delta) < A_CENT,
  }
}
