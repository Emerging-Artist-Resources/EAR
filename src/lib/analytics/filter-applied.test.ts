import { CALENDAR_FILTER_TYPES } from "@/lib/listings/calendar-filter-types"

import { filterAppliedChange } from "@/lib/analytics/filter-applied"

const all = new Set<string>(CALENDAR_FILTER_TYPES)

describe("filterAppliedChange", () => {
  it("does not emit when All is already selected", () => {
    expect(filterAppliedChange(all, new Set(CALENDAR_FILTER_TYPES))).toBeNull()
  })

  it("emits when the selection narrows", () => {
    expect(filterAppliedChange(all, new Set(["PERFORMANCE", "AUDITION"]))).toEqual({
      selected_types: ["performance", "audition"],
      scope: "subset",
    })
  })

  it("emits when the selection returns to All", () => {
    expect(filterAppliedChange(new Set(["CLASS"]), all)).toEqual({
      selected_types: ["performance", "class", "audition", "creative"],
      scope: "all",
    })
  })
})
