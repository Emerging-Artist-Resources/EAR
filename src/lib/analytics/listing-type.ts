export const ANALYTICS_LISTING_TYPES = ["performance", "audition", "creative", "class"] as const

export type AnalyticsListingType = (typeof ANALYTICS_LISTING_TYPES)[number]

const ANALYTICS_LISTING_TYPE_SET = new Set<string>(ANALYTICS_LISTING_TYPES)

export function toAnalyticsListingType(value: string | null | undefined): AnalyticsListingType | null {
  if (!value) return null
  const normalized = value.toLowerCase()
  return ANALYTICS_LISTING_TYPE_SET.has(normalized) ? (normalized as AnalyticsListingType) : null
}
