import { describe, expect, test } from "bun:test"
import { CARD, CHECKING } from "../test/accounts"
import { recurringItem as item } from "../test/factories"
import { aCharge } from "../test/world"
import { amountSimilarity, nameSimilarity, rankLinks } from "./linking"

const words = (...w: string[]) => new Set(w)

describe("name similarity", () => {
  test("a short name inside a long descriptor is a whole match", () => {
    expect(nameSimilarity(words("prime"), words("amazon", "prime", "membership", "amzn"))).toBe(1)
  })

  test("a prefix counts, since descriptors run words together", () => {
    expect(nameSimilarity(words("netflix"), words("netflixcom"))).toBe(1)
  })

  test("nothing in common is nothing", () => {
    expect(nameSimilarity(words("gym"), words("grocer"))).toBe(0)
    expect(nameSimilarity(words(), words("grocer"))).toBe(0)
  })
})

describe("amount similarity", () => {
  test("the same to the cent on the dollar is a match", () => {
    expect(amountSimilarity(100, 100.5)).toBe(1)
  })

  test("falls off with the difference, and is gone at half", () => {
    expect(amountSimilarity(75, 100)).toBe(0.5)
    expect(amountSimilarity(50, 100)).toBe(0)
  })
})

describe("ranking plan items for a charge", () => {
  const charge = aCharge({ on: "2026-08-10", amount: 100, payee: "A Phone Company", account: CARD })

  test("the item with the same name, amount and card comes first", () => {
    const phone = item({ payee: "Phone Company", amount: "100.0000" })
    const gym = item({ payee: "A Gym", amount: "100.0000" })
    const [first, second] = rankLinks(charge, [gym, phone])
    expect(first?.item).toBe(phone)
    expect(first?.reasons).toEqual(["name matches", "same amount", `on ${CARD}`])
    expect(first?.suggested).toBe(true)
    expect(second?.item).toBe(gym)
  })

  test("a cheaper plan after a downgrade is still found by its name", () => {
    const phone = item({ payee: "Phone Company", amount: "80.0000" })
    const [first] = rankLinks(charge, [item({ payee: "A Gym", amount: "15.0000" }), phone])
    expect(first?.item).toBe(phone)
    expect(first?.reasons).toContain("similar amount")
  })

  test("an item already paid this month is marked down, and says why", () => {
    const paid = item({
      payee: "Phone Company",
      amount: "100.0000",
      transactions_within_range: [{ id: 999_999, date: "2026-08-02" }],
    })
    const waiting = item({
      payee: "Phone Company",
      amount: "100.0000",
      missing_dates_within_range: ["2026-08-10"],
    })
    const [first, second] = rankLinks(charge, [paid, waiting])
    expect(first?.item).toBe(waiting)
    expect(first?.reasons).toContain("still waiting this month")
    expect(second?.reasons).toContain("already paid this month")
  })

  test("the charge itself being the linked one is not a reason to mark it down", () => {
    const linked = item({
      payee: "Phone Company",
      amount: "100.0000",
      transactions_within_range: [{ id: charge.id, date: charge.date }],
    })
    expect(rankLinks(charge, [linked])[0]?.reasons).not.toContain("already paid this month")
  })

  test("income is never offered", () => {
    const payroll = item({ payee: "Phone Company", amount: "-100.0000", is_income: true })
    expect(rankLinks(charge, [payroll])).toEqual([])
  })

  test("nothing alike is listed but not suggested", () => {
    const rent = item({ payee: "A Landlord", amount: "2000.0000", account_name: CHECKING })
    const [only] = rankLinks(charge, [rent])
    expect(only?.suggested).toBe(false)
    expect(only?.reasons).toEqual([])
  })
})
