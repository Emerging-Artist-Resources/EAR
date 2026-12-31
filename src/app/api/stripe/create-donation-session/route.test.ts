/**
 * @jest-environment node
 */
import { NextRequest } from "next/server"

const ARTIST_ID = "550e8400-e29b-41d4-a716-446655440000"
const DONATION_ID = "11111111-1111-4111-8111-111111111111"
const EAR_SECRET = "sk_test_ear"
const SPONSOR_SECRET = "sk_test_sponsor"

type DonationRow = {
  id: string
  amount: number
  base_gift_cents: number
  stripe_account: "ear" | "sponsor"
  currency: string
  payment_status: string
  donor_id: string | null
  donor_email: string
  recipient_user_id: string | null
  recipient_name: string | null
  message: string | null
  stripe_checkout_session_id: string | null
  cover_card_fee: boolean
  cover_fiscal_fee: boolean
  designation_option_id: string | null
  designation_label_snapshot: string | null
}

const db = {
  donation: null as DonationRow | null,
  updatedSessionId: null as string | null,
}

const mockSessionsCreate = jest.fn()
const mockSessionsRetrieve = jest.fn()
const mockStripeConstructor = jest.fn()

jest.mock("stripe", () => {
  return jest.fn().mockImplementation((secret: string) => {
    mockStripeConstructor(secret)
    return {
      checkout: {
        sessions: {
          create: (...args: unknown[]) => mockSessionsCreate(...args),
          retrieve: (...args: unknown[]) => mockSessionsRetrieve(...args),
        },
      },
    }
  })
})

jest.mock("@/lib/config/env", () => ({
  getServerEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    STRIPE_SECRET_KEY: EAR_SECRET,
    STRIPE_WEBHOOK_SECRET: "whsec_ear_test",
    STRIPE_SPONSOR_SECRET_KEY: SPONSOR_SECRET,
    STRIPE_SPONSOR_WEBHOOK_SECRET: "whsec_sponsor_test",
  }),
}))

jest.mock("@/lib/auth/helpers", () => ({
  getAuthenticatedUser: async () => null,
}))

jest.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({}),
}))

jest.mock("@/features/profile/server/artistDonationRecipient", () => ({
  getDonationRecipientByUserId: async (userId: string) => {
    if (userId !== ARTIST_ID) return null
    return {
      id: ARTIST_ID,
      name: "Test Artist",
      slug: "test-artist",
      fiscal_sponsorship_status: "approved",
      profile_type: "artist",
      organization_name: null,
      donation_page_title: null,
      donation_designation_config: null,
    }
  },
  isApprovedRecipient: (profile: { fiscal_sponsorship_status: string }) =>
    profile.fiscal_sponsorship_status === "approved",
}))

jest.mock("@/lib/supabase/service", () => ({
  getSupabaseServiceClient: () => ({
    from: (table: string) => {
      if (table !== "donations") {
        throw new Error(`unexpected table ${table}`)
      }
      const query = {
        select: () => query,
        eq: () => query,
        single: async () =>
          db.donation
            ? { data: { ...db.donation }, error: null }
            : { data: null, error: { message: "not found" } },
        update: (patch: { stripe_checkout_session_id?: string }) => ({
          eq: async () => {
            db.updatedSessionId = patch.stripe_checkout_session_id ?? null
            if (db.donation && patch.stripe_checkout_session_id) {
              db.donation = {
                ...db.donation,
                stripe_checkout_session_id: patch.stripe_checkout_session_id,
              }
            }
            return { error: null }
          },
        }),
      }
      return query
    },
  }),
}))

import { POST } from "./route"

function seedDonation(overrides: Partial<DonationRow> = {}): DonationRow {
  const donation: DonationRow = {
    id: DONATION_ID,
    amount: 2500,
    base_gift_cents: 2500,
    stripe_account: "ear",
    currency: "usd",
    payment_status: "requires_payment",
    donor_id: null,
    donor_email: "donor@example.com",
    recipient_user_id: ARTIST_ID,
    recipient_name: "Test Artist",
    message: null,
    stripe_checkout_session_id: null,
    cover_card_fee: false,
    cover_fiscal_fee: false,
    designation_option_id: null,
    designation_label_snapshot: null,
    ...overrides,
  }
  db.donation = donation
  return donation
}

function checkoutRequest(): NextRequest {
  return new NextRequest("http://localhost/api/stripe/create-donation-session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ donationId: DONATION_ID }),
  })
}

describe("POST /api/stripe/create-donation-session", () => {
  beforeEach(() => {
    db.donation = null
    db.updatedSessionId = null
    mockSessionsCreate.mockReset()
    mockSessionsRetrieve.mockReset()
    mockStripeConstructor.mockReset()
    mockSessionsCreate.mockResolvedValue({
      id: "cs_ear_new",
      url: "https://checkout.stripe.com/c/pay/cs_ear_new",
    })
  })

  it("creates a new artist gift Checkout Session on EAR Stripe", async () => {
    seedDonation({ stripe_account: "ear", recipient_user_id: ARTIST_ID })

    const response = await POST(checkoutRequest())
    const json = await response.json()

    expect(response.status).toBe(200)
    expect(json.data.url).toBe("https://checkout.stripe.com/c/pay/cs_ear_new")
    expect(mockStripeConstructor).toHaveBeenCalledWith(EAR_SECRET)
    expect(mockStripeConstructor).not.toHaveBeenCalledWith(SPONSOR_SECRET)
    expect(mockSessionsCreate).toHaveBeenCalledTimes(1)
    expect(mockSessionsCreate.mock.calls[0][0].metadata).toMatchObject({
      entity_type: "donation",
      entity_id: DONATION_ID,
      stripe_account: "ear",
      recipient_user_id: ARTIST_ID,
    })
    expect(db.updatedSessionId).toBe("cs_ear_new")
  })

  it("blocks Checkout create for an unresolved Mignolo donation", async () => {
    seedDonation({
      stripe_account: "sponsor",
      payment_status: "requires_payment",
      stripe_checkout_session_id: null,
    })

    const response = await POST(checkoutRequest())
    const json = await response.json()

    expect(response.status).toBe(400)
    expect(json.error.message).toBe("This donation cannot start a new checkout")
    expect(mockStripeConstructor).not.toHaveBeenCalled()
    expect(mockSessionsCreate).not.toHaveBeenCalled()
    expect(mockSessionsRetrieve).not.toHaveBeenCalled()
    expect(db.updatedSessionId).toBeNull()
  })

  it("blocks Checkout reuse for an unresolved Mignolo donation with a stored Session", async () => {
    seedDonation({
      stripe_account: "sponsor",
      payment_status: "requires_payment",
      stripe_checkout_session_id: "cs_mignolo_open",
    })

    const response = await POST(checkoutRequest())
    const json = await response.json()

    expect(response.status).toBe(400)
    expect(json.error.message).toBe("This donation cannot start a new checkout")
    expect(mockStripeConstructor).not.toHaveBeenCalled()
    expect(mockSessionsRetrieve).not.toHaveBeenCalled()
    expect(mockSessionsCreate).not.toHaveBeenCalled()
    expect(db.donation?.stripe_checkout_session_id).toBe("cs_mignolo_open")
  })

  it("returns a retryable error when EAR Session retrieve throws", async () => {
    seedDonation({
      stripe_account: "ear",
      stripe_checkout_session_id: "cs_ear_existing",
    })
    mockSessionsRetrieve.mockRejectedValue(new Error("Stripe timeout"))

    const response = await POST(checkoutRequest())
    const json = await response.json()

    expect(response.status).toBe(503)
    expect(json.error).toEqual({
      code: "SERVICE_UNAVAILABLE",
      message: "Unable to start checkout. Please try again.",
    })
    expect(json.data?.url).toBeUndefined()
    expect(mockSessionsRetrieve).toHaveBeenCalledWith("cs_ear_existing")
    expect(mockSessionsCreate).not.toHaveBeenCalled()
    expect(db.updatedSessionId).toBeNull()
    expect(db.donation?.stripe_checkout_session_id).toBe("cs_ear_existing")
  })

  it("does not replace a completed Session while the donation still requires payment", async () => {
    seedDonation({
      stripe_account: "ear",
      payment_status: "requires_payment",
      stripe_checkout_session_id: "cs_ear_complete",
    })
    mockSessionsRetrieve.mockResolvedValue({
      id: "cs_ear_complete",
      status: "complete",
      payment_status: "paid",
      url: null,
    })

    const response = await POST(checkoutRequest())
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.error).toEqual({
      code: "CONFLICT",
      message: "Your payment is being confirmed.",
    })
    expect(json.data?.url).toBeUndefined()
    expect(mockSessionsRetrieve).toHaveBeenCalledWith("cs_ear_complete")
    expect(mockSessionsCreate).not.toHaveBeenCalled()
    expect(db.updatedSessionId).toBeNull()
    expect(db.donation?.stripe_checkout_session_id).toBe("cs_ear_complete")
  })
})
