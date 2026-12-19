import { Hono } from "hono"
import type { AppEnv } from "../app"
import { Budget } from "../components/Budget"
import { Layout } from "../components/Layout"
import { type LinkFrom, LinkPicker } from "../components/LinkPicker"
import { MonthPicker, monthLabel } from "../components/MonthPicker"
import { Allowance, Boxes, StatementCheck } from "../components/Summary"
import { Sync } from "../components/Sync"
import {
  ReviewCount,
  type Selection,
  SummaryLine,
  TransactionList,
  TransactionRow,
} from "../components/Transactions"
import type { Person } from "../config"
import { isUnplanned } from "../domain/budget"
import { endOfMonth, type IsoDate } from "../domain/dates"
import { rankLinks } from "../domain/linking"
import { tagNames } from "../domain/policy"
import { nextTags, parseTagAction, type TagAction } from "../domain/tagging"
import type { LmTransaction, ReviewStatus } from "../lunchmoney/types"
import { applyFilter, isPerson, isView, summarise } from "../services/dashboard"

export const dashboardRoutes = new Hono<AppEnv>()

type Query = { req: { query(name: string): string | undefined } }

/**
 * Which slice of the list is being asked for: what kind, and whose.
 *
 * `filter=<person>` used to mean "everything of theirs" — before the two became
 * separate axes — and links and bookmarks to it may still exist, so a person
 * arriving on the view parameter is read as one rather than thrown away.
 */
const selectionOf = (c: Query, people: Person[], month?: string): Selection => {
  const filter = c.req.query("filter")
  const who = c.req.query("who")
  if (isPerson(filter, people)) return { view: "all", who: filter, month }
  return {
    view: isView(filter) ? filter : "review",
    who: isPerson(who, people) ? who : undefined,
    month,
  }
}

interface MonthView {
  /** YYYY-MM being displayed. */
  month: string
  /** The date to build the dashboard as of — the last day of that month. */
  asOf: IsoDate
  isCurrent: boolean
}

/**
 * Which month the request is asking for.
 *
 * Accepts `month=YYYY-MM` from links and `m`/`y` from the picker's form, and
 * clamps anything outside the range instead of erroring: the year select cannot
 * know which months exist yet, so "December 2026" arrives in August as an
 * ordinary request meaning "as recent as you have".
 *
 * A past month is rendered by building the dashboard as of its last day, which
 * works because the domain is a pure function of (transactions, config, today)
 * and the period is now the calendar month.
 */
const viewOf = (
  c: { req: { query(name: string): string | undefined } },
  today: IsoDate,
  historyStart: string
): MonthView => {
  const current = today.slice(0, 7)
  const y = c.req.query("y")
  const m = c.req.query("m")
  const asked = y && m ? `${y}-${m.padStart(2, "0")}` : (c.req.query("month") ?? current)

  let month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : current
  if (month < historyStart) month = historyStart
  if (month > current) month = current

  const isCurrent = month === current
  return { month, asOf: isCurrent ? today : endOfMonth(`${month}-01`), isCurrent }
}

dashboardRoutes.get("/", async (c) => {
  const today = c.var.today()
  const view = viewOf(c, today, c.var.config.historyStart)
  const dashboard = await c.var.service.build(view.asOf)
  const sel = selectionOf(c, c.var.config.people, view.isCurrent ? undefined : view.month)
  const entries = applyFilter(dashboard.transactions, sel.view, sel.who)

  // Queue a pull if Lunch Money has not asked Plaid lately. Deliberately not
  // awaited: the fetch is a background job on their side, so blocking the
  // render would cost a round trip and still show the same numbers.
  //
  // Only for the current month: a closed month cannot gain transactions fast
  // enough to be worth spending the rate limit on.
  if (view.isCurrent) void c.var.service.maybeRefresh(dashboard.freshness)

  return c.html(
    <Layout
      title={`allowance · ${monthLabel(view.month)}`}
      user={c.var.user}
      page="allowance"
      nav={
        <>
          <MonthPicker
            month={view.month}
            latest={today.slice(0, 7)}
            filter={sel.view}
            who={sel.who}
            historyStart={c.var.config.historyStart}
          />
          <Sync dashboard={dashboard} />
        </>
      }
    >
      {view.isCurrent ? null : (
        <div class="alert alert-secondary py-2 small d-flex justify-content-between gap-3">
          <span>
            Showing <strong>{monthLabel(view.month)}</strong>, as it stands now — cash and statement
            figures are current, not what they were on the {view.asOf.slice(8)}th.
          </span>
          <a href="/" class="text-reset">
            Back to this month
          </a>
        </div>
      )}
      {c.var.config.warnings.map((warning) => (
        <div class="alert alert-warning py-2 small" key={warning}>
          {warning}
        </div>
      ))}
      {dashboard.unknownAccounts.length > 0 ? (
        <div class="alert alert-warning py-2 small">
          Not counted — no policy for {dashboard.unknownAccounts.join(", ")}. Add it under
          <code class="ms-1">[accounts]</code> in allowance.toml.
        </div>
      ) : null}
      <StatementCheck dashboard={dashboard} />
      <Allowance dashboard={dashboard} />
      <Boxes dashboard={dashboard} projected={view.isCurrent} />
      <TransactionList
        entries={entries}
        sel={sel}
        needsReview={dashboard.needsReview}
        summary={summarise(entries)}
        people={c.var.config.people}
      />
    </Layout>
  )
})

/**
 * The plan behind the allowance: income, commitments, and the daily figure they
 * imply. Reads recurring items rather than transactions, so it says what is
 * meant to happen — including on accounts whose transactions we never see.
 */
dashboardRoutes.get("/budget", async (c) => {
  const today = c.var.today()
  const view = viewOf(c, today, c.var.config.historyStart)
  const [budget, dashboard, unplanned] = await Promise.all([
    c.var.service.budget(view.asOf),
    c.var.service.build(view.asOf),
    c.var.service.unplanned(view.asOf),
  ])

  return c.html(
    <Layout
      title={`budget · ${monthLabel(view.month)}`}
      user={c.var.user}
      page="budget"
      nav={
        <>
          <MonthPicker
            month={view.month}
            latest={today.slice(0, 7)}
            historyStart={c.var.config.historyStart}
            action="/budget"
          />
          <Sync dashboard={dashboard} />
        </>
      }
    >
      <Budget
        budget={budget}
        unplanned={unplanned}
        month={view.isCurrent ? undefined : view.month}
        configuredTarget={dashboard.allowance.dailyTarget}
      />
    </Layout>
  )
})

/**
 * Just the sync line — used by the queued state to re-check itself twenty
 * seconds after a refresh was queued. This is the one place that reads past the
 * cache, because "did anything arrive?" is the entire question it exists to
 * answer.
 */
dashboardRoutes.get("/sync", async (c) => {
  c.var.service.invalidate()
  return c.html(<Sync dashboard={await c.var.service.build(c.var.today())} />)
})

/**
 * Manual refresh. Always re-reads Lunch Money; asks Plaid only if the cooldown
 * has passed. Lunch Money asks that the Plaid endpoint be used sparingly, and a
 * button invites exactly the impatient clicking it warns about — but the click
 * is never wasted, because the cache re-read is the half that has something to
 * show for it.
 */
dashboardRoutes.post("/refresh", async (c) => {
  // Drop the cache first, unconditionally. Asking Plaid is rate-limited and
  // often pointless; re-reading Lunch Money is neither, and it is what surfaces
  // a tag the other person applied from their phone two minutes ago.
  //
  // Built as of today rather than the month on screen: freshness is a property
  // of the data, not of the month being looked at.
  c.var.service.invalidate()
  const dashboard = await c.var.service.build(c.var.today())
  const queued = await c.var.service.maybeRefresh(dashboard.freshness, true)
  return c.html(<Sync dashboard={dashboard} state={queued ? "queued" : "reloaded"} />)
})

/**
 * The ids in the hidden field the list renders, or undefined when there is no
 * such field in the request. "" is a real answer — a filter with nothing in it
 * — and is not the same as not having been told.
 */
function shownIds(body: Record<string, unknown>): Set<number> | undefined {
  const raw = body.shown
  if (typeof raw !== "string") return undefined
  const ids = raw
    .split(",")
    .filter((part) => part !== "")
    .map((part) => Number.parseInt(part, 10))
  return ids.some(Number.isNaN) ? undefined : new Set(ids)
}

/** HTMX partial: swap the transaction list when a filter is clicked. */
dashboardRoutes.get("/transactions", async (c) => {
  const view = viewOf(c, c.var.today(), c.var.config.historyStart)
  const dashboard = await c.var.service.build(view.asOf)
  const sel = selectionOf(c, c.var.config.people, view.isCurrent ? undefined : view.month)
  const entries = applyFilter(dashboard.transactions, sel.view, sel.who)
  return c.html(
    <TransactionList
      entries={entries}
      sel={sel}
      needsReview={dashboard.needsReview}
      summary={summarise(entries)}
      people={c.var.config.people}
    />
  )
})

/**
 * A transaction's note, written to Lunch Money. Returns the row alone: a note
 * moves no figure, so there is nothing out of band to send with it.
 */
dashboardRoutes.post("/transactions/:id/note", async (c) => {
  const id = Number.parseInt(c.req.param("id"), 10)
  if (Number.isNaN(id)) return c.text("bad transaction id", 400)
  const body = await c.req.parseBody()
  if (typeof body.notes !== "string") return c.text("no notes in the form", 400)
  const notes = body.notes.trim()

  const view = viewOf(c, c.var.today(), c.var.config.historyStart)
  const before = await c.var.service.build(view.asOf)
  if (!before.transactions.some((entry) => entry.txn.id === id))
    return c.text("transaction not found in the current period", 404)

  await c.var.service.setNotes(id, notes)

  const after = await c.var.service.build(view.asOf)
  const updated = after.transactions.find((entry) => entry.txn.id === id)
  if (!updated) return c.text("transaction disappeared", 500)
  return c.html(
    <TransactionRow
      entry={updated}
      month={view.isCurrent ? undefined : view.month}
      people={c.var.config.people}
    />
  )
})

/**
 * Lunch Money's reviewed flag, mirrored from a classifying tag.
 *
 * Classifying a row is reviewing it, so the flag goes on with the tag and
 * comes off with it — the row is back in this app's queue then, and leaving it
 * ticked in Lunch Money would say the opposite. A person tag says whose it
 * was, not what it was, and leaves the flag alone.
 *
 * Never on a pending row. The spec says every pending transaction is
 * reported unreviewed whatever it was told, so the flag could not stick, and
 * nobody has checked whether the write is refused instead — which would take
 * the tag down with it.
 */
function reviewStatusFor(
  txn: LmTransaction,
  action: TagAction,
  tags: string[]
): ReviewStatus | undefined {
  if (action.kind !== "classify" || txn.is_pending) return undefined
  return tags.includes(action.tag) ? "reviewed" : "unreviewed"
}

/**
 * Tagging. Returns the updated row plus out-of-band swaps for the summary, so
 * one click both reclassifies the transaction and moves the headline number.
 */
dashboardRoutes.post("/transactions/:id/tag", async (c) => {
  const id = Number.parseInt(c.req.param("id"), 10)
  if (Number.isNaN(id)) return c.text("bad transaction id", 400)

  let action: TagAction
  try {
    action = parseTagAction(
      c.req.query("tag") ?? "",
      c.var.config.people.map((p) => p.tag),
      c.req.query("set")
    )
  } catch (e) {
    return c.text((e as Error).message, 400)
  }

  /*
   * Which rows the summary line is counting, as the list told the button.
   * Absent when the post did not come from a rendered list — a test, or a
   * page from before this shipped — and then the line is left alone rather
   * than swapped with a figure over the wrong set.
   */
  const shown = shownIds(await c.req.parseBody())

  const view = viewOf(c, c.var.today(), c.var.config.historyStart)
  const before = await c.var.service.build(view.asOf)
  const target = before.transactions.find((entry) => entry.txn.id === id)
  if (!target) return c.text("transaction not found in the current period", 404)

  const tags = nextTags(tagNames(target.txn), action)
  await c.var.service.setTags(id, tags, reviewStatusFor(target.txn, action, tags))

  const after = await c.var.service.build(view.asOf)
  const updated = after.transactions.find((entry) => entry.txn.id === id)
  if (!updated) return c.text("transaction disappeared", 500)

  /*
   * Tagging a charge recurring when no plan item is linked to it takes it out
   * of the allowance without putting it in the plan, so the picker opens
   * straight away rather than waiting to be found on the budget page.
   */
  if (
    action.kind === "classify" &&
    action.tag === "recurring" &&
    tags.includes("recurring") &&
    isUnplanned(updated)
  )
    c.header("HX-Trigger-After-Settle", JSON.stringify({ openLink: String(id) }))

  return c.html(
    <>
      <TransactionRow
        entry={updated}
        month={view.isCurrent ? undefined : view.month}
        people={c.var.config.people}
      />
      {/*
        Everything after the row is out of band, and all of it is wrapped in a
        <template>. HTMX 2 parses the whole response in the context its first
        tag implies, which for a <tr> is the inside of a table: a <div> there
        is foster-parented, and a <table> inside that div — the cashflow list
        in Cash on hand — closes the context and spills its own rows out as
        siblings of this one, into the transaction list. A <template> parses
        its contents afresh, and HTMX unwraps it before the out-of-band swap.
      */}
      <template>
        {/*
        The count comes back out of band with the row, so the badge falls as
        the queue does. That is the whole point of the number: a triage
        session is a sequence of these, and a badge that only settled on a
        full page load spent the entire session showing a figure from before
        it started.
      */}
        <ReviewCount count={after.needsReview} oob />
        {/*
        The caption over the list moves with them. It counts the rows on
        screen rather than re-running the filter, because a row that stops
        matching stays where it is — see `hx-include` on the tag button.
      */}
        {shown ? (
          <SummaryLine
            summary={summarise(after.transactions.filter((entry) => shown.has(entry.txn.id)))}
            oob
          />
        ) : null}
        <Allowance dashboard={after} />
        <Boxes dashboard={after} projected={view.isCurrent} />
      </template>
    </>
  )
})

const linkFromOf = (c: Query): LinkFrom =>
  c.req.query("from") === "budget" ? "budget" : "dashboard"

/**
 * A transaction the picker may be about: one filed as recurring and linked to
 * nothing, inside the window the budget page lists. The dashboard's own rows
 * are inside that window too, since it ends on the day being viewed.
 */
async function unplannedTxn(c: { var: AppEnv["Variables"] }, asOf: IsoDate, id: number) {
  const rows = await c.var.service.unplanned(asOf)
  return rows.find((entry) => entry.txn.id === id)
}

/** HTMX partial: the picker, ranked, for the modal `LinkButton` opens. */
dashboardRoutes.get("/transactions/:id/link", async (c) => {
  const id = Number.parseInt(c.req.param("id"), 10)
  if (Number.isNaN(id)) return c.text("bad transaction id", 400)
  const view = viewOf(c, c.var.today(), c.var.config.historyStart)
  const [entry, items] = await Promise.all([
    unplannedTxn(c, view.asOf, id),
    c.var.service.planItems(view.asOf),
  ])
  if (!entry) return c.text("not a recurring charge missing from the plan", 404)
  return c.html(
    <LinkPicker
      txn={entry.txn}
      candidates={rankLinks(entry.txn, items)}
      month={view.isCurrent ? undefined : view.month}
      from={linkFromOf(c)}
    />
  )
})

/**
 * Write the link. From the dashboard, the reply is the row; from the budget
 * page, a reload, since the charge leaves one table and changes another.
 * Either way `linked` closes the modal.
 */
dashboardRoutes.post("/transactions/:id/recurring", async (c) => {
  const id = Number.parseInt(c.req.param("id"), 10)
  if (Number.isNaN(id)) return c.text("bad transaction id", 400)
  const body = await c.req.parseBody()
  const itemId = typeof body.item === "string" ? Number.parseInt(body.item, 10) : Number.NaN
  if (Number.isNaN(itemId)) return c.text("no plan item in the form", 400)

  const view = viewOf(c, c.var.today(), c.var.config.historyStart)
  const [entry, items] = await Promise.all([
    unplannedTxn(c, view.asOf, id),
    c.var.service.planItems(view.asOf),
  ])
  if (!entry) return c.text("not a recurring charge missing from the plan", 404)
  // Only an item the picker could have offered: one in the plan, not income.
  if (!items.some((item) => item.id === itemId && !item.is_income))
    return c.text("no such item in the plan", 400)

  try {
    await c.var.service.linkRecurring(id, itemId)
  } catch (e) {
    return c.text(`Lunch Money refused the link: ${(e as Error).message}`, 502)
  }

  c.header("HX-Trigger", "linked")
  if (linkFromOf(c) === "budget") {
    c.header("HX-Refresh", "true")
    return c.body(null)
  }
  const after = await c.var.service.build(view.asOf)
  const updated = after.transactions.find((e) => e.txn.id === id)
  if (!updated) return c.text("transaction disappeared", 500)
  return c.html(
    <TransactionRow
      entry={updated}
      month={view.isCurrent ? undefined : view.month}
      people={c.var.config.people}
    />
  )
})
