import posthog from "posthog-js"

import { isListingFormEvent, pickListingEventProperties } from "@/lib/analytics/event-properties"
import type { AnalyticsListingType } from "@/lib/analytics/listing-type"
import {
  isExactListingFormRoute,
  isExcludedAnalyticsPath,
  isPostHogEnabled,
  isPostHogReady,
} from "@/lib/analytics/posthog"
import type { AnalyticsUserType } from "@/lib/analytics/user-type"

type AnalyticsEventProperties = {
  listing_viewed: {
    listing_id: string
    listing_type: AnalyticsListingType
    user_type: AnalyticsUserType
  }
  filter_applied: {
    selected_types: AnalyticsListingType[]
    scope: "all" | "subset"
    user_type: AnalyticsUserType
  }
  listing_form_opened: {
    user_type: AnalyticsUserType
  }
  listing_form_started: {
    listing_type: AnalyticsListingType
    user_type: AnalyticsUserType
  }
  listing_submitted: {
    listing_id: string
    listing_type: AnalyticsListingType
    payment_required: boolean
    user_type: AnalyticsUserType
  }
}

export type AnalyticsEventName = keyof AnalyticsEventProperties

function canCaptureOnPath(event: string, pathname: string): boolean {
  if (isListingFormEvent(event)) {
    if (isExactListingFormRoute(pathname)) return true
    return !isExcludedAnalyticsPath(pathname)
  }
  return !isExcludedAnalyticsPath(pathname)
}

export function captureAnalyticsEvent<K extends AnalyticsEventName>(
  event: K,
  properties: AnalyticsEventProperties[K],
): void {
  try {
    if (typeof window === "undefined") return
    if (!isPostHogEnabled() || !isPostHogReady()) return
    if (!canCaptureOnPath(event, window.location.pathname)) return
    posthog.capture(event, pickListingEventProperties(event, properties))
  } catch {
    // Analytics must not break listing creation, navigation, or checkout.
  }
}
