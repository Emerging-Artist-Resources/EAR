/**
 * @jest-environment jsdom
 */
import posthog, { type CaptureResult } from "posthog-js"

import { createPostHogConfig, prepareAnalyticsEvent } from "@/lib/analytics/posthog"

describe("cookieless SDK payload", () => {
  it("keeps a real form capture and drops the sensitive URL fields", async () => {
    window.history.replaceState(
      {},
      "",
      "/forms?returnTo=/profile/settings&email=secret@example.com",
    )
    window.location.hash = "paid"
    Object.defineProperty(document, "referrer", {
      configurable: true,
      get: () => "https://ear.org/auth/callback?code=secret",
    })

    const raw: CaptureResult[] = []
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("posthog did not capture")), 5000)
      const config = createPostHogConfig("https://us.i.posthog.com", "production")
      posthog.init("phc_test_cookieless", {
        ...config,
        before_send: (event) => {
          raw.push(event)
          if (event.event === "listing_submitted") {
            clearTimeout(timeout)
            resolve()
          }
          return null
        },
      })
      posthog.capture("listing_submitted", {
        user_type: "member",
        listing_id: "listing-1",
        listing_type: "performance",
        payment_required: true,
        listing_title: "Secret premiere",
      })
    })

    const submitted = raw.find((event) => event.event === "listing_submitted")
    expect(submitted).toBeDefined()
    expect(JSON.stringify(submitted?.properties)).toContain("returnTo")
    expect(JSON.stringify(submitted?.properties)).toContain("secret@example.com")
    expect(String(submitted?.properties.$referrer)).toContain("code=secret")

    const result = prepareAnalyticsEvent(submitted!, "production")

    expect(result).not.toBeNull()
    expect(result?.properties.distinct_id).toBe("$posthog_cookieless")
    expect(result?.properties.$process_person_profile).toBe(false)
    expect(result?.properties).toMatchObject({
      environment: "production",
      user_type: "member",
      listing_id: "listing-1",
      listing_type: "performance",
      payment_required: true,
    })
    expect(result?.properties.$current_url).toBeUndefined()
    expect(result?.properties.$pathname).toBeUndefined()
    expect(result?.properties.$host).toBeUndefined()
    expect(result?.properties.$referrer).toBeUndefined()
    expect(result?.properties.listing_title).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain("returnTo")
    expect(JSON.stringify(result)).not.toContain("secret@example.com")
    expect(JSON.stringify(result)).not.toContain("code=secret")
  })
})
