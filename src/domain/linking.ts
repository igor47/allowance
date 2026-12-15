/**
 * Which plan item a recurring charge probably belongs to.
 *
 * A charge tagged recurring with no link to a reviewed item is counted by
 * neither the allowance nor the plan (see `unplanned()`). Linking it is one
 * write, and the only hard part is picking the item out of a few dozen, so
 * this ranks them by what a person would look at: does the name read the
 * same, is it the same amount, is it on the same card, and is the item still
 * waiting for this period's charge.
 *
 * A suggestion, never a decision. Nothing here writes, and nothing calls it
 * except the picker a person is looking at. Lunch Money's own matcher already
 * makes these guesses unattended, and the trouble it gets into doing so is why
 * this exists.
 */

import type { LmRecurringItem, LmTransaction } from "../lunchmoney/types"
import { accountNameOf } from "../lunchmoney/types"
import { decodeEntities } from "./budget"

export interface LinkCandidate {
  item: LmRecurringItem
  /** 0–1, for ordering only; the figure means nothing on its own. */
  score: number
  /** Why it ranks where it does, in words, for the picker to show. */
  reasons: string[]
  /** Worth offering up front, rather than only in the full list. */
  suggested: boolean
}

/** How many candidates the picker offers before the full list. */
export const MAX_SUGGESTIONS = 3
const SUGGEST_AT = 0.4

/*
 * Words that turn up in descriptors whatever the merchant is, so two unrelated
 * charges sharing "payment" or "com" are not evidence of anything.
 */
const NOISE = new Set([
  "the",
  "and",
  "inc",
  "llc",
  "com",
  "www",
  "co",
  "corp",
  "payment",
  "autopay",
  "bill",
  "recurring",
  "purchase",
  "pos",
  "debit",
  "online",
  "subscription",
])

function tokens(text: string | null | undefined): Set<string> {
  if (!text) return new Set()
  return new Set(
    decodeEntities(text)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 3 && !NOISE.has(word) && !/^\d+$/.test(word))
  )
}

/**
 * How much two names share, 0–1, as the fraction of the shorter one's words
 * that are in the longer one's.
 *
 * Containment rather than Jaccard, because the two sides are very different
 * lengths: an item called "Prime" against a descriptor reading "Amazon Prime
 * Membership AMZN.COM/BILL WA" shares one word of four, and that one word is
 * the whole name.
 */
export function nameSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  let shared = 0
  for (const word of small) {
    // A prefix either way counts: "netflix" against "netflixcom", "spotify"
    // against "spotifyusa". Three letters is the floor `tokens` already sets.
    if ([...large].some((other) => other.startsWith(word) || word.startsWith(other))) shared++
  }
  return shared / small.size
}

/**
 * 1 within a cent on the dollar, falling to 0 at half or double.
 *
 * Generous on purpose: a plan item that was downgraded, or a bill that moves
 * with usage, is still the item, and the name is what should rule it out.
 */
export function amountSimilarity(charged: number, planned: number): number {
  const a = Math.abs(charged)
  const b = Math.abs(planned)
  if (a === 0 || b === 0) return 0
  const relative = Math.abs(a - b) / Math.max(a, b)
  return relative <= 0.01 ? 1 : Math.max(0, 1 - relative * 2)
}

export function rankLinks(txn: LmTransaction, items: LmRecurringItem[]): LinkCandidate[] {
  const charged = Number.parseFloat(txn.amount)
  const txnNames = new Set([...tokens(txn.payee), ...tokens(txn.original_name)])
  const account = accountNameOf(txn)

  return items
    .filter((item) => !item.is_income)
    .map((item) => {
      const reasons: string[] = []
      const name = nameSimilarity(
        txnNames,
        new Set([...tokens(item.payee), ...tokens(item.description)])
      )
      if (name >= 0.5) reasons.push("name matches")

      const amount = amountSimilarity(charged, Number.parseFloat(item.amount))
      if (amount === 1) reasons.push("same amount")
      else if (amount >= 0.5) reasons.push("similar amount")

      const sameAccount = item.account_name !== null && item.account_name === account
      if (sameAccount) reasons.push(`on ${account}`)

      let score = name * 0.5 + amount * 0.3 + (sameAccount ? 0.2 : 0)

      /*
       * An item that already has this period's charge is a worse home for
       * another — unless the charge is outside the period the item reports
       * on, which says nothing either way. Marked down rather than dropped:
       * a twice-billed month is real, and the person deciding can see it.
       */
      const range = item.expected_range
      const inRange = range !== null && txn.date >= range.start && txn.date <= range.end
      const linked = (item.transactions_within_range ?? []).filter((t) => t.id !== txn.id)
      if (inRange && linked.length > 0) {
        score *= 0.5
        reasons.push("already paid this month")
      } else if (inRange && (item.missing_dates_within_range ?? []).length > 0) {
        reasons.push("still waiting this month")
      }

      return { item, score, reasons, suggested: false }
    })
    .sort((a, b) => b.score - a.score)
    .map((candidate, i) => ({
      ...candidate,
      suggested: i < MAX_SUGGESTIONS && candidate.score >= SUGGEST_AT,
    }))
}
