/**
 * @jest-environment node
 */
import Stripe from "stripe"
import { NextRequest } from "next/server"

const EAR_WEBHOOK_SECRET = "whsec_ear_test"
const SPONSOR_WEBHOOK_SECRET = "whsec_sponsor_test"
const DONATION_ID = "11111111-1111-4111-8111-111111111111"
const LISTING_ID = "22222222-2222-4222-8222-222222222222"

type DonationRow = {
  id: string
  payment_status: string
  stripe_account: "ear" | "sponsor"
  stripe_checkout_session_id: string | null
  stripe_payment_intent_id: string | null
  stripe_charge_id: string | null
  amount: number
}

type ListingRow = {
  id: string
  payment_status: string
  stripe_payment_intent_id: string | null
  stripe_charge_id: string | null
  status: string
}

const mockCaptureMessage = jest.fn()
const mockTrySendInternalDonationNotifications = jest.fn()

const db = {
  donations: new Map<string, DonationRow>(),
  listings: new Map<string, ListingRow>(),
  webhookEvents: new Set<string>(),
  donationIdReads: [] as Array<DonationRow | null>,
  beforeDonationUpdate: null as null | (() => void),
}

jest.mock("@/lib/config/env", () => ({
  getServerEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    STRIPE_SECRET_KEY: "sk_test_ear",
    STRIPE_WEBHOOK_SECRET: EAR_WEBHOOK_SECRET,
    STRIPE_SPONSOR_SECRET_KEY: "sk_test_sponsor",
    STRIPE_SPONSOR_WEBHOOK_SECRET: SPONSOR_WEBHOOK_SECRET,
  }),
}))

jest.mock("@/lib/email/trySendInternalDonationNotifications", () => ({
  trySendInternalDonationNotifications: (...args: unknown[]) =>
    mockTrySendInternalDonationNotifications(...args),
}))

jest.mock("@sentry/nextjs", () => ({
  captureMessage: (...args: unknown[]) => mockCaptureMessage(...args),
  captureException: jest.fn(),
}))

jest.mock("@/lib/launch-flags", () => ({
  isSentryDisabled: () => false,
}))

function findDonation(filters: Array<{ column: string; value: unknown }>): DonationRow | null {
  const idFilter = filters.find((filter) => filter.column === "id")
  if (idFilter && db.donationIdReads.length > 0) {
    const sequenced = db.donationIdReads.shift() ?? null
    if (sequenced) {
      db.donations.set(sequenced.id, sequenced)
    }
    return sequenced ? { ...sequenced } : null
  }

  for (const donation of db.donations.values()) {
    const matches = filters.every((filter) => donation[filter.column as keyof DonationRow] === filter.value)
    if (matches) return { ...donation }
  }
  return null
}

function findListing(filters: Array<{ column: string; value: unknown }>): ListingRow | null {
  for (const listing of db.listings.values()) {
    const matches = filters.every((filter) => listing[filter.column as keyof ListingRow] === filter.value)
    if (matches) return { ...listing }
  }
  return null
}

function createQuery(table: string) {
  const filters: Array<{ column: string; value: unknown }> = []

  const query = {
    select: () => query,
    eq: (column: string, value: unknown) => {
      filters.push({ column, value })
      return query
    },
    maybeSingle: async () => {
      if (table === "stripe_webhook_events") {
        const id = filters.find((filter) => filter.column === "id")?.value
        return { data: typeof id === "string" && db.webhookEvents.has(id) ? { id } : null, error: null }
      }
      if (table === "donations") {
        return { data: findDonation(filters), error: null }
      }
      if (table === "listings") {
        return { data: findListing(filters), error: null }
      }
      throw new Error(`unexpected maybeSingle table ${table}`)
    },
    single: async () => {
      if (table === "listings") {
        const data = findListing(filters)
        return data ? { data, error: null } : { data: null, error: { message: "not found" } }
      }
      if (table === "donations") {
        const data = findDonation(filters)
        return data ? { data, error: null } : { data: null, error: { message: "not found" } }
      }
      throw new Error(`unexpected single table ${table}`)
    },
    insert: async (row: { id: string }) => {
      if (table !== "stripe_webhook_events") {
        throw new Error(`unexpected insert table ${table}`)
      }
      db.webhookEvents.add(row.id)
      return { error: null }
    },
    update: (patch: Record<string, unknown>) => {
      const updateFilters: Array<{ column: string; value: unknown }> = []

      const applyUpdate = () => {
        if (table === "donations") {
          db.beforeDonationUpdate?.()
          const current = [...db.donations.values()].find((donation) =>
            updateFilters.every((filter) => donation[filter.column as keyof DonationRow] === filter.value),
          )
          if (!current) return null
          const updated = { ...current, ...patch } as DonationRow
          db.donations.set(current.id, updated)
          return updated
        }
        if (table === "listings") {
          const current = [...db.listings.values()].find((listing) =>
            updateFilters.every((filter) => listing[filter.column as keyof ListingRow] === filter.value),
          )
          if (!current) return null
          const updated = { ...current, ...patch } as ListingRow
          db.listings.set(current.id, updated)
          return updated
        }
        throw new Error(`unexpected update table ${table}`)
      }

      const builder = {
        eq: (column: string, value: unknown) => {
          updateFilters.push({ column, value })
          return builder
        },
        select: async () => {
          const updated = applyUpdate()
          return { data: updated ? [{ id: updated.id }] : [], error: null }
        },
        then: (
          resolve: (value: { error: null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) => {
          try {
            applyUpdate()
            return Promise.resolve(resolve({ error: null }))
          } catch (error) {
            return Promise.resolve(reject ? reject(error) : Promise.reject(error))
          }
        },
      }

      return builder
    },
  }

  return query
}

jest.mock("@/lib/supabase/service", () => ({
  getSupabaseServiceClient: () => ({
    from: (table: string) => createQuery(table),
  }),
}))

import { POST } from "./route"

const stripe = new Stripe("sk_test_ear", {
  apiVersion: "2026-02-25.clover",
})

function seedDonation(overrides: Partial<DonationRow> = {}): DonationRow {
  const donation: DonationRow = {
    id: DONATION_ID,
    payment_status: "requires_payment",
    stripe_account: "ear",
    stripe_checkout_session_id: "cs_s1",
    stripe_payment_intent_id: null,
    stripe_charge_id: null,
    amount: 2500,
    ...overrides,
  }
  db.donations.set(donation.id, donation)
  return donation
}

function signedRequest(payload: object, secret: string): NextRequest {
  const body = JSON.stringify(payload)
  const signature = stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret,
  })
  return new NextRequest("http://localhost/api/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": signature },
    body,
  })
}

function checkoutCompletedEvent(options: {
  eventId: string
  sessionId: string
  donationId?: string
  listingId?: string
  paymentIntentId?: string
  amountTotal?: number
}) {
  const entityType = options.listingId ? "listing" : "donation"
  const entityId = options.listingId ?? options.donationId ?? DONATION_ID
  return {
    id: options.eventId,
    object: "event",
    type: "checkout.session.completed",
    created: 1_700_000_000,
    data: {
      object: {
        id: options.sessionId,
        object: "checkout.session",
        payment_status: "paid",
        payment_intent: options.paymentIntentId ?? "pi_paid",
        amount_total: options.amountTotal ?? 2500,
        metadata: {
          entity_type: entityType,
          entity_id: entityId,
        },
      },
    },
  }
}

describe("POST /api/stripe/webhook donation settlement", () => {
  beforeEach(() => {
    db.donations.clear()
    db.listings.clear()
    db.webhookEvents.clear()
    db.donationIdReads = []
    db.beforeDonationUpdate = null
    mockCaptureMessage.mockReset()
    mockTrySendInternalDonationNotifications.mockReset()
    mockTrySendInternalDonationNotifications.mockResolvedValue(undefined)
    jest.spyOn(console, "log").mockImplementation(() => {})
    jest.spyOn(console, "warn").mockImplementation(() => {})
    jest.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it("settles a valid EAR gift when the stored Session ID matches", async () => {
    seedDonation({ stripe_account: "ear", stripe_checkout_session_id: "cs_ear" })

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({ eventId: "evt_ear_paid", sessionId: "cs_ear", paymentIntentId: "pi_ear" }),
        EAR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "paid",
      stripe_checkout_session_id: "cs_ear",
      stripe_payment_intent_id: "pi_ear",
      stripe_account: "ear",
    })
    expect(mockTrySendInternalDonationNotifications).toHaveBeenCalled()
    expect(mockCaptureMessage).not.toHaveBeenCalled()
  })

  it("settles a valid Mignolo gift when the sponsor secret verifies and the stored Session ID matches", async () => {
    seedDonation({ stripe_account: "sponsor", stripe_checkout_session_id: "cs_mignolo" })

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({
          eventId: "evt_mignolo_paid",
          sessionId: "cs_mignolo",
          paymentIntentId: "pi_mignolo",
        }),
        SPONSOR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "paid",
      stripe_checkout_session_id: "cs_mignolo",
      stripe_payment_intent_id: "pi_mignolo",
      stripe_account: "sponsor",
    })
    expect(mockCaptureMessage).not.toHaveBeenCalled()
  })

  it("settles an authorized persisted replacement Session S2", async () => {
    seedDonation({ stripe_account: "ear", stripe_checkout_session_id: "cs_s2" })

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({ eventId: "evt_s2_paid", sessionId: "cs_s2", paymentIntentId: "pi_s2" }),
        EAR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "paid",
      stripe_checkout_session_id: "cs_s2",
      stripe_payment_intent_id: "pi_s2",
    })
    expect(mockCaptureMessage).not.toHaveBeenCalled()
  })

  it("auto-settles a paid Session only when a durable re-read stores that Session ID", async () => {
    seedDonation({ stripe_account: "ear", stripe_checkout_session_id: "cs_s1" })
    db.donationIdReads = [
      {
        id: DONATION_ID,
        payment_status: "requires_payment",
        stripe_account: "ear",
        stripe_checkout_session_id: "cs_s2",
        stripe_payment_intent_id: null,
        stripe_charge_id: null,
        amount: 2500,
      },
    ]

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({ eventId: "evt_s2_reread", sessionId: "cs_s2", paymentIntentId: "pi_s2" }),
        EAR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "paid",
      stripe_payment_intent_id: "pi_s2",
    })
    expect(mockCaptureMessage).not.toHaveBeenCalled()
  })

  it("alerts on an unexpected paid S2 without overwriting stored S1", async () => {
    seedDonation({ stripe_account: "ear", stripe_checkout_session_id: "cs_s1" })

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({ eventId: "evt_unexpected_s2", sessionId: "cs_s2", paymentIntentId: "pi_s2" }),
        EAR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "requires_payment",
      stripe_checkout_session_id: "cs_s1",
      stripe_payment_intent_id: null,
    })
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      "Unmatched paid donation Checkout Session",
      expect.objectContaining({
        extra: expect.objectContaining({
          donationId: DONATION_ID,
          eventSessionId: "cs_s2",
          storedSessionId: "cs_s1",
          verifiedAccount: "ear",
          paymentStatus: "requires_payment",
          paymentIntentId: "pi_s2",
        }),
      }),
    )
    expect(mockTrySendInternalDonationNotifications).not.toHaveBeenCalled()
  })

  it("does not settle a paid event from account and metadata when the stored Session ID is null", async () => {
    seedDonation({ stripe_account: "ear", stripe_checkout_session_id: null })

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({ eventId: "evt_null_session", sessionId: "cs_paid", paymentIntentId: "pi_paid" }),
        EAR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "requires_payment",
      stripe_checkout_session_id: null,
      stripe_payment_intent_id: null,
    })
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      "Unmatched paid donation Checkout Session",
      expect.objectContaining({
        extra: expect.objectContaining({
          donationId: DONATION_ID,
          eventSessionId: "cs_paid",
          storedSessionId: null,
          reason: "stored_session_id_null",
        }),
      }),
    )
  })

  it("does not let a Mignolo-signed event settle a retargeted EAR donation", async () => {
    seedDonation({
      stripe_account: "ear",
      stripe_checkout_session_id: "cs_old_mignolo",
    })

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({
          eventId: "evt_late_mignolo",
          sessionId: "cs_old_mignolo",
          paymentIntentId: "pi_old_mignolo",
        }),
        SPONSOR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "requires_payment",
      stripe_account: "ear",
      stripe_payment_intent_id: null,
    })
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      "Donation webhook account mismatch",
      expect.objectContaining({
        extra: expect.objectContaining({
          donationId: DONATION_ID,
          verifiedAccount: "sponsor",
          rowAccount: "ear",
        }),
      }),
    )
  })

  it("does not let an EAR-signed event settle a historical sponsor donation", async () => {
    seedDonation({
      stripe_account: "sponsor",
      stripe_checkout_session_id: "cs_mignolo",
    })

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({
          eventId: "evt_ear_on_sponsor",
          sessionId: "cs_mignolo",
          paymentIntentId: "pi_mignolo",
        }),
        EAR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)?.payment_status).toBe("requires_payment")
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      "Donation webhook account mismatch",
      expect.objectContaining({
        extra: expect.objectContaining({
          verifiedAccount: "ear",
          rowAccount: "sponsor",
        }),
      }),
    )
  })

  it("writes the charge ID from payment_intent.succeeded when the PaymentIntent and account match", async () => {
    seedDonation({
      stripe_account: "ear",
      payment_status: "paid",
      stripe_checkout_session_id: "cs_ear",
      stripe_payment_intent_id: "pi_ear",
    })

    const response = await POST(
      signedRequest(
        {
          id: "evt_pi_ear",
          object: "event",
          type: "payment_intent.succeeded",
          created: 1_700_000_000,
          data: {
            object: {
              id: "pi_ear",
              object: "payment_intent",
              latest_charge: "ch_ear",
              metadata: { entity_type: "donation", entity_id: DONATION_ID },
            },
          },
        },
        EAR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)?.stripe_charge_id).toBe("ch_ear")
  })

  it("does not attach a late Mignolo PaymentIntent to a retargeted donation", async () => {
    seedDonation({
      stripe_account: "ear",
      payment_status: "requires_payment",
      stripe_checkout_session_id: null,
      stripe_payment_intent_id: null,
    })

    const response = await POST(
      signedRequest(
        {
          id: "evt_pi_late_mignolo",
          object: "event",
          type: "payment_intent.succeeded",
          created: 1_700_000_000,
          data: {
            object: {
              id: "pi_old_mignolo",
              object: "payment_intent",
              latest_charge: "ch_old_mignolo",
              metadata: { entity_type: "donation", entity_id: DONATION_ID },
            },
          },
        },
        SPONSOR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "requires_payment",
      stripe_payment_intent_id: null,
      stripe_charge_id: null,
      stripe_account: "ear",
    })
  })

  it("marks a matching Mignolo donation refunded and leaves a mismatched EAR row unchanged", async () => {
    seedDonation({
      stripe_account: "sponsor",
      payment_status: "paid",
      stripe_payment_intent_id: "pi_mignolo",
      stripe_charge_id: "ch_mignolo",
    })

    const matched = await POST(
      signedRequest(
        {
          id: "evt_refund_mignolo",
          object: "event",
          type: "charge.refunded",
          created: 1_700_000_000,
          data: {
            object: {
              id: "ch_mignolo",
              object: "charge",
              payment_intent: "pi_mignolo",
            },
          },
        },
        SPONSOR_WEBHOOK_SECRET,
      ),
    )

    expect(matched.status).toBe(200)
    expect(db.donations.get(DONATION_ID)?.payment_status).toBe("refunded")

    db.webhookEvents.clear()
    seedDonation({
      stripe_account: "ear",
      payment_status: "paid",
      stripe_payment_intent_id: "pi_mignolo",
      stripe_charge_id: "ch_mignolo",
    })

    const mismatched = await POST(
      signedRequest(
        {
          id: "evt_refund_mismatch",
          object: "event",
          type: "charge.refunded",
          created: 1_700_000_000,
          data: {
            object: {
              id: "ch_mignolo",
              object: "charge",
              payment_intent: "pi_mignolo",
            },
          },
        },
        SPONSOR_WEBHOOK_SECRET,
      ),
    )

    expect(mismatched.status).toBe(200)
    expect(db.donations.get(DONATION_ID)?.payment_status).toBe("paid")
  })

  it("does not settle a donation retargeted between lookup and the guarded Checkout update", async () => {
    seedDonation({
      stripe_account: "sponsor",
      stripe_checkout_session_id: "cs_mignolo",
    })
    db.beforeDonationUpdate = () => {
      db.donations.set(DONATION_ID, {
        id: DONATION_ID,
        payment_status: "requires_payment",
        stripe_account: "ear",
        stripe_checkout_session_id: null,
        stripe_payment_intent_id: null,
        stripe_charge_id: null,
        amount: 2500,
      })
    }

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({
          eventId: "evt_retarget_race",
          sessionId: "cs_mignolo",
          paymentIntentId: "pi_mignolo",
        }),
        SPONSOR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.donations.get(DONATION_ID)).toMatchObject({
      payment_status: "requires_payment",
      stripe_account: "ear",
      stripe_checkout_session_id: null,
      stripe_payment_intent_id: null,
    })
    expect(mockTrySendInternalDonationNotifications).not.toHaveBeenCalled()
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      "Unmatched paid donation Checkout Session",
      expect.objectContaining({
        extra: expect.objectContaining({
          donationId: DONATION_ID,
          eventSessionId: "cs_mignolo",
          storedSessionId: null,
          verifiedAccount: "sponsor",
          paymentStatus: "requires_payment",
          reason: "guarded_checkout_update_matched_zero_rows",
        }),
      }),
    )
  })

  it("still settles listing fee Checkout on EAR", async () => {
    db.listings.set(LISTING_ID, {
      id: LISTING_ID,
      payment_status: "requires_payment",
      stripe_payment_intent_id: null,
      stripe_charge_id: null,
      status: "draft",
    })

    const response = await POST(
      signedRequest(
        checkoutCompletedEvent({
          eventId: "evt_listing_paid",
          sessionId: "cs_listing",
          listingId: LISTING_ID,
          paymentIntentId: "pi_listing",
        }),
        EAR_WEBHOOK_SECRET,
      ),
    )

    expect(response.status).toBe(200)
    expect(db.listings.get(LISTING_ID)).toMatchObject({
      payment_status: "paid",
      stripe_payment_intent_id: "pi_listing",
      status: "pending",
    })
  })
})
