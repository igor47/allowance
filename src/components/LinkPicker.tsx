/**
 * Linking a recurring charge to the plan item it belongs to.
 *
 * A charge filed as recurring with no link is counted by neither the
 * allowance nor the plan. The API can write the link, so this is where the
 * fix happens; it cannot create an item, so "new item" is a trip to Lunch
 * Money, and back here afterwards to link it.
 *
 * One modal per page, in `Layout`, filled by htmx from `GET
 * /transactions/:id/link` when a `LinkButton` is clicked.
 */

import { decodeEntities } from "../domain/budget"
import type { LinkCandidate } from "../domain/linking"
import { accountNameOf, type LmTransaction } from "../lunchmoney/types"
import { cents, shortDate } from "./format"

/** Where Lunch Money's own recurring items are managed. */
export const LM_RECURRING_URL = "https://my.lunchmoney.app/recurring"

/** Where the picker was opened from, which decides what a link sends back. */
export type LinkFrom = "dashboard" | "budget"

const query = (month: string | undefined, from: LinkFrom) => {
  const params = new URLSearchParams()
  if (month) params.set("month", month)
  if (from === "budget") params.set("from", "budget")
  const s = params.toString()
  return s ? `?${s}` : ""
}

export const LinkButton = ({ id, month, from }: { id: number; month?: string; from: LinkFrom }) => (
  <button
    type="button"
    class="btn btn-sm btn-outline-warning link-open py-0"
    hx-get={`/transactions/${id}/link${query(month, from)}`}
    hx-target="#link-modal .modal-content"
    data-bs-toggle="modal"
    data-bs-target="#link-modal"
    title="Filed as recurring, but no plan item is linked to it — so it is in neither number"
  >
    not in plan · link
  </button>
)

/** The empty shell `LinkButton` fills. Rendered once, by `Layout`. */
export const LinkModal = () => (
  <div
    class="modal fade"
    role="dialog"
    id="link-modal"
    tabindex={-1}
    aria-labelledby="link-title"
    aria-hidden="true"
  >
    <div class="modal-dialog modal-dialog-scrollable">
      <div class="modal-content">
        <div class="modal-body text-secondary small">Loading…</div>
      </div>
    </div>
  </div>
)

const itemName = (c: LinkCandidate) =>
  decodeEntities(c.item.payee?.trim() || c.item.description?.trim() || "unnamed")

const itemFacts = (c: LinkCandidate) =>
  [cents(Math.abs(Number.parseFloat(c.item.amount))), c.item.cadence, c.item.account_name]
    .filter(Boolean)
    .join(" · ")

export const LinkPicker = ({
  txn,
  candidates,
  month,
  from,
}: {
  txn: LmTransaction
  candidates: LinkCandidate[]
  month?: string
  from: LinkFrom
}) => {
  const suggested = candidates.filter((c) => c.suggested)
  /*
   * From the dashboard the reply is the row, swapped where it stands. From the
   * budget page the reply asks for a reload instead, because a link moves a
   * row out of one table and changes the state of another.
   */
  const target =
    from === "budget"
      ? { "hx-swap": "none" }
      : { "hx-target": `#txn-${txn.id}`, "hx-swap": "outerHTML" }
  const post = {
    "hx-post": `/transactions/${txn.id}/recurring${query(month, from)}`,
    ...target,
  }
  return (
    <>
      <div class="modal-header">
        <div>
          <h2 class="modal-title h6" id="link-title">
            Link to a plan item
          </h2>
          <div class="small text-secondary" id="link-txn">
            {shortDate(txn.date)} · {txn.payee} · {cents(Number.parseFloat(txn.amount))} ·{" "}
            {accountNameOf(txn)}
          </div>
        </div>
        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close" />
      </div>
      <div class="modal-body">
        <div class="alert alert-danger py-2 small link-error d-none" role="alert" />
        {suggested.length > 0 ? (
          <form {...post} class="list-group mb-3" id="link-suggestions">
            {suggested.map((c) => (
              <button
                type="submit"
                name="item"
                value={String(c.item.id)}
                class="list-group-item list-group-item-action"
              >
                <div class="d-flex justify-content-between gap-2">
                  <span class="fw-medium">{itemName(c)}</span>
                  <span class="small text-secondary text-nowrap">{itemFacts(c)}</span>
                </div>
                {c.reasons.length > 0 ? (
                  <div class="small text-secondary">{c.reasons.join(" · ")}</div>
                ) : null}
              </button>
            ))}
          </form>
        ) : (
          <p class="small text-secondary">Nothing in the plan looks like this charge.</p>
        )}
        {candidates.length > 0 ? (
          <form {...post} class="input-group input-group-sm mb-3" id="link-other">
            <select name="item" class="form-select" aria-label="Any plan item">
              {candidates.map((c) => (
                <option value={String(c.item.id)}>
                  {itemName(c)} — {itemFacts(c)}
                </option>
              ))}
            </select>
            <button type="submit" class="btn btn-outline-secondary">
              Link
            </button>
          </form>
        ) : null}
        <p class="small text-secondary mb-0">
          Not in the plan yet?{" "}
          <a href={LM_RECURRING_URL} target="_blank" rel="noopener" id="link-new">
            Add a new item in Lunch Money ↗
          </a>
          , then link it here. The API cannot create one.
        </p>
      </div>
    </>
  )
}
