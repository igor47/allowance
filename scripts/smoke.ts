/**
 * One-shot live fetch, printed as text. For eyeballing whether the numbers the
 * dashboard shows are the numbers the accounts actually hold.
 *
 * Read-only — it never writes a tag. Run through `mise run smoke`.
 */

import { loadConfig } from "../src/config"
import { money } from "../src/components/format"
import { today } from "../src/domain/dates"
import { Cache } from "../src/lunchmoney/cache"
import { HttpLunchMoneyClient } from "../src/lunchmoney/client"
import { DashboardService } from "../src/services/dashboard"

const config = loadConfig()
const client = new HttpLunchMoneyClient({ apiKey: config.lunchMoneyApiKey })
const service = new DashboardService(client, config, new Cache(0))
const dashboard = await service.build(today(config.timezone))

const { allowance, cards, cash } = dashboard
const line = (label: string, value: string) => console.log(`  ${label.padEnd(24)}${value.padStart(12)}`)

console.log(`\nallowance — ${dashboard.today}\n`)
line("Period start", allowance.periodStart)
line("Day", `${allowance.days}`)
line("Budgeted", money(allowance.budget))
line("Spent", money(allowance.spent))
line("Balance", money(allowance.balance))
line("Actual per day", money(allowance.spent / allowance.days))

console.log(`\ncash\n`)
for (const account of cash.accounts) line(account.name, money(account.balance))
line("Total", money(cash.total))

// Per card, never summed: the reconciliation is the one figure that must not
// be added across cards. See `StatementCheck`.
for (const card of cards) {
  console.log(`\n${card.account}\n`)
  line(
    `Due ${card.lastClosed.due}`,
    `${money(card.lastClosed.total.net)}${card.lastClosed.paidOn ? ` paid ${card.lastClosed.paidOn}` : ""}`
  )
  line(`Accruing since ${card.current.start}`, money(card.current.total.net))
  if (card.reported !== null) line("Bank reports owed", money(card.reported))

  const { reconciliation: rec } = card.settled
  console.log(
    `\nstatement ${card.settled.start}..${card.settled.end}, settled ${rec.paidOn ?? "—"}\n`
  )
  line("We reconstructed", money(rec.billed))
  if (rec.expected !== rec.billed) {
    const label = rec.basis === "at-close" ? "Credits in the cycle" : "Credits since last paid"
    line(label, money(rec.expected - rec.billed))
  }
  line("Autopay debited", rec.paid === null ? "not yet" : money(rec.paid))
  if (rec.delta !== null) line("Difference", `${rec.agrees ? "" : "! "}${money(rec.delta)}`)
}

const { cashflow } = dashboard
console.log(`\ncashflow through ${cashflow.through}\n`)
line(dashboard.today, money(cashflow.start))
for (const f of cashflow.flows)
  console.log(`  ${f.on}  ${f.label.slice(0, 30).padEnd(30)}${money(-f.amount).padStart(10)}${money(f.balance).padStart(10)}`)
line(`Low ${cashflow.low.on}`, money(cashflow.low.balance))
for (const f of cashflow.unplaced) line(`Unplaced ${f.on}`, `${f.label} ${money(-f.amount)}`)

console.log(`\nreview\n`)
line("Needs review", `${dashboard.needsReview}`)
line("In period", `${dashboard.transactions.length}`)
if (dashboard.unknownAccounts.length > 0) line("Unknown accounts", dashboard.unknownAccounts.join(", "))
console.log()
