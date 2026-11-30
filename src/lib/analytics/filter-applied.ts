import {
  CALENDAR_FILTER_TYPES,
  isAllCalendarFilterTypesSelected,
} from "@/lib/listings/calendar-filter-types"

import { type AnalyticsListingType, toAnalyticsListingType } from "@/lib/analytics/listing-type"

export type FilterAppliedChange = {
  selected_types: AnalyticsListingType[]
  scope: "all" | "subset"
}

function sameMembers(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const value of left) {
    if (!right.has(value)) return false
  }
  return true
}

/** Returns the event payload when a click changes the type set. An unchanged set returns null. */
export function filterAppliedChange(
  previous: ReadonlySet<string>,
  next: ReadonlySet<string>,
): FilterAppliedChange | null {
  if (sameMembers(previous, next)) return null

  const selected_types = CALENDAR_FILTER_TYPES.flatMap((type) => {
    if (!next.has(type)) return []
    const analyticsType = toAnalyticsListingType(type)
    return analyticsType ? [analyticsType] : []
  })

  return {
    selected_types,
    scope: isAllCalendarFilterTypesSelected(next) ? "all" : "subset",
  }
}
