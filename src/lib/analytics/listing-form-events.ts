import type { AnalyticsListingType } from "@/lib/analytics/listing-type"

export function reduceListingFormOpened(
  sent: boolean,
  input: { isOpen: boolean; isNewListing: boolean; authReady: boolean },
): { sent: boolean; capture: boolean } {
  if (!input.isOpen || !input.isNewListing) return { sent: false, capture: false }
  if (!input.authReady || sent) return { sent, capture: false }
  return { sent: true, capture: true }
}

export type ListingFormStartedState = {
  sent: boolean
  pendingType: AnalyticsListingType | null
}

export const initialListingFormStartedState: ListingFormStartedState = {
  sent: false,
  pendingType: null,
}

export function reduceListingFormStarted(
  state: ListingFormStartedState,
  input: { isNewListing: boolean; authReady: boolean; listingType: AnalyticsListingType | null },
): { state: ListingFormStartedState; captureType: AnalyticsListingType | null } {
  if (!input.isNewListing) return { state: initialListingFormStartedState, captureType: null }
  if (state.sent || !input.listingType) return { state, captureType: null }
  if (!input.authReady) {
    return { state: { sent: false, pendingType: input.listingType }, captureType: null }
  }
  return { state: { sent: true, pendingType: null }, captureType: input.listingType }
}

export function flushListingFormStarted(
  state: ListingFormStartedState,
  input: { isNewListing: boolean; authReady: boolean },
): { state: ListingFormStartedState; captureType: AnalyticsListingType | null } {
  if (!input.isNewListing || !input.authReady || state.sent || !state.pendingType) {
    return { state, captureType: null }
  }
  return { state: { sent: true, pendingType: null }, captureType: state.pendingType }
}

export type ListingSubmissionOutcome =
  | { type: "created"; listingId: string; paymentRequired: boolean }
  | { type: "validation_failed" }
  | { type: "photo_upload_failed" }
  | { type: "post_threw" }
  | { type: "missing_id" }
  | { type: "put_edit" }
  | { type: "approved_resubmit" }
  | { type: "checkout_failed" }
  | { type: "checkout_missing_url" }
  | { type: "checkout_abandoned" }

export function listingSubmissionDecision(
  sentIds: ReadonlySet<string>,
  outcome: ListingSubmissionOutcome,
): { sentIds: ReadonlySet<string>; capture: boolean } {
  if (outcome.type !== "created" || outcome.listingId.length === 0) {
    return { sentIds, capture: false }
  }
  if (sentIds.has(outcome.listingId)) return { sentIds, capture: false }
  const next = new Set(sentIds)
  next.add(outcome.listingId)
  return { sentIds: next, capture: true }
}
