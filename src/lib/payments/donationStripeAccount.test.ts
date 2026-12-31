import {
  donationStripeAccountForRecipient,
  isEarDonation,
} from "./donationStripeAccount"

describe("isEarDonation", () => {
  it("treats null/undefined recipient as EAR", () => {
    expect(isEarDonation(null)).toBe(true)
    expect(isEarDonation(undefined)).toBe(true)
  })

  it("treats recipient id as an artist gift", () => {
    expect(isEarDonation("550e8400-e29b-41d4-a716-446655440000")).toBe(false)
  })
})

describe("donationStripeAccountForRecipient", () => {
  it("routes every new donation to the ear Stripe account", () => {
    expect(donationStripeAccountForRecipient()).toBe("ear")
  })
})
