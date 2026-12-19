import { describe, expect, test } from "bun:test"
import { CARD, CHECKING, SAVINGS, TEST_ACCOUNTS, WALLET } from "../test/accounts"
import { txn } from "../test/factories"
import { dashboard, visit } from "../test/page"
import { aWorld } from "../test/world"

/**
 * The month every test in this file starts from unless it says otherwise.
 *
 * A thunk rather than a constant, so each example gets a fresh world and no
 * test can leave a tag behind for the next one. Round numbers throughout: at
 * $200/day over 14 days the budget is $2,800, so the arithmetic in every
 * assertion below can be done in your head.
 *
 * $400 counts — the two untagged card charges. The utility is tagged
 * `recurring`, rent is on a fixed account, and the salary is a deposit, so
 * none of those three touch the balance.
 */
const august = () =>
  aWorld({ today: "2026-08-14" })
    .account(CARD, { balance: "1200.00" })
    .account(CHECKING, { balance: "5000.00" })
    .account(SAVINGS, { balance: "2000.00" })
    .deposit({ on: "2026-08-01", amount: 4_000, payee: "PAYROLL" })
    .charge({ on: "2026-08-03", amount: 100, payee: "A Grocer" })
    .charge({ on: "2026-08-08", amount: 300, payee: "A Restaurant" })
    .charge({ on: "2026-08-10", amount: 60, payee: "A Utility", tags: ["recurring"] })
    .charge({
      on: "2026-08-12",
      amount: 5_000,
      account: CHECKING,
      payee: "A Landlord",
      category: "Rent",
    })

describe("dashboard", () => {
  test("renders the allowance", async () => {
    const page = await dashboard(august())
    // $2,800 budgeted over fourteen days, $400 of it spent.
    expect(page.hero).toBe("$2,400")
    expect(page.title).toBe("allowance · August 2026")
  })

  test("shows cash, the closed statement, and what is accruing", async () => {
    const page = await dashboard(august())
    // The due date moved out of the label and into the detail when the box
    // learned to sum across cards: two cards have two due dates, and one
    // label cannot carry both.
    expect(page.statLabels).toEqual(["Cash on hand", "Due", "Accruing now"])
    // The card is a credit account and is not cash; the two bank accounts are.
    expect(page.stats[0]?.value).toBe("$7,000")
    // Everything on the card in the 7/13-8/12 cycle, tagged or not.
    expect(page.stats[1]?.value).toBe("$460")
    expect(page.stats[1]?.detail).toBe("$460 on 9/9")
    expect(page.stats[2]?.value).toBe("$0")
  })

  test("a hand-kept account is cash on hand, and a hand-kept card has a balance", async () => {
    // A household with no Plaid link at all keeps every account by hand. Its
    // checking balance is still cash, and its card's balance is still the
    // figure the reconciliation line is checked against; reading only
    // `plaid_accounts` showed such a household "$0" and no issuer figure.
    const page = await dashboard(
      august()
        .account(CHECKING, { balance: "1200.00", source: "manual" })
        .account(SAVINGS, { balance: "800.00", source: "manual" })
        .account(CARD, { balance: "460.00", source: "manual" })
    )
    expect(page.stats[0]?.value).toBe("$2,000")
    expect(page.stats[2]?.detail).toContain("$460 on the card")
  })

  test("two cards sum into one set of boxes, each due date named", async () => {
    /*
     * The arrangement a couple actually has: a card each, on different
     * cycles. Every figure is a total; the dates are not, so Due lists one
     * section per due date rather than picking a winner. Before this the
     * second card was silently absent from all three boxes.
     */
    const twoCards = aWorld({
      today: "2026-08-14",
      config: {
        accounts: {
          ...TEST_ACCOUNTS,
          [WALLET]: { policy: "spending", statement: { closeDay: 20, dueDay: 15 } },
        },
      },
    })
      .account(CARD, { balance: "300.00" })
      .account(WALLET, { balance: "200.00" })
      // The cycles are staggered, which is the whole point: on 8/14 the Card's
      // last statement closed 8/12 and debits 9/9, while the Wallet's closed
      // 7/20 and debits 8/15. One label could not have said both.
      .charge({ on: "2026-08-04", amount: 100, account: CARD })
      .charge({ on: "2026-07-15", amount: 40, account: WALLET })
      // Still accruing on the Wallet: its open cycle runs 7/21–8/20.
      .charge({ on: "2026-08-06", amount: 25, account: WALLET })

    const page = await dashboard(twoCards)
    expect(page.statLabels).toEqual(["Cash on hand", "Due", "Accruing now"])
    expect(page.stats[1]?.value).toBe("$140")
    // Soonest first, and each figure carries the day it actually debits.
    expect(page.stats[1]?.detail).toBe("$40 on 8/15 · $100 on 9/9")
    expect(page.stats[2]?.value).toBe("$25")
    // Both balances summed, and the earlier of the two closing dates.
    expect(page.stats[2]?.detail).toContain("$500 on the cards")
    expect(page.stats[2]?.detail).toContain("Aug 20")
  })

  describe("between the autopay and the next close", () => {
    /*
     * The Card's 6/13–7/12 statement is due 8/9 and the next one closes 8/12,
     * so on 8/11 the statement that last closed has already been paid. Due
     * used to keep showing it until the close — "$1,000 on 8/9", read two days
     * after the $1,000 left.
     */
    const paidOff = (paid: number) =>
      aWorld({ today: "2026-08-11" })
        .account(CARD, { balance: "0.00" })
        // Predates the cycle, so the history reaches back far enough to check.
        .charge({ on: "2026-06-09", amount: 0.01, payee: "An Older Charge" })
        .charge({ on: "2026-06-20", amount: 1_000, payee: "An Earlier Charge" })
        .autopay({ on: "2026-08-09", amount: paid, from: CHECKING })

    test("a paid statement is no longer due", async () => {
      const page = await dashboard(paidOff(1_000))
      expect(page.stats[1]?.value).toBe("$0")
      expect(page.stats[1]?.detail).toBe("")
    })

    test("it is still due until the payment lands", async () => {
      const page = await dashboard(
        aWorld({ today: "2026-08-11" })
          .account(CARD, { balance: "1000.00" })
          .charge({ on: "2026-06-20", amount: 1_000, payee: "An Earlier Charge" })
      )
      expect(page.stats[1]?.value).toBe("$1,000")
      expect(page.stats[1]?.detail).toBe("$1,000 on 8/9")
    })

    test("the statement check moves onto the statement just paid", async () => {
      // Checked against the one before, a wrong reconstruction of this one
      // would wait a month to be noticed.
      const page = await dashboard(paidOff(1_300))
      const banner = page.banners.join(" ")
      expect(banner).toContain("settled for $1,300.00")
      expect(banner).toContain("reconstructed $1,000.00")
    })
  })

  test("an overspent month reads as a negative balance", async () => {
    const page = await dashboard(august().charge({ on: "2026-08-06", amount: 3_000 }))
    expect(page.hero).toBe("-$600")
  })

  test("defaults to the review queue", async () => {
    const page = await dashboard(august())
    expect(page.activeView).toBe("Needs review")
    // Two untagged card charges and the untagged rent. The salary is a deposit
    // and the utility is tagged, so neither is a question anyone needs asked.
    expect(page.rows).toHaveLength(3)
    expect(page.rows.every((r) => r.unreviewed)).toBe(true)
    expect(page.reviewCount).toBe(3)
  })

  test("every row says which bucket it landed in and why", async () => {
    const page = await dashboard(august())
    const rows = (await page.filter("all")).rows
    expect(rows.map((r) => r.payee)).toEqual([
      "A Landlord",
      "A Utility",
      "A Restaurant",
      "A Grocer",
      "PAYROLL",
    ])
    expect(rows.map((r) => r.badge)).toEqual([
      "unclassified",
      "recurring",
      "spending",
      "spending",
      "deposit",
    ])
    // A verdict somebody tagged is solid; one the app worked out is outlined.
    expect(rows[1]?.inferred).toBe(false)
    expect(rows[3]?.inferred).toBe(true)
    // Neither prints a reason: the pill and the account chip have said it.
    expect(rows[1]?.reason).toBe("")
    expect(rows[3]?.reason).toBe("")
    // Every row names its account, including the statement card's own.
    expect(rows[0]?.account).toBe(CHECKING)
    expect(rows[3]?.account).toBe(CARD)
  })

  test("a reason that names evidence is still printed", async () => {
    // The restated ones go; the ones that point at something outside the row
    // stay, because no arrangement of pills can say which account the other
    // half of a movement landed on.
    const page = await dashboard(
      august().transfer({ on: "2026-08-11", amount: 300, from: CHECKING, to: SAVINGS }),
      "?filter=all"
    )
    const legs = page.rows.filter((r) => r.badge === "transfer")
    expect(legs).toHaveLength(2)
    // Each leg names the other, which is exactly the fact a pill cannot carry.
    expect(legs.map((l) => l.reason).join(" ")).toContain(CHECKING)
    expect(legs.map((l) => l.reason).join(" ")).toContain(SAVINGS)
    expect(legs.every((l) => l.inferred)).toBe(true)
  })

  test("a dimmed row is one that does not count, whichever way the money went", async () => {
    // Both legs of a move are dimmed alike. The arriving one used to stay
    // bright only because it was a credit, which made two halves of one
    // transfer look like different kinds of thing.
    const page = await dashboard(
      august().transfer({ on: "2026-08-11", amount: 300, from: CHECKING, to: SAVINGS }),
      "?filter=all"
    )
    const legs = page.rows.filter((r) => r.badge === "transfer")
    expect(legs.map((l) => l.notCounted)).toEqual([true, true])
    // Payroll does not count either, and stays bright: money arriving is the
    // one thing on this list worth seeing that is not spending.
    expect(page.rows.find((r) => r.payee === "PAYROLL")?.notCounted).toBe(false)
    expect(page.rows.find((r) => r.payee === "A Grocer")?.notCounted).toBe(false)
  })

  test("the statement total includes charges that posted after the cycle opened", async () => {
    // The API filters on the authorized date while the cycle is bucketed on the
    // posted date, so the fetch window has to reach back past the cycle start
    // or a charge swiped on the 12th and posted on the 13th goes missing.
    const world = august().charge({
      on: "2026-07-12",
      amount: 250,
      payee: "A Late Poster",
      posted: "2026-07-13",
    })
    expect((await dashboard(world)).stats[1]?.value).toBe("$710")
  })

  test("a charge Lunch Money excluded is still on the bill", async () => {
    const world = august().charge({
      on: "2026-08-04",
      amount: 200,
      payee: "A Hotel",
      category: "Payment, Transfer",
      excluded: true,
    })
    expect((await dashboard(world)).stats[1]?.value).toBe("$660")
  })

  test("filters narrow the feed", async () => {
    const page = await dashboard(august())
    expect((await page.filter("all")).rows).toHaveLength(5)
    expect((await page.filter("spending")).rows.map((r) => r.payee)).toEqual([
      "A Restaurant",
      "A Grocer",
    ])
    expect((await page.filter("fixed")).rows.map((r) => r.payee)).toEqual([
      "A Landlord",
      "A Utility",
    ])
  })

  test("the summary line totals the filter, and the part that counts", async () => {
    // $5,000 rent + $60 utility + $400 of card charges − $4,000 of salary.
    // Both figures always show: hiding "against the allowance" when it equalled
    // the total made two filters look like they measured different things.
    const page = await dashboard(august())
    expect((await page.filter("all")).summary).toBe(
      "5 transactions · $1,460 total · $400 against the allowance"
    )
  })

  test("an unrecognised filter falls back to the review queue", async () => {
    expect((await dashboard(august(), "?filter=nonsense")).activeView).toBe("Needs review")
  })

  test("a filter with nothing in it says so", async () => {
    expect((await dashboard(august(), "?who=alex")).empty).toBe(true)
  })

  test("an account with no policy is called out rather than silently dropped", async () => {
    const world = august()
    world.transactions.push(
      txn({
        date: "2026-08-06",
        amount: "500.00",
        account_display_name: "A Savings Account",
        plaid_account_display_name: "A Savings Account",
      })
    )
    const page = await dashboard(world)
    expect(page.banners.join(" ")).toContain("no policy for A Savings Account")
  })

  test("says what the config loader warned about, where someone will see it", async () => {
    const warning = "rollover_cap_days no longer does anything"
    const page = await dashboard(aWorld({ today: "2026-08-14", config: { warnings: [warning] } }))
    expect(page.banners).toContain(warning)
  })

  test("and says nothing when it did not", async () => {
    expect((await dashboard(august())).banners).toEqual([])
  })
})

describe("tagging", () => {
  const anUntaggedCharge = (world: ReturnType<typeof august>) =>
    world.transactions.find((t) => t.payee === "A Restaurant")?.id as number

  test("tagging recurring removes the charge from the allowance", async () => {
    const world = august()
    const id = anUntaggedCharge(world)
    const session = visit(world)

    expect((await session.dashboard()).hero).toBe("$2,400")
    const result = await session.tag(id, "recurring")

    expect(result.status).toBe(200)
    expect(session.client.writes).toEqual([{ transactionId: id, tags: ["recurring"] }])
    expect(result.row?.badge).toBe("recurring")
    // Solid now: a person said so, which is the whole difference the outline
    // exists to show.
    expect(result.row?.inferred).toBe(false)
    // The row comes back, and the summary is swapped out of band alongside it.
    expect(result.swapsOutOfBand).toEqual(["review-count", "allowance", "boxes"])
    // Including the review badge: the queue is one shorter than it was, and
    // saying so is the whole point of putting a number on that chip.
    expect(result.reviewCount).toBe(2)
    expect(result.hero).toBe("$2,700")
  })

  test("the response survives the browser's table parsing", async () => {
    // A tag response opens with a <tr>, so the browser parses all of it as
    // table content. When the boxes sat beside the row rather than in a
    // <template>, the cashflow table in Cash on hand broke out of them and
    // swapped its rows into the transaction list under the clicked one.
    const world = august()
    const session = visit(world)
    const parsed = (await session.tag(anUntaggedCharge(world), "recurring")).inTheBrowser
    expect(parsed.rows).toBe(1)
    expect(parsed.swapsOutOfBand).toEqual(["review-count", "allowance", "boxes"])
    expect(parsed.cashflowRows).toBeGreaterThan(0)
  })

  test("clicking the same tag again un-tags it", async () => {
    const world = august()
    const id = world.transactions.find((t) => t.payee === "A Utility")?.id as number
    const session = visit(world)
    const result = await session.tag(id, "recurring")
    expect(session.client.writes).toEqual([{ transactionId: id, tags: [] }])
    expect(result.row?.badge).toBe("spending")
  })

  test("a click that arrives twice does not undo itself", async () => {
    // Each button says which way it means, so the second of a double click —
    // sent before the first came back — asks for the same thing again.
    const world = august()
    const id = anUntaggedCharge(world)
    const session = visit(world)
    await session.tag(id, "recurring", "&set=on")
    const result = await session.tag(id, "recurring", "&set=on")
    expect(session.client.writes.at(-1)?.tags).toEqual(["recurring"])
    expect(result.row?.badge).toBe("recurring")
  })

  describe("Lunch Money's own reviewed flag", () => {
    test("goes on with a classifying tag", async () => {
      const world = august()
      const id = anUntaggedCharge(world)
      const session = visit(world)
      await session.tag(id, "spending", "&set=on")
      expect(session.client.statuses.get(id)).toBe("reviewed")
    })

    // The row is back in this app's queue, so a tick in Lunch Money would
    // say the opposite of what the list does.
    test("comes off with it", async () => {
      const world = august()
      const id = world.transactions.find((t) => t.payee === "A Utility")?.id as number
      const session = visit(world)
      await session.tag(id, "recurring", "&set=off")
      expect(session.client.statuses.get(id)).toBe("unreviewed")
    })

    test("is left alone by a person tag", async () => {
      const world = august()
      const id = anUntaggedCharge(world)
      const session = visit(world)
      await session.tag(id, "sam", "&set=on")
      expect(session.client.statuses.has(id)).toBe(false)
    })

    // Lunch Money reports a pending row as unreviewed whatever it is told.
    test("is not written to a pending row", async () => {
      const world = august().charge({
        on: "2026-08-13",
        amount: 20,
        payee: "A Bakery",
        pending: true,
      })
      const id = world.transactions.find((t) => t.payee === "A Bakery")?.id as number
      const session = visit(world)
      await session.tag(id, "spending", "&set=on")
      expect(session.client.writes.at(-1)).toEqual({ transactionId: id, tags: ["spending"] })
      expect(session.client.statuses.has(id)).toBe(false)
    })
  })

  test("classifying tags are mutually exclusive", async () => {
    const world = august()
    const session = visit(world)
    const id = world.transactions.find((t) => t.payee === "A Utility")?.id as number
    await session.tag(id, "irregular")
    expect(session.client.writes.at(-1)?.tags).toEqual(["irregular"])
  })

  test("person tags leave the classification alone", async () => {
    const world = august()
    const id = anUntaggedCharge(world)
    const session = visit(world)

    expect((await session.dashboard("?filter=sam")).rows).toHaveLength(0)
    await session.tag(id, "sam")
    expect(session.client.writes.at(-1)?.tags).toEqual(["sam"])

    const after = await session.dashboard("?filter=sam")
    expect(after.rows.map((r) => r.payee)).toEqual(["A Restaurant"])
    // Still counting, still unreviewed: who spent it is a separate question.
    expect(after.rows[0]?.badge).toBe("spending")
    expect(after.rows[0]?.unreviewed).toBe(true)
  })

  test("unknown tags are refused before any write", async () => {
    const world = august()
    const session = visit(world)
    const response = await session.post(
      `/transactions/${anUntaggedCharge(world)}/tag?tag=groceries`
    )
    expect(response.status).toBe(400)
    expect(session.client.writes).toEqual([])
  })

  test("a transaction outside the period is not taggable", async () => {
    const session = visit(august())
    expect((await session.post("/transactions/999999/tag?tag=spending")).status).toBe(404)
  })

  test("a row keeps its shape whether or not it is tagged", async () => {
    // Tagging changes the reason text, and letting that reflow the row made the
    // rest of the list jump under the cursor between clicks.
    const world = august()
    const id = anUntaggedCharge(world)
    const session = visit(world)

    const before = (await session.dashboard("?filter=all")).row(id)
    await session.tag(id, "spending")
    const after = (await session.dashboard("?filter=all")).row(id)

    expect(before?.taggable).toBe(true)
    expect(after?.date).toBe(before?.date)
    expect(after?.payee).toBe(before?.payee)
    expect(after?.amount).toBe(before?.amount)
    expect(after?.taggable).toBe(before?.taggable)
    // What changes is the pill, not the row's shape: neither state prints a
    // reason, so the meta lines cannot reflow under the cursor mid-triage.
    expect(before?.inferred).toBe(true)
    expect(after?.inferred).toBe(false)
    expect(after?.reason).toBe(before?.reason)
  })
})

describe("notes", () => {
  const withANote = () =>
    august().charge({ on: "2026-08-13", amount: 30, payee: "A Florist", notes: "for Sam" })
  const florist = (world: ReturnType<typeof august>) =>
    world.transactions.find((t) => t.payee === "A Florist")?.id as number

  test("a row shows its note, and one without has none to show", async () => {
    const world = withANote()
    const page = await dashboard(world, "?filter=all")
    expect(page.row(florist(world))?.note).toBe("for Sam")
    expect(page.rows.filter((r) => r.note !== "")).toHaveLength(1)
  })

  test("saving one writes it to Lunch Money and returns the row wearing it", async () => {
    const world = august()
    const id = world.transactions.find((t) => t.payee === "A Restaurant")?.id as number
    const session = visit(world)
    const result = await session.note(id, "  split with Sam  ")
    expect(result.status).toBe(200)
    // Trimmed, since the edges of a typed line are never meant.
    expect(session.client.notes.get(id)).toBe("split with Sam")
    expect(result.row?.note).toBe("split with Sam")
    // A note moves no figure, so nothing else comes back with it.
    expect(result.swapsOutOfBand).toEqual([])
    // And it survives into the next page, from the cache.
    expect((await session.dashboard("?filter=all")).row(id)?.note).toBe("split with Sam")
  })

  test("saving an empty one clears it", async () => {
    const world = withANote()
    const session = visit(world)
    const result = await session.note(florist(world), "")
    expect(session.client.notes.get(florist(world))).toBe("")
    expect(result.row?.note).toBe("")
  })

  test("a row outside the period is refused before any write", async () => {
    const session = visit(august())
    expect((await session.note(999999, "hello")).status).toBe(404)
    expect(session.client.notes.size).toBe(0)
  })
})

describe("deposits", () => {
  const withARefund = () => august().refund({ on: "2026-08-09", amount: 40, payee: "A Retailer" })

  test("the deposits filter surfaces refunds and money coming back", async () => {
    // `credits` is not a filter and never was: it fell through to the review
    // queue, which passed only for as long as that queue happened to be full.
    const page = await dashboard(withARefund(), "?filter=deposits")
    expect(page.rows.map((r) => r.payee)).toEqual(["A Retailer", "PAYROLL"])
    // Every row is money coming back, and every one can be tagged.
    expect(page.rows.every((r) => r.taggable)).toBe(true)
  })

  test("deposits stay out of the review queue", async () => {
    const page = await dashboard(withARefund())
    expect(page.rows.map((r) => r.badge)).not.toContain("deposit")
  })

  test("tagging a reimbursement moves the allowance up", async () => {
    // Spend on the card for work, get repaid into the bank: the purchase counts
    // and the repayment counts against it, so the pair nets to zero.
    const world = august().deposit({
      on: "2026-08-11",
      amount: 300,
      payee: "CHECK RECEIVED",
      into: CHECKING,
    })
    const id = world.transactions.find((t) => t.payee === "CHECK RECEIVED")?.id as number
    const session = visit(world)

    expect((await session.dashboard()).hero).toBe("$2,400")
    expect((await session.tag(id, "spending")).hero).toBe("$2,700")
  })

  test("a refund on the card credits the day it lands", async () => {
    expect((await dashboard(withARefund())).hero).toBe("$2,440")
  })
})

describe("cashflow", () => {
  /*
   * $7,000 in the bank. Rent and salary both land on 9/1 and the card's
   * $460 statement on 9/9 — the sum otherwise done in your head.
   */
  const withAPlan = () =>
    august()
      .subscription({ payee: "A Landlord", amount: 5_000, on: CHECKING, missing: ["2026-09-01"] })
      .income({ payee: "PAYROLL", amount: 4_000, on: CHECKING, missing: ["2026-09-01"] })

  test("the low point is the day the rent clears, before the salary does", async () => {
    const { cashflow } = await dashboard(withAPlan())
    expect(cashflow.low).toBe("low $2,000 on 9/1")
    expect(cashflow.rows).toEqual([
      { on: "9/1", label: "A Landlord", amount: "-$5,000", balance: "$2,000" },
      { on: "9/1", label: "PAYROLL", amount: "+$4,000", balance: "$6,000" },
      { on: "9/9", label: "Card statement", amount: "-$460", balance: "$5,540" },
    ])
  })

  test("recurring charges on the card are left to its statement", async () => {
    const { cashflow } = await dashboard(
      withAPlan().subscription({ payee: "A Streamer", amount: 15, missing: ["2026-08-20"] })
    )
    expect(cashflow.rows.map((r) => r.label)).not.toContain("A Streamer")
  })

  test("an item with no account is shown, and not counted", async () => {
    const { cashflow } = await dashboard(
      withAPlan().income({
        payee: "Somebody",
        amount: 500,
        tracked: false,
        missing: ["2026-08-20"],
      })
    )
    expect(cashflow.rows.map((r) => r.label)).not.toContain("Somebody")
    expect(cashflow.unplaced).toContain("Somebody +$500 on 8/20")
  })

  test("is not shown for a past month", async () => {
    const page = await dashboard(withAPlan(), "?month=2026-07")
    expect(page.cashflow.low).toBe("")
  })

  test("says so when nothing takes the balance lower", async () => {
    const { cashflow } = await dashboard(
      aWorld({ today: "2026-08-14" }).account(CHECKING, { balance: "1000.00" })
    )
    expect(cashflow.low).toBe("no dip through 9/30")
    expect(cashflow.rows).toEqual([])
  })
})

describe("the statement check", () => {
  /**
   * A world with the statement before last in it, and the autopay that settled
   * it. That pair is the only external oracle the app has for its own
   * arithmetic — see `reconcile()`.
   */
  const withASettledStatement = (billed: number, paid: number) =>
    august()
      // Predates the 6/13 cycle start, so the history demonstrably reaches back
      // far enough for the reconstruction to mean anything.
      .charge({ on: "2026-06-09", amount: 0.01, payee: "An Older Charge" })
      .charge({ on: "2026-06-20", amount: billed, payee: "An Earlier Charge" })
      .autopay({ on: "2026-08-09", amount: paid, from: CHECKING })

  test("says nothing when the reconstruction matches what the autopay debited", async () => {
    const page = await dashboard(withASettledStatement(1_000, 1_000))
    expect(page.banners).toEqual([])
  })

  test("says so when it does not", async () => {
    const page = await dashboard(withASettledStatement(1_000, 1_300))
    const banner = page.banners.join(" ")
    expect(banner).toContain("Statement check")
    expect(banner).toContain("settled for $1,300.00")
    expect(banner).toContain("reconstructed $1,000.00")
    expect(banner).toContain("$300.00")
    expect(banner).toContain("more than expected")
  })

  test("the autopay itself never reaches the review queue", async () => {
    // Both halves of it: a five-figure row would be the loudest thing there.
    const page = await dashboard(withASettledStatement(1_000, 1_000))
    expect(page.rows.map((r) => r.payee)).not.toContain("AUTOMATIC PAYMENT - THANK")
    expect(page.rows.map((r) => r.payee)).not.toContain("AUTOPAY BANK DEBIT")
  })

  test("stays quiet when the payment has not landed yet", async () => {
    const page = await dashboard(
      august()
        .charge({ on: "2026-06-09", amount: 10, payee: "An Older Charge" })
        .charge({ on: "2026-06-20", amount: 1_000, payee: "An Earlier Charge" })
    )
    expect(page.banners).toEqual([])
  })

  test("stays quiet when the history does not reach back to the statement", async () => {
    // The charges it settled are outside the linked history, so there is
    // nothing to reconstruct — and a five-figure "discrepancy" would be a lie.
    const page = await dashboard(
      august().autopay({ on: "2026-08-09", amount: 9_000, from: CHECKING })
    )
    expect(page.banners).toEqual([])
  })
})

describe("sync", () => {
  test("lives in the navbar and says how stale the data is", async () => {
    const page = await dashboard(august())
    // Transactions arrived this morning, which is inside the day: green.
    expect(page.sync).toContain("Up to date")
    expect(page.sync).toContain("Banks polled")
    expect(page.sync).toContain("Newest transaction")
    // balance_last_update lands moments after last_fetch, so it is not a
    // separate fact and is deliberately not shown.
    expect(page.sync).not.toContain("Balances read")
    expect(page.doc.querySelector("nav #sync")).not.toBeNull()
    expect(page.doc.querySelector("#sync [hx-post='/refresh']")).not.toBeNull()
  })

  test("the clock is plain while the data is fresh", async () => {
    const page = await dashboard(august())
    expect(page.doc.querySelector("#sync button")?.getAttribute("class")).toContain("text-success")
    // The corner dot is the shape cue for "not fresh", so it is absent here;
    // the state thresholds themselves are covered in freshness.test.ts.
    expect(page.doc.querySelectorAll("#sync svg circle")).toHaveLength(1)
  })

  test("says how old the page's own copy of the data is", async () => {
    expect((await dashboard(august())).sync).toContain("This page read")
  })

  test("refreshing queues a pull and says so", async () => {
    const session = visit(august())
    const page = await session.refresh()
    expect(session.client.fetches).toBe(1)
    expect(page.sync).toContain("Queued.")
    // The queued state re-checks itself rather than claiming to be done.
    expect(page.doc.querySelector("#sync")?.getAttribute("hx-get")).toBe("/sync")
  })

  test("the server-rendered open menu carries a static popper marker", async () => {
    // Bootstrap only right-aligns `dropdown-menu-end` under [data-bs-popper],
    // which Popper adds when *it* opens the menu. Rendering `show` from the
    // server without it drops the menu to left:0 — off the right of the window,
    // taking every value with it.
    const menu = (await visit(august()).refresh()).doc.querySelector("#sync .dropdown-menu")
    expect(menu?.getAttribute("class")).toContain("show")
    expect(menu?.getAttribute("data-bs-popper")).toBe("static")
  })

  test("the closed menu leaves positioning to popper", async () => {
    const menu = (await dashboard(august())).doc.querySelector("#sync .dropdown-menu")
    expect(menu?.getAttribute("class")).not.toContain("show")
    expect(menu?.hasAttribute("data-bs-popper")).toBe(false)
  })

  test("a second refresh inside the cooldown does not hit the API again", async () => {
    const session = visit(august())
    await session.refresh()
    await session.refresh()
    expect(session.client.fetches).toBe(1)
  })
})

describe("caching", () => {
  const cached = () => aWorld({ today: "2026-08-14", config: { cacheTtlSeconds: 300 } })

  test("tagging patches the cache instead of re-reading the window", async () => {
    const world = cached().charge({ on: "2026-08-05", amount: 100, payee: "A Merchant" })
    const id = world.transactions[0]?.id as number
    const session = visit(world)

    await session.dashboard()
    const readsBefore = session.client.reads
    await session.tag(id, "spending")
    expect(session.client.reads).toBe(readsBefore)
    expect(session.client.writes).toHaveLength(1)

    // ...and the new tag is visible without going back to the API.
    const page = await session.dashboard("?filter=spending")
    expect(page.row(id)?.badge).toBe("spending")
    expect(page.row(id)?.inferred).toBe(false)
    expect(session.client.reads).toBe(readsBefore)
  })
})

describe("the month chart", () => {
  test("draws one hover column per day of the whole month, not just to today", async () => {
    expect((await dashboard(august())).chart.columns).toBe(31)
  })

  test("labels each column with its date and exact amount", async () => {
    const chart = (await dashboard(august())).chart
    expect(chart.day(3)).toBe("Mon, Aug 3 · $100 spent")
    expect(chart.day(4)).toBe("Tue, Aug 4 · $0 spent")
    // Today is still being written, and says so.
    expect(chart.day(14)).toBe("Fri, Aug 14 · $0 spent so far")
    expect(chart.day(31)).toBe("Mon, Aug 31 · not yet")
  })

  test("the hover targets are HTML, because Popper cannot anchor to SVG", async () => {
    const page = await dashboard(august())
    expect(page.doc.querySelectorAll("svg [data-bs-toggle='tooltip']")).toHaveLength(0)
  })
})

describe("month picker", () => {
  test("shows the current month by default", async () => {
    expect((await dashboard(august())).monthLabel).toBe("August 2026")
  })

  test("a past month is rebuilt as of its last day", async () => {
    // The period is the calendar month, so July stands on its own.
    const world = august()
      .charge({ on: "2026-07-04", amount: 200, payee: "A Grocer" })
      .charge({ on: "2026-07-20", amount: 300, payee: "A Restaurant" })
    const page = await dashboard(world, "?month=2026-07")
    expect(page.monthLabel).toBe("July 2026")
    // $6,200 budgeted against $500 spent, and all of it banks to the 31st.
    expect(page.hero).toBe("$5,700")
    expect(page.chart.day(4)).toBe("Sat, Jul 4 · $200 spent")
    expect(page.chart.columns).toBe(31)
    expect((await page.filter("all")).rows.map((r) => r.payee)).toEqual([
      "A Restaurant",
      "A Grocer",
    ])
  })

  test("says the cash figures are not historical", async () => {
    const page = await dashboard(august(), "?month=2026-07")
    expect(page.banners.join(" ")).toContain("as it stands now")
  })

  test("keeps the month on filter links so it is not lost on a click", async () => {
    const page = await dashboard(august(), "?month=2026-07")
    expect(page.doc.querySelector("#txn-list a")?.getAttribute("hx-get")).toContain("month=2026-07")
  })

  test("clamps a month beyond the data, in both directions", async () => {
    expect((await dashboard(august(), "?y=2030&m=12")).monthLabel).toBe("August 2026")
    expect((await dashboard(august(), "?month=2019-03")).monthLabel).toBe("January 2025")
  })

  test("the form asks for a month by number, and submits itself", async () => {
    const form = (await dashboard(august())).doc.querySelector("form.dropdown-menu")
    expect(form?.getAttribute("method")).toBe("get")
    expect(form?.hasAttribute("data-autosubmit")).toBe(true)
    expect(form?.querySelector("select[name='m']")).not.toBeNull()
    expect(form?.querySelector("select[name='y']")).not.toBeNull()
    // The submit button is the no-javascript fallback, not the normal path.
    expect(form?.querySelector("noscript button[type='submit']")).not.toBeNull()
  })
})

describe("budget page", () => {
  /** A plan small enough to check in your head: $10,000 in, $1,620 committed. */
  const withAPlan = () =>
    august()
      .income({ payee: "Payroll", amount: 4_000, cadence: "twice a month" })
      .income({ payee: "Rent Received", amount: 2_000 })
      .subscription({ payee: "Mortgage", amount: 1_500 })
      .subscription({ payee: "A Streaming Service", amount: 20, tracked: false })
      .subscription({ payee: "A Gym", amount: 100, tracked: false })

  test("derives a daily allowance from income minus commitments", async () => {
    const page = await visit(withAPlan()).budget()
    // $8,380 left over 31 days.
    expect(page.hero).toBe("$270")
    expect(page.summary).toContain("$10,000")
    expect(page.summary).toContain("$1,620")
  })

  test("says what actually lands this month, beside the steady rate", async () => {
    // An annual bill is a twelfth of itself in the monthly column and its
    // whole self in the month it is due. The headline stays amortised so the
    // daily target does not lurch; this is the other question worth asking.
    const world = withAPlan().subscription({
      payee: "Car Insurance",
      amount: 1_200,
      cadence: "yearly",
      expected: ["2026-08-18"],
    })
    const page = await visit(world).budget()
    expect(page.summary).toContain("$1,720") // committed: $1,620 + $100 amortised
    expect(page.summary).toContain("due Aug")
    const insurance = page.rates.find((r) => r.payee === "Car Insurance")
    expect(insurance?.monthly).toBe("$100")
    expect(insurance?.dueThisPeriod).toBe("$1,200")
    expect(insurance?.dates).toBe("8/18")

    // A monthly item says the same thing in both columns, so the extra one
    // only ever earns its place where the two genuinely disagree.
    const mortgage = page.rates.find((r) => r.payee === "Mortgage")
    expect(mortgage?.dueThisPeriod).toBe("$1,500")
  })

  test("gives every figure per day as well, since that is how it gets spent", async () => {
    const page = await visit(withAPlan()).budget()
    // Over August's 31 days: $10,000 in, $1,620 committed.
    expect(page.summary).toContain("$323/day")
    expect(page.summary).toContain("$52/day")
    const mortgage = page.rates.find((r) => r.payee === "Mortgage")
    expect(mortgage?.perDay).toBe("$48")
    // Twenty dollars a month is under a dollar a day, and "$1" would round
    // it up while "$0" would call it free.
    const streaming = page.rates.find((r) => r.payee === "A Streaming Service")
    expect(streaming?.perDay).toBe("<$1")
  })

  test("stays quiet in an ordinary month, where the two figures agree", async () => {
    // Most months land within a few dollars of the steady rate, and a second
    // total that close to the first is noise dressed as information.
    const page = await visit(withAPlan()).budget()
    expect(page.summary).not.toContain("due Aug")
  })

  test("says how much is committed on accounts with no transaction feed", async () => {
    expect((await visit(withAPlan()).budget()).summary).toContain("$120 untracked")
  })

  test("lists commitments by what they cost a month", async () => {
    expect((await visit(withAPlan()).budget()).payees).toEqual([
      "Payroll",
      "Rent Received",
      "Mortgage",
      "A Gym",
      "A Streaming Service",
    ])
  })

  test("both pages are reachable from the navbar", async () => {
    const page = await visit(withAPlan()).budget()
    expect(page.navLinks).toEqual([
      ["/", "Allowance"],
      ["/budget", "Budget"],
    ])
    // The page you are on is the marked one.
    expect(page.activeNav).toBe("/budget")
  })

  test("the month picker keeps you on the budget page", async () => {
    const page = await visit(withAPlan()).budget()
    expect(page.doc.querySelector("form.dropdown-menu")?.getAttribute("action")).toBe("/budget")
  })

  describe("recurring, not in the plan", () => {
    // `august()` already holds one: the $60 utility is tagged recurring and
    // linked to nothing, so it is in neither the allowance nor the plan.
    test("lists a charge tagged recurring that no plan item is linked to", async () => {
      const page = await visit(withAPlan()).budget()
      expect(page.unplanned).toEqual([{ date: "8/10", payee: "A Utility", amount: "$60.00" }])
      expect(page.unplannedTotal).toBe("$60")
    })

    test("leaves out a charge Lunch Money linked to a plan item", async () => {
      const world = withAPlan().charge({ on: "2026-08-05", amount: 20, recurring: true })
      expect((await visit(world).budget()).unplanned.map((r) => r.payee)).toEqual(["A Utility"])
    })

    test("looks back over this month and the two before it, newest first", async () => {
      const world = withAPlan()
        .charge({ on: "2026-06-01", amount: 100, payee: "A Membership", tags: ["recurring"] })
        .charge({ on: "2026-05-31", amount: 100, payee: "Too Old", tags: ["recurring"] })
      const page = await visit(world).budget()
      expect(page.unplanned.map((r) => r.payee)).toEqual(["A Utility", "A Membership"])
      expect(page.unplannedTotal).toBe("$160")
    })

    test("is about money leaving: a refund of a recurring charge is not listed", async () => {
      const world = withAPlan().refund({ on: "2026-08-11", amount: 60, tags: ["recurring"] })
      expect((await visit(world).budget()).unplanned).toHaveLength(1)
    })

    test("is not there at all when every recurring charge is in the plan", async () => {
      const world = aWorld({ today: "2026-08-14" })
        .account(CARD, { balance: "0.00" })
        .charge({ on: "2026-08-10", amount: 60, recurring: true, tags: ["recurring"] })
        .subscription({ payee: "A Utility", amount: 60 })
      const page = await visit(world).budget()
      expect(page.unplannedTotal).toBeNull()
      expect(page.payees).toEqual(["A Utility"])
    })
  })
})

describe("linking a charge to the plan", () => {
  /** August, with a plan that has a home for the $60 utility and one that does not. */
  const withHomes = () =>
    august()
      .subscription({ payee: "Utility", amount: 60 })
      .subscription({ payee: "A Gym", amount: 100 })
  const idOf = (world: ReturnType<typeof august>, payee: string) =>
    world.transactions.find((t) => t.payee === payee)?.id ?? 0
  const itemOf = (world: ReturnType<typeof august>, payee: string) =>
    world.recurring.find((r) => r.payee === payee)?.id ?? 0

  test("a recurring charge linked to nothing offers the picker, on both pages", async () => {
    const world = withHomes()
    const session = visit(world)
    const utility = idOf(world, "A Utility")
    expect((await session.dashboard("?filter=all")).row(utility)?.linkable).toBe(true)
    expect((await session.dashboard("?filter=all")).row(idOf(world, "A Grocer"))?.linkable).toBe(
      false
    )
    const budget = await session.budget()
    expect(budget.doc.querySelector("#unplanned .link-open")).not.toBeNull()
  })

  test("the picker puts the item with the same name and amount first", async () => {
    const world = withHomes()
    const picker = await visit(world).picker(idOf(world, "A Utility"))
    expect(picker.status).toBe(200)
    expect(picker.about).toContain("A Utility")
    expect(picker.suggestions[0]).toEqual({
      name: "Utility",
      id: itemOf(world, "Utility"),
      reasons: `name matches · same amount · on ${CARD}`,
    })
    // Everything in the plan is still reachable, apart from income.
    expect(picker.everything.sort()).toEqual(["A Gym", "Utility"])
    // And a way out when the plan has no home for it at all.
    expect(picker.newItemHref).toBe("https://my.lunchmoney.app/recurring")
  })

  test("is only for a charge that needs it", async () => {
    const world = withHomes()
    expect((await visit(world).picker(idOf(world, "A Grocer"))).status).toBe(404)
  })

  test("picking an item writes the link and the row stops asking", async () => {
    const world = withHomes()
    const session = visit(world)
    const utility = idOf(world, "A Utility")
    const { status, headers, result } = await session.link(utility, itemOf(world, "Utility"))
    expect(status).toBe(200)
    expect(session.client.links).toEqual([
      { transactionId: utility, recurringId: itemOf(world, "Utility") },
    ])
    expect(headers.get("HX-Trigger")).toBe("linked")
    expect(result.row?.linkable).toBe(false)
    // The charge was out of the allowance already; it is now in the plan too.
    expect((await session.budget()).unplannedTotal).toBeNull()
  })

  test("from the budget page, the reply reloads it", async () => {
    const world = withHomes()
    const { headers } = await visit(world).link(
      idOf(world, "A Utility"),
      itemOf(world, "Utility"),
      "?from=budget"
    )
    expect(headers.get("HX-Refresh")).toBe("true")
  })

  test("refuses an item that is not in the plan", async () => {
    const world = withHomes().income({ payee: "Payroll", amount: 4_000 })
    const session = visit(world)
    const utility = idOf(world, "A Utility")
    expect((await session.link(utility, 999_999)).status).toBe(400)
    expect((await session.link(utility, itemOf(world, "Payroll"))).status).toBe(400)
    expect(session.client.links).toEqual([])
  })

  test("tagging a charge recurring opens the picker when the plan has no link", async () => {
    const world = withHomes()
    const session = visit(world)
    const grocer = idOf(world, "A Grocer")
    const response = await session.post(`/transactions/${grocer}/tag?tag=recurring&set=on`)
    expect(JSON.parse(response.headers.get("HX-Trigger-After-Settle") ?? "{}")).toEqual({
      openLink: String(grocer),
    })
  })

  test("but not when Lunch Money already links it, or the tag came off", async () => {
    const world = withHomes().charge({
      on: "2026-08-11",
      amount: 20,
      payee: "Linked",
      recurring: true,
    })
    const session = visit(world)
    const linked = idOf(world, "Linked")
    const on = await session.post(`/transactions/${linked}/tag?tag=recurring&set=on`)
    expect(on.headers.get("HX-Trigger-After-Settle")).toBeNull()
    const utility = idOf(world, "A Utility")
    const off = await session.post(`/transactions/${utility}/tag?tag=recurring&set=off`)
    expect(off.headers.get("HX-Trigger-After-Settle")).toBeNull()
  })
})

describe("phone layout", () => {
  // The page must never scroll sideways. See the strategy comment at the top
  // of the responsive section in `static/app.css`: three components switch at
  // sm because that is where each stops fitting, and the transaction table
  // switches at 880px because its columns need more than sm can give.
  test("the brand is the icon, which fits at every width", async () => {
    const brand = (await dashboard(august())).doc.querySelector(".navbar-brand")
    expect(brand?.getAttribute("class")).not.toContain("d-none")
    expect(brand?.querySelector("img")?.getAttribute("src")).toBe("/static/icon.svg")
  })

  test("the page links collapse, and the controls do not", async () => {
    // The controls are the reason the collapse exists. Moving the clock or the
    // month picker inside it would hide the refresh button behind a toggle
    // and cost the staleness colour the glance it is in the navbar for.
    const page = await dashboard(august())
    const menu = page.doc.querySelector("#nav-menu")
    expect(menu?.getAttribute("class")).toContain("collapse")
    expect(menu?.querySelectorAll(".nav-link")).toHaveLength(2)
    expect(menu?.querySelector("#sync")).toBeNull()
    expect(menu?.querySelector(".month-menu")).toBeNull()

    const toggler = page.doc.querySelector(".navbar-toggler")
    expect(toggler?.getAttribute("data-bs-target")).toBe("#nav-menu")
  })

  test("the filter bar is two groups, so it folds between them", async () => {
    // Below sm the two do not fit on one line and the second wraps whole,
    // which is the fold — there is nothing left to place by hand. The joins
    // come off inside each group too, because a button group only knows how
    // to square the edges of a single row.
    const page = await dashboard(august())
    const bar = page.doc.querySelector("#txn-list .filter-bar")
    expect(bar?.getAttribute("class")).toContain("btn-toolbar")
    const groups = Array.from(bar?.children ?? [])
    expect(groups).toHaveLength(2)
    expect(Array.from(groups[0]?.querySelectorAll("a.btn, button") ?? []).length).toBe(3)
    expect(
      Array.from(groups[1]?.querySelectorAll("a.btn") ?? []).map((a) => a.textContent)
    ).toEqual(["Alex", "Sam"])
  })

  test("a third person is a third button, and the widths follow", async () => {
    /*
     * A household is not two people. Ours is three, the third being a dog who
     * eats, and the layout had the number of buttons written into it twice —
     * an 18rem column and a `flex: 2` on the people — so his button sat off
     * the right of the row. The table now hands the stylesheet the count, and
     * both numbers are derived from it.
     */
    const three = aWorld({
      today: "2026-08-14",
      config: {
        people: [
          { tag: "alex", label: "Alex", short: "A" },
          { tag: "sam", label: "Sam", short: "S" },
          { tag: "rex", label: "Rex", short: "R" },
        ],
      },
    }).charge({ on: "2026-08-03", amount: 100, payee: "A Grocer" })

    const page = await dashboard(three, "?filter=all")
    expect(page.rows[0]?.tagButtons).toEqual(["spend", "recur", "irreg", "xfer", "A", "S", "R"])
    expect(page.tagColumns).toBe("--tag-buttons: 7; --person-buttons: 3")
    expect(page.linkFor("Rex")).toBe("/?filter=all&who=rex")
  })

  test("the budget row labels its own figures, for when the header goes away", async () => {
    // Below sm the seven columns stack and the header is hidden along with the
    // alignment that gave five of the figures their meaning; each cell
    // draws its own `data-label` instead. They must keep saying what the
    // headers say, and there is nothing in the CSS to notice when they drift.
    const page = await visit(august().subscription({ payee: "A Gym", amount: 100 })).budget()
    const headers = Array.from(page.doc.querySelectorAll("#budget .budget-table thead th")).map(
      (h) => h.textContent?.trim()
    )
    const labels = Array.from(
      page.doc.querySelectorAll("#budget .budget-table tbody tr:first-child td")
    ).map((td) => td.getAttribute("data-label"))
    // Item and State say themselves; the five in between do not.
    expect(labels).toEqual([null, ...headers.slice(1, 6), null])
  })

  test("an unlit tag button promises the colour it will become", async () => {
    // The badge a click produces and the hover that precedes it are the same
    // colour, which only holds while `TAG_TONE` keeps the two in step — the
    // active class and the preview class come from one entry each, and the map
    // is keyed off the domain's tags so a new one cannot skip a colour.
    const page = await dashboard(august(), "?filter=all")
    // "A Utility" is the world's `recurring`-tagged charge.
    const row = Array.from(page.doc.querySelectorAll("tbody tr")).find((tr) =>
      tr.textContent?.includes("A Utility")
    )
    const buttons = Array.from(row?.querySelectorAll(".tag-btn") ?? []).map(
      (b) => b.getAttribute("class") ?? ""
    )
    const lit = buttons.filter((c) => !c.includes("btn-outline-secondary"))
    // The lit one wears its colour and keeps the hover that belongs to it.
    expect(lit).toEqual([expect.stringContaining("tag-teal")])
    expect(lit[0]).not.toContain("preview-")
    // Every unlit one carries exactly one promise.
    const unlit = buttons.filter((c) => c.includes("btn-outline-secondary"))
    expect(unlit).toHaveLength(5)
    for (const c of unlit) expect(c.match(/preview-\w+/g)).toHaveLength(1)
  })

  test("a line that had to be cut carries the whole string in its title", async () => {
    // Both lines of the description cell are one line, so a long one ends in
    // an ellipsis. The `title` is what makes that reversible.
    const long = "A GROCERY COOP 1745 EXAMPLE ST SAN FRANCISCO CA 94103"
    const page = await dashboard(
      august().charge({
        on: "2026-08-13",
        amount: 246.18,
        payee: "A Grocery Cooperative",
        descriptor: long,
        category: "Groceries",
      }),
      "?filter=all"
    )
    const row = Array.from(page.doc.querySelectorAll("tbody tr")).find((tr) =>
      tr.textContent?.includes("Grocery")
    )
    // The raw descriptor is no longer a line of its own; it is the payee's
    // hover, which is where someone asking "what is this" already points.
    expect(row?.querySelector(".fw-medium")?.getAttribute("title")).toBe(long)
    expect(row?.textContent).not.toContain(long)
    const [meta] = Array.from(row?.querySelectorAll(".txn-line") ?? [])
    // The reason is not printed on a row this ordinary, but the line still
    // carries it, so the explanation is a hover away rather than gone.
    expect(meta?.getAttribute("title")).toBe(`Groceries · ${CARD} · untagged on ${CARD}`)
  })

  test("the sync menu only refuses to wrap on its label rows", async () => {
    // Applying nowrap to every child stretched the queued sentence into one
    // 609px line, which is wider than the phone it opens on.
    const page = await visit(august()).refresh()
    expect(page.doc.querySelectorAll("#sync .sync-row").length).toBeGreaterThan(0)
    expect(page.doc.querySelector("#sync .text-info")?.getAttribute("class")).not.toContain(
      "sync-row"
    )
  })
})

describe("access log", () => {
  test("says who asked for what, and how it went", async () => {
    const session = visit(august())
    await session.get("/budget?month=2026-07", { headers: { "X-authentik-username": "alex" } })

    expect(session.logs).toHaveLength(1)
    expect(session.logs[0]).toMatch(
      /^\d{4}-\d{2}-\d{2}T[\d:.]+Z GET \/budget\?month=2026-07 200 \d+ms user=alex$/
    )
  })

  test("marks the anonymous case, since that is the forward-auth failure", async () => {
    // A blank username looks like an ordinary page in the browser and only
    // shows up later, as a tag filed under nobody. In the log it is visible.
    const session = visit(august())
    await session.dashboard()
    expect(session.logs[0]).toContain("user=-")
  })

  test("logs the request that failed, not just the stack", async () => {
    const session = visit(august())
    session.client.transactions = () => {
      throw new Error("lunch money is down")
    }

    expect((await session.get("/")).status).toBe(500)
    expect(session.logs.some((l) => l.includes("GET / failed: Error: lunch money is down"))).toBe(
      true
    )
    expect(session.logs.some((l) => /GET \/ 500 \d+ms/.test(l))).toBe(true)
  })
})

/**
 * Transfers are the same money seen twice, so they touch no total — but they
 * are reachable, which the `ignored` bucket they used to live in was not.
 */
describe("the two filter axes", () => {
  // A world where the same person tag lands on two different kinds of row, so
  // crossing the axes has something to prove.
  const tagged = () =>
    august()
      .charge({ on: "2026-08-05", amount: 40, payee: "Alex Lunch", tags: ["alex"] })
      // Classified as well as attributed, so Sam has nothing left to review
      // while the shared queue still does — a person tag and a classifying tag
      // are independent, which is the whole premise of two axes.
      .charge({
        on: "2026-08-06",
        amount: 90,
        payee: "Sam Lunch",
        tags: ["sam", "spending"],
      })
      .charge({
        on: "2026-08-07",
        amount: 500,
        payee: "Alex Insurance",
        account: CHECKING,
        tags: ["alex", "irregular"],
      })

  test("a person narrows whatever view is showing, rather than replacing it", async () => {
    // The thing the flat list could not do: Alex's spending, as opposed to
    // everything of Alex's or everyone's spending.
    const page = await dashboard(tagged(), "?filter=spending&who=alex")
    expect(page.rows.map((r) => r.payee)).toEqual(["Alex Lunch"])
    expect(page.activeView).toBe("Spending")
    expect(page.activePerson).toBe("Alex")

    // Same person, different view: the insurance is fixed, not spending.
    const fixed = await page.filter("irregular")
    expect(fixed.rows.map((r) => r.payee)).toEqual(["Alex Insurance"])
    expect(fixed.activePerson).toBe("Alex")
  })

  test("each chip turns off its own axis and leaves the other alone", async () => {
    // The rule that makes the bar learnable: a chip owns one axis. Clicking
    // the lit view goes back to everything of that person's; clicking the lit
    // person goes back to everyone's, in the same view.
    const page = await dashboard(tagged(), "?filter=spending&who=alex")
    expect(page.linkFor("Spending")).toBe("/?filter=all&who=alex")
    expect(page.linkFor("Alex")).toBe("/?filter=spending")
    // An unlit chip on either axis keeps the other axis as it stands.
    expect(page.linkFor("Sam")).toBe("/?filter=spending&who=sam")
    expect(page.linkFor("Deposits")).toBe("/?filter=deposits&who=alex")
  })

  test("the review chip is the one that clears the person", async () => {
    // It is the view you land on with no parameters at all, so a person left
    // over from the last thing you looked at would empty the home page. That
    // is a bug rather than a preference, which is what buys the exception —
    // no other view is arrived at by accident.
    const page = await dashboard(tagged(), "?filter=spending&who=alex")
    expect(page.linkFor("Needs review")).toBe("/?filter=review")

    // Narrowing the queue on purpose afterwards still works: the chips only
    // stop carrying a person you did not ask for on this screen.
    const queue = await page.click("Needs review")
    expect(queue.activePerson).toBe("")
    expect(queue.linkFor("Alex")).toBe("/?filter=review&who=alex")
    expect((await queue.person("alex")).activePerson).toBe("Alex")
  })

  test("the review queue is everyone's, and says so when a person hides it", async () => {
    // Reachable only by narrowing the queue on purpose, now that the review
    // chip starts clean. The badge still counts the whole queue — it is a call
    // to action, not a property of whoever is selected — so an empty list here
    // needs the page to say which axis did it, and it names them.
    const page = await dashboard(tagged(), "?filter=review&who=sam")
    expect(page.reviewCount).toBeGreaterThan(0)
    expect(page.rows).toHaveLength(0)
    expect(page.emptyMessage).toBe("Nothing here for Sam.")
  })

  test("a link to the old flat filter still means what it meant", async () => {
    // `filter=alex` was "everything of Alex's" before the split, and links to
    // it are still in browser histories and pinned tabs.
    const page = await dashboard(tagged(), "?filter=alex")
    expect(page.activePerson).toBe("Alex")
    expect(page.activeView).toBe("All")
    expect(page.rows.map((r) => r.payee).sort()).toEqual(["Alex Insurance", "Alex Lunch"])
  })

  test("the menu wears the name of what is chosen inside it", async () => {
    // The reason a disclosure is usually a bad idea is that it can hide the
    // current state. This one cannot: pick "Deposits" and the button says so.
    const shut = await dashboard(august())
    expect(shut.doc.querySelector("#txn-list .dropdown-toggle")?.textContent?.trim()).toBe("More")

    const open = await shut.filter("deposits")
    expect(open.activeView).toBe("Deposits")
    const toggle = open.doc.querySelector("#txn-list .dropdown-toggle")
    expect(toggle?.textContent?.trim()).toBe("Deposits")
    expect(toggle?.getAttribute("class")).toContain("btn-secondary")
  })

  test("irregular is reachable on its own", async () => {
    const page = await dashboard(tagged(), "?filter=irregular")
    expect(page.rows.map((r) => r.payee)).toEqual(["Alex Insurance"])
  })

  test("changing month keeps both axes", async () => {
    const page = await dashboard(tagged(), "?filter=spending&who=alex")
    const form = page.doc.querySelector(".month-menu")
    const hidden = Array.from(form?.querySelectorAll("input[type=hidden]") ?? []).map((i) => [
      i.getAttribute("name"),
      i.getAttribute("value"),
    ])
    expect(hidden).toEqual([
      ["filter", "spending"],
      ["who", "alex"],
    ])
  })
})

describe("the summary line", () => {
  test("says how many rows are in neither figure", async () => {
    // The two figures skip transfers — summing both legs would double the
    // money — so without this the line does not reconcile against the rows
    // sitting right underneath it, and nothing says why.
    const page = await dashboard(
      august().transfer({
        on: "2026-08-05",
        amount: 500,
        from: SAVINGS,
        to: CHECKING,
      }),
      "?filter=all"
    )
    expect(page.summary).toContain("(2 not in the totals)")
  })

  test("says nothing when everything on screen is in them", async () => {
    const page = await dashboard(august(), "?filter=spending")
    expect(page.summary).not.toContain("not in the totals")
  })

  test("it moves when a tag does, over the rows still on screen", async () => {
    /*
     * It is a caption of the list, so it has to come back with the row. It
     * did not: a click moved the headline number and left this line saying
     * what the month cost before it, which is the one place on the page where
     * two figures about the same rows could disagree.
     *
     * The count does not fall, because the row does not go anywhere — tagging
     * leaves it where it is so the click can be seen and undone. Re-running
     * the filter here would say "2 transactions" over three of them.
     */
    const world = august()
    const session = visit(world)
    const page = await session.dashboard("?filter=review")
    // The rent is in the queue too: untagged on a fixed account, so it is
    // in the total and in neither of the money figures that count.
    expect(page.summary).toBe("3 transactions · $5,400 total · $400 against the allowance")

    const id = world.transactions.find((t) => t.payee === "A Restaurant")?.id as number
    const after = await page.tag(id, "recurring")
    expect(after.swapsOutOfBand).toContain("txn-summary")
    expect(after.summary).toBe("3 transactions · $5,400 total · $100 against the allowance")
  })

  test("a tag posted without the list leaves the line alone", async () => {
    // Nothing said what is on screen, so there is no honest figure to swap
    // in. Saying nothing beats swapping one counted over the wrong set.
    const world = august()
    const id = world.transactions.find((t) => t.payee === "A Restaurant")?.id as number
    const after = await visit(world).tag(id, "recurring")
    expect(after.swapsOutOfBand).not.toContain("txn-summary")
    expect(after.hero).toBe("$2,700")
  })
})

describe("transfers in the list", () => {
  const withACashout = () =>
    august().transfer({ on: "2026-08-05", amount: 500, from: CHECKING, to: CARD })

  test("neither leg moves the allowance", async () => {
    expect((await dashboard(august())).hero).toBe("$2,400")
    expect((await dashboard(withACashout())).hero).toBe("$2,400")
  })

  test("they stay out of the review queue", async () => {
    const page = await dashboard(withACashout(), "?filter=review")
    expect(page.rows.map((r) => r.badge)).not.toContain("transfer")
  })

  test("they are not money coming back", async () => {
    const page = await dashboard(withACashout(), "?filter=deposits")
    expect(page.rows.map((r) => r.badge)).not.toContain("transfer")
  })

  test("but every one of them can still be tagged", async () => {
    // The regression that motivated the bucket split: an inferred verdict has
    // to stay correctable from the list, not only from Lunch Money.
    const page = await dashboard(withACashout(), "?filter=all")
    const transfers = page.rows.filter((r) => r.badge === "transfer")
    expect(transfers.length).toBe(2)
    expect(transfers.every((r) => r.taggable)).toBe(true)
  })

  test("insisting a leg was spending takes it back", async () => {
    const world = withACashout()
    const id = world.transactions.find((t) => t.payee === "Standard transfer")?.id as number
    const session = visit(world)
    expect((await session.dashboard()).hero).toBe("$2,400")
    expect((await session.tag(id, "spending")).hero).toBe("$1,900")
  })
})
