/** Matches DB enum `donation_stripe_account`. */
export type DonationStripeAccount = "ear" | "sponsor"

/** Generic org donations have no recipient; artist gifts still have a recipient. */
export function isEarDonation(recipientUserId: string | null | undefined): boolean {
  return recipientUserId == null
}

/** All new donations use EAR Stripe. Historical sponsor rows keep their stored account. */
export function donationStripeAccountForRecipient(): DonationStripeAccount {
  return "ear"
}
