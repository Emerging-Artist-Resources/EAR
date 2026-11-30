import type { Properties } from "posthog-js"

import { type AnalyticsListingType, toAnalyticsListingType } from "@/lib/analytics/listing-type"
import type { AnalyticsUserType } from "@/lib/analytics/user-type"

export const LISTING_FORM_EVENTS = [
  "listing_form_opened",
  "listing_form_started",
  "listing_submitted",
] as const

export type ListingFormEvent = (typeof LISTING_FORM_EVENTS)[number]

const LISTING_FORM_EVENT_SET = new Set<string>(LISTING_FORM_EVENTS)

export function isListingFormEvent(event: string): event is ListingFormEvent {
  return LISTING_FORM_EVENT_SET.has(event)
}

function userType(value: unknown): AnalyticsUserType | null {
  if (value === "anonymous" || value === "member" || value === "admin") return value
  return null
}

function listingType(value: unknown): AnalyticsListingType | null {
  return typeof value === "string" ? toAnalyticsListingType(value) : null
}

function selectedTypes(value: unknown): AnalyticsListingType[] | null {
  if (!Array.isArray(value)) return null
  const types: AnalyticsListingType[] = []
  for (const entry of value) {
    const type = listingType(entry)
    if (type) types.push(type)
  }
  return types
}

/** Copies only the closed property set for one custom event. Unknown keys are dropped. */
export function pickListingEventProperties(event: string, source: Properties): Properties {
  const next: Properties = {}
  const user = userType(source.user_type)
  if (user) next.user_type = user

  if (event === "listing_form_opened") return next

  if (event === "listing_form_started") {
    const type = listingType(source.listing_type)
    if (type) next.listing_type = type
    return next
  }

  if (event === "listing_viewed" || event === "listing_submitted") {
    if (typeof source.listing_id === "string" && source.listing_id.length > 0) {
      next.listing_id = source.listing_id
    }
    const type = listingType(source.listing_type)
    if (type) next.listing_type = type
  }

  if (event === "listing_submitted" && typeof source.payment_required === "boolean") {
    next.payment_required = source.payment_required
  }

  if (event === "filter_applied") {
    const types = selectedTypes(source.selected_types)
    if (types) next.selected_types = types
    if (source.scope === "all" || source.scope === "subset") next.scope = source.scope
  }

  return next
}
