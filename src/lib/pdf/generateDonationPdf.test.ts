/**
 * @jest-environment node
 */
import { PDFDict, PDFDocument, PDFName } from "pdf-lib"
import {
  generateDonationPdf,
  shouldEmbedMignoloPdfLogo,
  type GenerateDonationPdfInput,
} from "./generateDonationPdf"

function pdfInput(overrides: Partial<GenerateDonationPdfInput> = {}): GenerateDonationPdfInput {
  return {
    donorName: "Jane Donor",
    donorEmail: "jane@example.com",
    artistDisplayName: "Alex Artist",
    amountCents: 5250,
    dateLabel: "June 1, 2026",
    donationId: "donation-1",
    donorMessage: "Keep creating!",
    designationLabel: "General support",
    feeCoverage: { coverFiscalFee: true, coverCardFee: true },
    stripeAccount: "ear",
    ...overrides,
  }
}

async function countEmbeddedImages(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes)
  const resources = doc.getPage(0).node.Resources()
  if (!resources) return 0
  const xObject = resources.lookup(PDFName.of("XObject"))
  if (!(xObject instanceof PDFDict)) return 0
  return xObject.keys().length
}

describe("shouldEmbedMignoloPdfLogo", () => {
  it("keeps the partner mark only for stored sponsor gifts", () => {
    expect(shouldEmbedMignoloPdfLogo("sponsor")).toBe(true)
    expect(shouldEmbedMignoloPdfLogo("ear")).toBe(false)
    expect(shouldEmbedMignoloPdfLogo(null)).toBe(false)
    expect(shouldEmbedMignoloPdfLogo(undefined)).toBe(false)
  })
})

describe("generateDonationPdf branding", () => {
  it("omits the Mignolo logo on EAR gifts", async () => {
    const earBytes = await generateDonationPdf(pdfInput({ stripeAccount: "ear" }))
    const sponsorBytes = await generateDonationPdf(pdfInput({ stripeAccount: "sponsor" }))

    expect(await countEmbeddedImages(earBytes)).toBe(1)
    expect(await countEmbeddedImages(sponsorBytes)).toBe(2)
  })

  it("still generates a receipt when stripe account is missing", async () => {
    const bytes = await generateDonationPdf(pdfInput({ stripeAccount: null }))
    expect(bytes.byteLength).toBeGreaterThan(0)
    expect(await countEmbeddedImages(bytes)).toBe(1)
  })
})
