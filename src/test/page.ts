/**
 * What the page says, in the page's own vocabulary.
 *
 * The other half of "a scenario says what the UI should look like". Every
 * selector in the suite lives in this file, so a class rename is one edit
 * rather than a search — `.hero-number` alone used to be hardcoded in seven
 * places and `.month-chart-hover > div` in four.
 *
 * A session holds one app, and therefore one cache, across the requests made
 * through it. That matters: tagging is supposed to patch the cache rather than
 * re-read the window, and a page object that made a fresh app per request
 * could never notice the difference.
 */

import { parseHTML } from "linkedom"
import { parse } from "parse5"
import { useTestApp } from "./app"
import type { World } from "./world"

const text = (node: Element | null | undefined): string => node?.textContent?.trim() ?? ""
const all = (root: ParentNode, selector: string): Element[] =>
  Array.from(root.querySelectorAll(selector)) as Element[]

export interface Row {
  id: number
  /** The Lunch Money date, as rendered. */
  date: string
  /** The posted date, shown only when it differs from the date. */
  posted: string
  payee: string
  /** The statement descriptor, on the payee's hover, when it says more than the payee. */
  descriptor: string
  /** Category, channel, place — the start of the line under the payee. */
  facts: string
  /** Why it was classified the way it was. */
  reason: string
  /** Lunch Money's note, when there is one. */
  note: string
  /** True when the bucket pill is outlined: the app inferred it, nobody said so. */
  inferred: boolean
  /** As rendered, to the cent. */
  amount: string
  badge: string
  /** The account chip, present only for accounts other than the card. */
  account: string
  unreviewed: boolean
  notCounted: boolean
  /** Which tag buttons are lit. */
  activeTags: string[]
  /** Every button the row ends in, in order: the four tags, then the people. */
  tagButtons: string[]
  taggable: boolean
  /** Offers the plan-item picker: recurring, and linked to nothing in the plan. */
  linkable: boolean
}

function rowOf(tr: Element): Row {
  const cells = all(tr, "td")
  const payee = tr.querySelector(".txn-payee .fw-medium")
  const title = payee?.getAttribute("title") ?? ""
  const classes = tr.getAttribute("class") ?? ""
  return {
    id: Number.parseInt((tr.getAttribute("id") ?? "txn-0").slice(4), 10),
    date: text(cells[0]).split("↳")[0]?.trim() ?? "",
    posted: text(tr.querySelector(".txn-posted")).replace(/^↳\s*/, ""),
    payee: text(payee),
    // Only when it says more than the payee, as the row itself decides.
    descriptor: title === text(payee) ? "" : title,
    facts: text(tr.querySelector(".txn-facts")),
    reason: text(tr.querySelector(".txn-reason")),
    note: text(tr.querySelector(".txn-note")),
    inferred: ((cells[3]?.querySelector(".badge")?.getAttribute("class") ?? "") as string).includes(
      "inferred"
    ),
    amount: text(cells[2]),
    badge: text(cells[3]?.querySelector(".badge")),
    account: text(tr.querySelector(".txn-account")),
    unreviewed: classes.includes("unreviewed"),
    notCounted: classes.includes("not-counted"),
    activeTags: all(tr, "button.tag-btn")
      .filter((b) => !(b.getAttribute("class") ?? "").includes("btn-outline-secondary"))
      .map((b) => text(b)),
    tagButtons: all(tr, "button.tag-btn").map((b) => text(b)),
    taggable: all(tr, "button.tag-btn").length > 0,
    linkable: tr.querySelector(".link-open") !== null,
  }
}

export interface Stat {
  label: string
  value: string
  detail: string
}

/** The cashflow projection under Cash on hand. */
export interface Cashflow {
  /** The line you click: the low point, or that there is none. */
  low: string
  /** One per flow, as rendered: date, what, signed amount, balance after. */
  rows: { on: string; label: string; amount: string; balance: string }[]
  /** The items with no account, as one sentence; empty when there are none. */
  unplaced: string
}

/** The bits of a page that both the dashboard and the budget page have. */
class Page {
  constructor(readonly doc: Document) {}

  /** The one big number, whichever page it is on. */
  get hero(): string {
    return text(this.doc.querySelector(".hero-number"))
  }

  /** Warnings and notices, in the order they appear. */
  get banners(): string[] {
    return all(this.doc, ".alert").map((a) => text(a).replace(/\s+/g, " "))
  }

  get monthLabel(): string {
    return text(this.doc.querySelector(".dropdown-toggle"))
  }

  /** The whole sync menu as one string — states, ages and all. */
  get sync(): string {
    return text(this.doc.querySelector("#sync")).replace(/\s+/g, " ")
  }

  get navLinks(): [string, string][] {
    return all(this.doc, "nav .nav-link").map((n) => [n.getAttribute("href") ?? "", text(n)])
  }

  get activeNav(): string {
    return this.doc.querySelector("nav .nav-link.active")?.getAttribute("href") ?? ""
  }

  get title(): string {
    return text(this.doc.querySelector("title"))
  }
}

export class DashboardPage extends Page {
  constructor(
    doc: Document,
    private readonly session: Session,
    /** The query this page was loaded with, so a click keeps the month. */
    private readonly query = ""
  ) {
    super(doc)
  }

  /** As the app does on its own filter links: change one thing, keep the rest. */
  private withParam(name: string, value: string): string {
    const params = new URLSearchParams(this.query.replace(/^\?/, ""))
    params.set(name, value)
    return `?${params}`
  }

  get stats(): Stat[] {
    return all(this.doc, "#boxes .col").map((col) => ({
      label: text(col.querySelector(".stat-label")),
      value: text(col.querySelector(".stat-number")),
      detail: text(col.querySelector(".card-body > .small")),
    }))
  }

  get cashflow(): Cashflow {
    const root = this.doc.querySelector("#cashflow")
    return {
      low: text(root?.querySelector("summary")),
      rows: all(root ?? this.doc, "#cashflow tbody tr").map((tr) => {
        const [on, label, amount, balance] = all(tr, "td").map((td) => text(td))
        return { on: on ?? "", label: label ?? "", amount: amount ?? "", balance: balance ?? "" }
      }),
      unplaced: text(root?.querySelector("[data-unplaced]")),
    }
  }

  get statLabels(): string[] {
    return this.stats.map((s) => s.label)
  }

  get rows(): Row[] {
    // Not the cashflow table under Cash on hand, which is also a tbody.
    return all(this.doc, "tbody tr")
      .filter((tr) => !tr.closest("#cashflow"))
      .map(rowOf)
  }

  row(id: number): Row | undefined {
    const tr = this.doc.querySelector(`[id="txn-${id}"]`)
    return tr ? rowOf(tr as Element) : undefined
  }

  /**
   * The two axes, as the bar shows them: what kind, and whose.
   *
   * `activeView` reads the dropdown's own label when a secondary view is
   * chosen, which is the assertion that the menu is not hiding the selection.
   */
  /*
   * Scoped to `.filter-bar` throughout: every row carries button groups of its
   * own for tagging, so an unscoped `.btn-group` finds the last transaction on
   * the page rather than the filter bar.
   */
  get activeView(): string {
    const chip = this.doc.querySelector(
      ".filter-bar .btn-group:first-child .btn-secondary:not(.dropdown-toggle)"
    )
    const menu = this.doc.querySelector(".filter-bar .dropdown-toggle.btn-secondary")
    return text(chip ?? menu).replace(/\d+$/, "")
  }

  /** The person chip that is lit, or "" when the list is not narrowed to one. */
  get activePerson(): string {
    return text(this.doc.querySelector(".filter-bar .btn-group:last-child .btn-secondary"))
  }

  /** Where a chip points, so a test can check what clicking it would do. */
  linkFor(label: string): string {
    const chip = all(this.doc, ".filter-bar a").find((a) => text(a).replace(/\d+$/, "") === label)
    return chip?.getAttribute("href") ?? ""
  }

  /** The count on the review filter's badge, or 0 when it is absent. */
  get reviewCount(): number {
    return Number.parseInt(text(this.doc.querySelector("#txn-list #review-count")) || "0", 10)
  }

  /** "12 transactions · $340 total · $220 against the allowance". */
  get summary(): string {
    return text(this.doc.querySelector("#txn-summary")).replace(/\s+/g, " ")
  }

  /** What the list tells the tag route it is showing, as `hx-include` sends it. */
  private get shown(): string {
    return this.doc.querySelector("#txn-shown")?.getAttribute("value") ?? ""
  }

  get empty(): boolean {
    return text(this.doc.querySelector("#txn-list p.fst-italic")).startsWith("Nothing here")
  }

  /** The empty-state sentence in full, which names the person when there is one. */
  get emptyMessage(): string {
    return text(this.doc.querySelector("#txn-list p.fst-italic"))
  }

  /**
   * What the table tells the stylesheet about its own width: how many buttons
   * a row ends in, and how many of those are people. The layout below 900px
   * weights the two groups by these, and the column above 900px is sized from
   * the first — none of which a test can see any other way.
   */
  get tagColumns(): string {
    return this.doc.querySelector(".txn-table")?.getAttribute("style") ?? ""
  }

  get chart(): Chart {
    return new Chart(this.doc)
  }

  /**
   * Press a chip, following the href the page actually rendered.
   *
   * The difference from `filter`/`person` below matters: those ask for a
   * state directly, while this asks what the bar does when you click it. A
   * chip is allowed to change more than the parameter it is named after —
   * the review chip drops the person — and only this can see that.
   */
  click(label: string): Promise<DashboardPage> {
    return this.session.dashboard(this.linkFor(label).replace(/^\//, ""))
  }

  /** Go straight to a view, keeping whatever else the query holds. */
  filter(name: string): Promise<DashboardPage> {
    return this.session.dashboard(this.withParam("filter", name))
  }

  /** Narrow to one person, leaving the view alone. */
  person(name: string): Promise<DashboardPage> {
    return this.session.dashboard(this.withParam("who", name))
  }

  month(month: string): Promise<DashboardPage> {
    return this.session.dashboard(this.withParam("month", month))
  }

  /**
   * Click a tag button. Returns the fragment HTMX would swap in.
   *
   * The ids of the rows on screen go with the click, because the button's
   * `hx-include` sends them — which is what lets the summary line come back
   * counting the set the reader is looking at. `Session.tag` without them is
   * the same request made by hand, and gets no summary.
   */
  tag(id: number, tag: string): Promise<TagResult> {
    return this.session.tag(id, tag, "", this.shown)
  }
}

/** One hover column per day of the calendar month, whatever today is. */
class Chart {
  constructor(private readonly doc: Document) {}

  private get hits(): Element[] {
    return all(this.doc, ".month-chart-hover > div")
  }

  get columns(): number {
    return this.hits.length
  }

  /** The tooltip for the nth day of the month, counting from 1. */
  day(dayOfMonth: number): string {
    return this.hits[dayOfMonth - 1]?.getAttribute("data-bs-title") ?? ""
  }

  get tips(): string[] {
    return this.hits.map((h) => h.getAttribute("data-bs-title") ?? "")
  }
}

export class BudgetPage extends Page {
  /** The whole summary block, for asserting a figure appears in it. */
  get summary(): string {
    return text(this.doc.querySelector("#budget")).replace(/\s+/g, " ")
  }

  /** "Recurring, not in the plan": each row as date, payee and amount. */
  get unplanned(): { date: string; payee: string; amount: string }[] {
    return all(this.doc, "#unplanned tbody tr").map((tr) => {
      const cells = all(tr, "td")
      return {
        date: text(cells[0]),
        payee: text(cells[1]?.querySelector("div") ?? null),
        amount: text(cells[2]),
      }
    })
  }

  /** The total in that section's heading, or null when the section is absent. */
  get unplannedTotal(): string | null {
    const heading = this.doc.querySelector("#unplanned h2 .tabular")
    return heading ? text(heading) : null
  }

  get commitments(): { payee: string; state: string }[] {
    return all(this.doc, "#budget .budget-table tbody tr").map((tr) => ({
      payee: text(tr.querySelector("td")),
      state: text(tr.querySelector(".badge")),
    }))
  }

  get payees(): string[] {
    return this.commitments.map((c) => c.payee)
  }

  /** Per-row: the amortised rate, per month and per day, and what actually lands this month. */
  get rates(): {
    payee: string
    monthly: string
    perDay: string
    dueThisPeriod: string
    dates: string
  }[] {
    return all(this.doc, "#budget .budget-table tbody tr").map((tr) => {
      const cells = all(tr, "td")
      const due = cells[5]
      // The cell holds the amount, then a small line naming the dates.
      const dates = due?.querySelector(".small")
      return {
        payee: text(tr.querySelector("td")),
        monthly: text(cells[3]),
        perDay: text(cells[4]),
        dueThisPeriod: text(due).replace(text(dates), "").trim(),
        dates: text(dates),
      }
    })
  }
}

/** The plan-item picker, as the modal is filled with it. */
export class LinkPickerPage {
  constructor(
    readonly status: number,
    private readonly doc: Document
  ) {}

  /** The charge the picker is about, as its header describes it. */
  get about(): string {
    return text(this.doc.querySelector("#link-txn")).replace(/\s+/g, " ")
  }

  /** The items offered up front: name, the plan item's id, and why. */
  get suggestions(): { name: string; id: number; reasons: string }[] {
    return all(this.doc, "#link-suggestions button[name='item']").map((b) => ({
      name: text(b.querySelector(".fw-medium")),
      id: Number.parseInt(b.getAttribute("value") ?? "0", 10),
      reasons: text(b.querySelector("div.small")),
    }))
  }

  /** Every item in the full list, by name. */
  get everything(): string[] {
    return all(this.doc, "#link-other option").map((o) => text(o).split(" — ")[0] ?? "")
  }

  get newItemHref(): string | null {
    return this.doc.querySelector("#link-new")?.getAttribute("href") ?? null
  }
}

/** A parse5 node, as much of one as `TagResult.inTheBrowser` reads. */
interface Parsed {
  nodeName: string
  attrs?: { name: string; value: string }[]
  childNodes?: Parsed[]
  content?: Parsed
}

const attr = (node: Parsed, name: string): string | null =>
  node.attrs?.find((a) => a.name === name)?.value ?? null

/** Every node under this one, template contents included. */
const descendants = (node: Parsed): Parsed[] =>
  [...(node.childNodes ?? []), ...(node.content ? [node.content] : [])].flatMap((child) => [
    child,
    ...descendants(child),
  ])

/**
 * What comes back from a tag click: the row, plus the summary swapped out of
 * band — inside a `<template>`, which HTMX unwraps before swapping it. Reads
 * look there the way HTMX does, so content left outside one is not found.
 */
export class TagResult {
  constructor(
    readonly status: number,
    private readonly doc: Document,
    private readonly html: string
  ) {}

  static async of(response: Response): Promise<TagResult> {
    const html = await response.text()
    return new TagResult(response.status, parseHTML(html).document as unknown as Document, html)
  }

  /**
   * The response as the browser actually builds it, which linkedom does not.
   *
   * HTMX 2 parses a response as `<body><template>…</template></body>`, so the
   * HTML5 tree builder applies its table rules once the first tag is a `<tr>`:
   * a `<div>` after it is foster-parented, and a `<table>` inside that div
   * closes the context and leaves its rows behind as siblings of the first.
   * linkedom builds the tree the markup describes and never shows any of
   * that, so this reads the same text through parse5, which follows the spec.
   *
   * `rows` counts the rows HTMX would swap in place of the clicked one: those
   * outside a template and outside an out-of-band element.
   */
  get inTheBrowser(): { rows: number; swapsOutOfBand: string[]; cashflowRows: number } {
    const tree = parse(
      `<body><template class="internal-htmx-wrapper">${this.html}</template></body>`
    ) as unknown as Parsed
    const wrapper = descendants(tree).find((n) => n.nodeName === "template")
    const fragment = wrapper?.content
    if (!fragment) throw new Error("parse5 built no template")

    let rows = 0
    const main = (node: Parsed) => {
      for (const child of node.childNodes ?? []) {
        if (child.nodeName === "template" || attr(child, "hx-swap-oob") !== null) continue
        if (child.nodeName === "tr") rows++
        main(child)
      }
    }
    main(fragment)

    const oob: Parsed[] = []
    const out = (node: Parsed) => {
      for (const child of node.childNodes ?? []) {
        if (attr(child, "hx-swap-oob") !== null) oob.push(child)
        else if (child.nodeName === "template" && child.content) out(child.content)
      }
    }
    out(fragment)

    const cashflow = oob.flatMap(descendants).find((n) => attr(n, "id") === "cashflow")
    return {
      rows,
      swapsOutOfBand: oob.map((n) => attr(n, "id") ?? ""),
      cashflowRows: cashflow ? descendants(cashflow).filter((n) => n.nodeName === "tr").length : 0,
    }
  }

  /** The out-of-band half, as HTMX sees it: the contents of the templates. */
  private get oob(): ParentNode[] {
    return all(this.doc, "template").map((t) => (t as HTMLTemplateElement).content)
  }

  private find(selector: string): Element | null {
    for (const root of this.oob) {
      const hit = root.querySelector(selector)
      if (hit) return hit
    }
    return null
  }

  get row(): Row | undefined {
    const tr = all(this.doc, "tr").find((n) => !n.closest("template"))
    return tr ? rowOf(tr) : undefined
  }

  get hero(): string {
    return text(this.find("#allowance .hero-number"))
  }

  /** The caption over the list, recounted over the rows that are still on it. */
  get summary(): string {
    return text(this.find("#txn-summary")).replace(/\s+/g, " ")
  }

  /** The review badge that came back with the row, so the queue can shrink. */
  get reviewCount(): number {
    return Number.parseInt(text(this.find("#review-count")) || "0", 10)
  }

  /** Out-of-band swaps only work if HTMX is told to make them. */
  get swapsOutOfBand(): string[] {
    return this.oob.flatMap((root) =>
      all(root, "[hx-swap-oob]").map((n) => n.getAttribute("id") ?? "")
    )
  }
}

/**
 * One browser session against one world: one app, one cache, many requests.
 */
export class Session {
  private readonly app: ReturnType<typeof useTestApp>

  constructor(readonly world: World) {
    this.app = useTestApp(world)
  }

  get client() {
    return this.app.client
  }

  get logs() {
    return this.app.logs
  }

  private async doc(response: Response): Promise<Document> {
    return parseHTML(await response.text()).document as unknown as Document
  }

  async dashboard(query = ""): Promise<DashboardPage> {
    return new DashboardPage(await this.doc(await this.app.get(`/${query}`)), this, query)
  }

  async budget(query = ""): Promise<BudgetPage> {
    return new BudgetPage(await this.doc(await this.app.get(`/budget${query}`)))
  }

  /** The HTMX partial, as a filter click fetches it. */
  async transactions(query = ""): Promise<DashboardPage> {
    return new DashboardPage(
      await this.doc(await this.app.get(`/transactions${query}`)),
      this,
      query
    )
  }

  async tag(id: number, tag: string, query = "", shown?: string): Promise<TagResult> {
    const form =
      shown === undefined
        ? undefined
        : {
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ shown }).toString(),
          }
    const response = await this.app.post(`/transactions/${id}/tag?tag=${tag}${query}`, form)
    return await TagResult.of(response)
  }

  /** Save a note, as the row's form does on Enter. Returns the row that comes back. */
  async note(id: number, notes: string, query = ""): Promise<TagResult> {
    const response = await this.app.post(`/transactions/${id}/note${query}`, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ notes }).toString(),
    })
    return await TagResult.of(response)
  }

  async picker(id: number, query = ""): Promise<LinkPickerPage> {
    const response = await this.app.get(`/transactions/${id}/link${query}`)
    return new LinkPickerPage(response.status, await this.doc(response))
  }

  /** Pick a plan item, as the picker's form posts it. */
  async link(
    id: number,
    item: number,
    query = ""
  ): Promise<{ status: number; headers: Headers; result: TagResult }> {
    const response = await this.app.post(`/transactions/${id}/recurring${query}`, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ item: String(item) }).toString(),
    })
    const headers = response.headers
    return {
      status: response.status,
      headers,
      result: await TagResult.of(response),
    }
  }

  async refresh(): Promise<Page> {
    return new Page(await this.doc(await this.app.post("/refresh")))
  }

  async syncFragment(): Promise<Page> {
    return new Page(await this.doc(await this.app.get("/sync")))
  }

  /** For status codes and headers, where a parsed document says nothing. */
  async get(path: string, init?: RequestInit): Promise<Response> {
    return await this.app.get(path, init)
  }

  async post(path: string, init?: RequestInit): Promise<Response> {
    return await this.app.post(path, init)
  }
}

export function visit(world: World): Session {
  return new Session(world)
}

/** The common case: load the dashboard for a world and look at it. */
export function dashboard(world: World, query = ""): Promise<DashboardPage> {
  return visit(world).dashboard(query)
}

export function budgetPage(world: World, query = ""): Promise<BudgetPage> {
  return visit(world).budget(query)
}
