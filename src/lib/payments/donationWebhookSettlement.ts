import * as Sentry from "@sentry/nextjs"
import { isSentryDisabled } from "@/lib/launch-flags"
import type { DonationStripeAccount } from "@/lib/payments/donationStripeAccount"

/** Account identity comes only from which webhook signing secret verified the event. */
export type WebhookStripeAccount = DonationStripeAccount

export const DONATION_WEBHOOK_SELECT =
  "id, payment_status, stripe_account, stripe_checkout_session_id, stripe_payment_intent_id, stripe_charge_id"

export type DonationWebhookRow = {
  id: string
  payment_status: string
  stripe_account: string
  stripe_checkout_session_id: string | null
  stripe_payment_intent_id: string | null
  stripe_charge_id: string | null
}

export type UnmatchedPaidDonationAlert = {
  donationId: string | null
  eventSessionId: string
  storedSessionId: string | null
  verifiedAccount: WebhookStripeAccount
  paymentStatus: string | null
  paymentIntentId: string | null
  reason: string
}

export function donationMatchesWebhookAccount(
  webhookAccount: WebhookStripeAccount,
  rowAccount: string | null | undefined,
): boolean {
  return rowAccount === webhookAccount
}

export function checkoutSessionMatchesStoredAttempt(
  eventSessionId: string,
  storedSessionId: string | null | undefined,
): boolean {
  return storedSessionId === eventSessionId
}

export function alertUnmatchedPaidDonationSession(payload: UnmatchedPaidDonationAlert): void {
  console.error("Unmatched paid donation Checkout Session", payload)
  if (!isSentryDisabled()) {
    Sentry.captureMessage("Unmatched paid donation Checkout Session", {
      level: "error",
      tags: { route: "stripe/webhook" },
      extra: payload,
    })
  }
}

export function alertDonationWebhookAccountMismatch(payload: {
  donationId: string
  verifiedAccount: WebhookStripeAccount
  rowAccount: string | null
  eventType: string
  stripeId: string
}): void {
  console.error("Donation webhook account mismatch", payload)
  if (!isSentryDisabled()) {
    Sentry.captureMessage("Donation webhook account mismatch", {
      level: "error",
      tags: { route: "stripe/webhook" },
      extra: payload,
    })
  }
}
