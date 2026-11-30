import posthog from "posthog-js"

import { captureAnalyticsEvent } from "@/lib/analytics/capture"
import {
  flushListingFormStarted,
  initialListingFormStartedState,
  listingSubmissionDecision,
  reduceListingFormOpened,
  reduceListingFormStarted,
  type ListingSubmissionOutcome,
} from "@/lib/analytics/listing-form-events"
import { initPostHog } from "@/lib/analytics/posthog"
import { analyticsUserType } from "@/lib/analytics/user-type"

jest.mock("posthog-js", () => ({
  __esModule: true,
  default: {
    init: jest.fn(),
    capture: jest.fn(),
    identify: jest.fn(),
  },
}))

const capture = jest.mocked(posthog.capture)
const identify = jest.mocked(posthog.identify)

const ENV_KEYS = [
  "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN",
  "NEXT_PUBLIC_POSTHOG_HOST",
  "NEXT_PUBLIC_POSTHOG_ENABLED",
  "NEXT_PUBLIC_VERCEL_ENV",
] as const

describe("analyticsUserType", () => {
  it("maps staff roles to admin, other signed-in users to member, and signed-out users to anonymous", () => {
    expect(analyticsUserType("ADMIN", true)).toBe("admin")
    expect(analyticsUserType("REVIEWER", true)).toBe("admin")
    expect(analyticsUserType("EDITOR", true)).toBe("admin")
    expect(analyticsUserType("USER", true)).toBe("member")
    expect(analyticsUserType(undefined, true)).toBe("member")
    expect(analyticsUserType("ADMIN", false)).toBe("anonymous")
    expect(analyticsUserType(undefined, false)).toBe("anonymous")
  })
})

describe("listing form open", () => {
  it("sends once per open and again after close", () => {
    const first = reduceListingFormOpened(false, { isOpen: true, isNewListing: true, authReady: true })
    expect(first).toEqual({ sent: true, capture: true })

    const again = reduceListingFormOpened(first.sent, { isOpen: true, isNewListing: true, authReady: true })
    expect(again).toEqual({ sent: true, capture: false })

    const closed = reduceListingFormOpened(again.sent, { isOpen: false, isNewListing: true, authReady: true })
    expect(closed).toEqual({ sent: false, capture: false })

    const reopened = reduceListingFormOpened(closed.sent, { isOpen: true, isNewListing: true, authReady: true })
    expect(reopened).toEqual({ sent: true, capture: true })
  })

  it("waits for auth and does not send an edit open", () => {
    const waiting = reduceListingFormOpened(false, { isOpen: true, isNewListing: true, authReady: false })
    expect(waiting).toEqual({ sent: false, capture: false })

    const ready = reduceListingFormOpened(waiting.sent, { isOpen: true, isNewListing: true, authReady: true })
    expect(ready.capture).toBe(true)

    expect(reduceListingFormOpened(false, { isOpen: true, isNewListing: false, authReady: true })).toEqual({
      sent: false,
      capture: false,
    })
  })
})

describe("listing form started", () => {
  it("sends the first type change once per open", () => {
    const first = reduceListingFormStarted(initialListingFormStartedState, {
      isNewListing: true,
      authReady: true,
      listingType: "performance",
    })
    expect(first.captureType).toBe("performance")

    const second = reduceListingFormStarted(first.state, {
      isNewListing: true,
      authReady: true,
      listingType: "class",
    })
    expect(second.captureType).toBeNull()
    expect(second.state.sent).toBe(true)
  })

  it("does not send an edit change", () => {
    const decision = reduceListingFormStarted(initialListingFormStartedState, {
      isNewListing: false,
      authReady: true,
      listingType: "audition",
    })
    expect(decision.captureType).toBeNull()
    expect(decision.state).toEqual(initialListingFormStartedState)
  })

  it("sends a pending type once auth is ready", () => {
    const pending = reduceListingFormStarted(initialListingFormStartedState, {
      isNewListing: true,
      authReady: false,
      listingType: "creative",
    })
    expect(pending.captureType).toBeNull()

    const flushed = flushListingFormStarted(pending.state, { isNewListing: true, authReady: true })
    expect(flushed.captureType).toBe("creative")
    expect(flushListingFormStarted(flushed.state, { isNewListing: true, authReady: true }).captureType).toBeNull()
  })
})

describe("listing submitted", () => {
  const blocked: ListingSubmissionOutcome["type"][] = [
    "validation_failed",
    "photo_upload_failed",
    "post_threw",
    "missing_id",
    "put_edit",
    "approved_resubmit",
    "checkout_failed",
    "checkout_missing_url",
    "checkout_abandoned",
  ]

  it("sends once for a created listing whether or not payment is required", () => {
    const paid = listingSubmissionDecision(new Set(), {
      type: "created",
      listingId: "listing-1",
      paymentRequired: true,
    })
    expect(paid.capture).toBe(true)

    const free = listingSubmissionDecision(new Set(), {
      type: "created",
      listingId: "listing-2",
      paymentRequired: false,
    })
    expect(free.capture).toBe(true)

    expect(
      listingSubmissionDecision(paid.sentIds, { type: "created", listingId: "listing-1", paymentRequired: true })
        .capture,
    ).toBe(false)
    expect(
      listingSubmissionDecision(paid.sentIds, { type: "created", listingId: "listing-2", paymentRequired: false })
        .capture,
    ).toBe(true)
  })

  it("does not send again when checkout fails, and does not send without a created listing", () => {
    const created = listingSubmissionDecision(new Set(), {
      type: "created",
      listingId: "listing-1",
      paymentRequired: true,
    })

    for (const type of ["checkout_failed", "checkout_missing_url", "checkout_abandoned"] as const) {
      const followUp = listingSubmissionDecision(created.sentIds, { type })
      expect(followUp.capture).toBe(false)
      expect(followUp.sentIds).toBe(created.sentIds)
    }

    for (const type of blocked) {
      expect(listingSubmissionDecision(new Set(), { type } as ListingSubmissionOutcome).capture).toBe(false)
    }
  })
})

describe("captureAnalyticsEvent", () => {
  beforeEach(() => {
    capture.mockReset()
    identify.mockReset()
    window.history.replaceState({}, "", "/calendar")
    process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN = "phc_test"
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com"
    process.env.NEXT_PUBLIC_POSTHOG_ENABLED = "true"
    process.env.NEXT_PUBLIC_VERCEL_ENV = "production"
    initPostHog()
  })

  afterEach(() => {
    for (const key of ENV_KEYS) delete process.env[key]
  })

  it("does not throw when capture throws, and does not identify the visitor", () => {
    capture.mockImplementation(() => {
      throw new Error("analytics down")
    })

    expect(() =>
      captureAnalyticsEvent("listing_submitted", {
        listing_id: "listing-1",
        listing_type: "performance",
        payment_required: true,
        user_type: "member",
      }),
    ).not.toThrow()
    expect(identify).not.toHaveBeenCalled()
  })

  it("does not queue a form event from an excluded route outside the exception", () => {
    window.history.replaceState({}, "", "/profile/settings")
    captureAnalyticsEvent("listing_form_opened", { user_type: "member" })
    expect(capture).not.toHaveBeenCalled()

    window.history.replaceState({}, "", "/forms")
    captureAnalyticsEvent("listing_form_opened", { user_type: "member" })
    expect(capture).toHaveBeenCalledWith("listing_form_opened", { user_type: "member" })
  })

  it("does not queue listing views from an excluded route", () => {
    window.history.replaceState({}, "", "/profile/listings")
    captureAnalyticsEvent("listing_viewed", {
      listing_id: "listing-1",
      listing_type: "class",
      user_type: "anonymous",
    })
    expect(capture).not.toHaveBeenCalled()
  })
})
