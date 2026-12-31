/**
 * @jest-environment node
 */
import { NextRequest } from "next/server"

const ARTIST_ID = "550e8400-e29b-41d4-a716-446655440000"
const DONATION_ID = "11111111-1111-4111-8111-111111111111"

const insertedRows: Array<Record<string, unknown>> = []

jest.mock("@/lib/auth/helpers", () => ({
  getAuthenticatedUser: async () => null,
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
      return {
        insert: (row: Record<string, unknown>) => {
          insertedRows.push(row)
          return {
            select: () => ({
              single: async () => ({ data: { id: DONATION_ID }, error: null }),
            }),
          }
        },
      }
    },
  }),
}))

import { POST } from "./route"

function donationRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/donations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("POST /api/donations", () => {
  beforeEach(() => {
    insertedRows.length = 0
  })

  it("writes stripe_account=ear for a new artist gift", async () => {
    const response = await POST(
      donationRequest({
        amount: 2500,
        donor_name: "Donor",
        donor_email: "donor@example.com",
        recipient_user_id: ARTIST_ID,
        recipient_slug: "test-artist",
      }),
    )
    const json = await response.json()

    expect(response.status).toBe(201)
    expect(json.data.id).toBe(DONATION_ID)
    expect(insertedRows).toHaveLength(1)
    expect(insertedRows[0]).toMatchObject({
      stripe_account: "ear",
      recipient_user_id: ARTIST_ID,
      payment_status: "requires_payment",
    })
  })

  it("writes stripe_account=ear for a new generic gift", async () => {
    const response = await POST(
      donationRequest({
        amount: 2500,
        donor_name: "Donor",
        donor_email: "donor@example.com",
      }),
    )

    expect(response.status).toBe(201)
    expect(insertedRows[0]).toMatchObject({
      stripe_account: "ear",
      recipient_user_id: null,
    })
  })
})
