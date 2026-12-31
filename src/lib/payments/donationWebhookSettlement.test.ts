import {
  checkoutSessionMatchesStoredAttempt,
  donationMatchesWebhookAccount,
} from "./donationWebhookSettlement"

describe("donationMatchesWebhookAccount", () => {
  it("allows EAR-signed events only on ear rows", () => {
    expect(donationMatchesWebhookAccount("ear", "ear")).toBe(true)
    expect(donationMatchesWebhookAccount("ear", "sponsor")).toBe(false)
  })

  it("allows sponsor-signed events only on sponsor rows", () => {
    expect(donationMatchesWebhookAccount("sponsor", "sponsor")).toBe(true)
    expect(donationMatchesWebhookAccount("sponsor", "ear")).toBe(false)
  })
})

describe("checkoutSessionMatchesStoredAttempt", () => {
  it("matches only the stored Checkout Session ID", () => {
    expect(checkoutSessionMatchesStoredAttempt("cs_s2", "cs_s2")).toBe(true)
    expect(checkoutSessionMatchesStoredAttempt("cs_s2", "cs_s1")).toBe(false)
    expect(checkoutSessionMatchesStoredAttempt("cs_s2", null)).toBe(false)
  })
})
