import { NextRequest, NextResponse } from "next/server"
import Stripe from "stripe"
import { getServerEnv } from "@/lib/config/env"
import { getSupabaseServiceClient } from "@/lib/supabase/service"
import { trySendInternalDonationNotifications } from "@/lib/email/trySendInternalDonationNotifications"
import * as Sentry from "@sentry/nextjs"
import { isSentryDisabled } from "@/lib/launch-flags"
import {
  DONATION_WEBHOOK_SELECT,
  alertDonationWebhookAccountMismatch,
  alertUnmatchedPaidDonationSession,
  checkoutSessionMatchesStoredAttempt,
  donationMatchesWebhookAccount,
  type DonationWebhookRow,
  type WebhookStripeAccount,
} from "@/lib/payments/donationWebhookSettlement"

// Ensure webhook runs in the Node.js runtime (not edge)
export const runtime = "nodejs"

type VerifiedWebhookEvent = {
  event: Stripe.Event
  account: WebhookStripeAccount
}

function constructWebhookEvent(
  body: string,
  signature: string,
  env: ReturnType<typeof getServerEnv>,
): VerifiedWebhookEvent {
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, {
    apiVersion: "2026-02-25.clover",
  })
  try {
    return {
      event: stripe.webhooks.constructEvent(body, signature, env.STRIPE_WEBHOOK_SECRET),
      account: "ear",
    }
  } catch (primaryErr) {
    if (env.STRIPE_SPONSOR_WEBHOOK_SECRET) {
      try {
        return {
          event: stripe.webhooks.constructEvent(body, signature, env.STRIPE_SPONSOR_WEBHOOK_SECRET),
          account: "sponsor",
        }
      } catch {
        // fall through to rethrow primary
      }
    } else {
      console.error(
        "STRIPE_SPONSOR_WEBHOOK_SECRET is not configured; sponsor-account webhook signatures cannot be verified.",
      )
    }
    const error = primaryErr as Error
    console.error("Webhook signature verification failed:", error.message)
    throw error
  }
}

async function loadDonationById(
  supabase: ReturnType<typeof getSupabaseServiceClient>,
  donationId: string,
): Promise<{ donation: DonationWebhookRow | null; error: { message: string } | null }> {
  const result = await supabase.from("donations").select(DONATION_WEBHOOK_SELECT).eq("id", donationId).maybeSingle()
  if (result.error) {
    return { donation: null, error: result.error }
  }
  return { donation: (result.data as DonationWebhookRow | null) ?? null, error: null }
}

export async function POST(req: NextRequest) {
  const env = getServerEnv()
  const supabase = getSupabaseServiceClient()

  const signature = req.headers.get("stripe-signature")
  if (!signature) {
    return NextResponse.json({ error: "Missing stripe-signature header" }, { status: 400 })
  }

  const body = await req.text()
  let event: Stripe.Event
  let verifiedAccount: WebhookStripeAccount

  try {
    const verified = constructWebhookEvent(body, signature, env)
    event = verified.event
    verifiedAccount = verified.account
  } catch (err) {
    const error = err as Error
    return NextResponse.json({ error: `Webhook Error: ${error.message}` }, { status: 400 })
  }

  const eventId = event.id
  const eventType = event.type

  // Idempotency check (maybeSingle: no row is normal on first delivery)
  const { data: existingEventRow, error: existingEventError } = await supabase
    .from("stripe_webhook_events")
    .select("id")
    .eq("id", eventId)
    .maybeSingle()

  if (existingEventError) {
    console.error("Webhook idempotency lookup failed:", existingEventError)
    return NextResponse.json({ error: "Idempotency check failed" }, { status: 500 })
  }

  if (existingEventRow) {
    console.log(`Event ${eventId} already processed, skipping`)
    return NextResponse.json({ received: true }, { status: 200 })
  }

  // Extract metadata early for logging and insert
  let listingId: string | null = null
  let donationId: string | null = null

  if (event.data.object && typeof event.data.object === "object" && "metadata" in event.data.object) {
    const metadata = event.data.object.metadata as Record<string, string>
    const entityType = metadata.entity_type
    const entityId = metadata.entity_id

    if (entityType === "listing" && entityId) {
      listingId = entityId
    } else if (entityType === "donation" && entityId) {
      donationId = entityId
    }
  }

  const insertResult = await supabase.from("stripe_webhook_events").insert({
    id: eventId,
    type: eventType,
    listing_id: listingId,
    donation_id: donationId,
    stripe_created: new Date(event.created * 1000).toISOString(),
  })

  if (insertResult.error && insertResult.error.code !== "23505") {
    console.error("Failed to insert webhook event:", insertResult.error)
    // Continue – event may have been inserted concurrently
  }

  console.log(
    `Processing webhook event: ${eventType} (${eventId}), account: ${verifiedAccount}, listingId: ${
      listingId || "N/A"
    }, donationId: ${donationId || "N/A"}`,
  )

  try {
    switch (eventType) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session

        if (session.payment_status !== "paid") {
          console.log(`Session ${session.id} payment_status is ${session.payment_status}, not paid`)
          return NextResponse.json({ received: true }, { status: 200 })
        }

        const entityType = session.metadata?.entity_type
        const entityId = session.metadata?.entity_id

        if (!entityType) {
          console.error("No entity_type in session metadata", {
            sessionId: session.id,
            metadata: session.metadata,
          })
          return NextResponse.json({ received: true }, { status: 200 })
        }

        const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : null

        if (entityType === "listing") {
          if (!entityId) {
            console.error("No entity_id in session metadata for listing", {
              sessionId: session.id,
              metadata: session.metadata,
            })
            return NextResponse.json({ received: true }, { status: 200 })
          }
          const listing = await supabase
            .from("listings")
            .select("id, payment_status")
            .eq("id", entityId)
            .single()

          if (listing.error || !listing.data) {
            console.error(`Listing ${entityId} not found`, {
              error: listing.error,
              sessionId: session.id,
            })
            return NextResponse.json({ received: true }, { status: 200 })
          }

          if (listing.data.payment_status === "paid") {
            console.log(`Listing ${entityId} already marked as paid`)
            return NextResponse.json({ received: true }, { status: 200 })
          }

          const { error } = await supabase
            .from("listings")
            .update({
              payment_status: "paid",
              stripe_payment_intent_id: paymentIntentId,
              status: "pending",
            })
            .eq("id", entityId)

          if (error) {
            console.error(`Failed to update listing ${entityId}:`, {
              error,
              sessionId: session.id,
              paymentIntentId,
            })
            return NextResponse.json(
              { error: "Failed to update listing", details: error.message },
              { status: 500 },
            )
          }

          console.log(`Updated listing ${entityId} to paid`)
        } else if (entityType === "donation") {
          const paymentIntentIdForDonation =
            typeof session.payment_intent === "string" ? session.payment_intent : null

          const bySession = await supabase
            .from("donations")
            .select(DONATION_WEBHOOK_SELECT)
            .eq("stripe_checkout_session_id", session.id)
            .maybeSingle()

          if (bySession.error) {
            console.error("Donation lookup by Checkout Session ID failed", {
              error: bySession.error,
              sessionId: session.id,
            })
            return NextResponse.json({ error: "Failed to look up donation" }, { status: 500 })
          }

          let donation = (bySession.data as DonationWebhookRow | null) ?? null

          // Session ID miss: re-read durable state. Metadata may locate the row, but cannot settle it.
          if (!donation && entityId) {
            const reread = await loadDonationById(supabase, entityId)
            if (reread.error) {
              console.error("Donation re-read failed", {
                error: reread.error,
                sessionId: session.id,
                donationId: entityId,
              })
              return NextResponse.json({ error: "Failed to look up donation" }, { status: 500 })
            }
            donation = reread.donation
          }

          if (!donation) {
            alertUnmatchedPaidDonationSession({
              donationId: entityId ?? null,
              eventSessionId: session.id,
              storedSessionId: null,
              verifiedAccount,
              paymentStatus: null,
              paymentIntentId: paymentIntentIdForDonation,
              reason: "donation_not_found",
            })
            return NextResponse.json({ received: true }, { status: 200 })
          }

          if (entityId && entityId !== donation.id) {
            console.warn("Donation session id and metadata entity_id disagree; using session-linked row", {
              sessionId: session.id,
              fromSession: donation.id,
              fromMetadata: entityId,
            })
          }

          if (!donationMatchesWebhookAccount(verifiedAccount, donation.stripe_account)) {
            alertDonationWebhookAccountMismatch({
              donationId: donation.id,
              verifiedAccount,
              rowAccount: donation.stripe_account,
              eventType,
              stripeId: session.id,
            })
            return NextResponse.json({ received: true }, { status: 200 })
          }

          if (!checkoutSessionMatchesStoredAttempt(session.id, donation.stripe_checkout_session_id)) {
            const reread = await loadDonationById(supabase, donation.id)
            if (reread.error) {
              console.error("Donation re-read failed", {
                error: reread.error,
                sessionId: session.id,
                donationId: donation.id,
              })
              return NextResponse.json({ error: "Failed to look up donation" }, { status: 500 })
            }

            const durable = reread.donation
            const durableMatches =
              durable != null &&
              donationMatchesWebhookAccount(verifiedAccount, durable.stripe_account) &&
              checkoutSessionMatchesStoredAttempt(session.id, durable.stripe_checkout_session_id)

            if (!durableMatches || !durable) {
              alertUnmatchedPaidDonationSession({
                donationId: donation.id,
                eventSessionId: session.id,
                storedSessionId: durable?.stripe_checkout_session_id ?? donation.stripe_checkout_session_id,
                verifiedAccount,
                paymentStatus: durable?.payment_status ?? donation.payment_status,
                paymentIntentId: paymentIntentIdForDonation,
                reason:
                  (durable?.stripe_checkout_session_id ?? donation.stripe_checkout_session_id) == null
                    ? "stored_session_id_null"
                    : "stored_session_id_mismatch",
              })
              return NextResponse.json({ received: true }, { status: 200 })
            }

            donation = durable
          }

          const resolvedDonationId = donation.id

          if (donation.payment_status === "paid") {
            console.log(`Donation ${resolvedDonationId} already marked as paid`)
            console.log("Internal donation notification: invoking helper", {
              donationId: resolvedDonationId,
              source: "checkout.session.completed",
            })
            await trySendInternalDonationNotifications({
              supabase,
              donationId: resolvedDonationId,
              session,
            })
            break
          }

          const stripeTotal = session.amount_total
          const { data: paidRows, error } = await supabase
            .from("donations")
            .update({
              payment_status: "paid",
              stripe_payment_intent_id: paymentIntentIdForDonation,
              ...(stripeTotal != null ? { amount: stripeTotal } : {}),
            })
            .eq("id", resolvedDonationId)
            .eq("stripe_account", verifiedAccount)
            .eq("stripe_checkout_session_id", session.id)
            .eq("payment_status", "requires_payment")
            .select("id")

          if (error) {
            console.error(`Failed to update donation ${resolvedDonationId}:`, {
              error,
              sessionId: session.id,
              paymentIntentId: paymentIntentIdForDonation,
            })
            return NextResponse.json(
              { error: "Failed to update donation", details: error.message },
              { status: 500 },
            )
          }

          if (!paidRows?.length) {
            const fresh = await loadDonationById(supabase, resolvedDonationId)
            if (fresh.error) {
              console.error("Donation re-read after guarded Checkout update failed", {
                error: fresh.error,
                sessionId: session.id,
                donationId: resolvedDonationId,
              })
              return NextResponse.json({ error: "Failed to look up donation" }, { status: 500 })
            }

            const settled = fresh.donation
            const alreadyPaidOnSameAttempt =
              settled != null &&
              settled.payment_status === "paid" &&
              donationMatchesWebhookAccount(verifiedAccount, settled.stripe_account) &&
              checkoutSessionMatchesStoredAttempt(session.id, settled.stripe_checkout_session_id)

            if (alreadyPaidOnSameAttempt) {
              console.log(`Donation ${resolvedDonationId} already marked as paid`)
              console.log("Internal donation notification: invoking helper", {
                donationId: resolvedDonationId,
                source: "checkout.session.completed",
              })
              await trySendInternalDonationNotifications({
                supabase,
                donationId: resolvedDonationId,
                session,
              })
              break
            }

            alertUnmatchedPaidDonationSession({
              donationId: resolvedDonationId,
              eventSessionId: session.id,
              storedSessionId: settled?.stripe_checkout_session_id ?? null,
              verifiedAccount,
              paymentStatus: settled?.payment_status ?? null,
              paymentIntentId: paymentIntentIdForDonation,
              reason: "guarded_checkout_update_matched_zero_rows",
            })
            return NextResponse.json({ received: true }, { status: 200 })
          }

          console.log(`Updated donation ${resolvedDonationId} to paid`)
          console.log("Internal donation notification: invoking helper", {
            donationId: resolvedDonationId,
            source: "checkout.session.completed",
          })
          await trySendInternalDonationNotifications({
            supabase,
            donationId: resolvedDonationId,
            session,
          })
        }

        break
      }

      case "payment_intent.succeeded": {
        const paymentIntent = event.data.object as Stripe.PaymentIntent

        const chargeId = typeof paymentIntent.latest_charge === "string" ? paymentIntent.latest_charge : null

        if (!chargeId) {
          return NextResponse.json({ received: true }, { status: 200 })
        }

        const listing = await supabase
          .from("listings")
          .select("id")
          .eq("stripe_payment_intent_id", paymentIntent.id)
          .single()

        if (listing.data) {
          const { error } = await supabase
            .from("listings")
            .update({ stripe_charge_id: chargeId })
            .eq("id", listing.data.id)

          if (error) {
            console.error(`Failed to update listing ${listing.data.id} with charge_id:`, error)
          } else {
            console.log(`Updated listing ${listing.data.id} with charge_id ${chargeId}`)
          }
        } else {
          const donation = await supabase
            .from("donations")
            .select(DONATION_WEBHOOK_SELECT)
            .eq("stripe_payment_intent_id", paymentIntent.id)
            .maybeSingle()

          if (donation.error) {
            console.error(`Donation lookup by payment_intent ${paymentIntent.id} failed:`, donation.error)
          } else if (donation.data) {
            const donationRow = donation.data as DonationWebhookRow
            if (!donationMatchesWebhookAccount(verifiedAccount, donationRow.stripe_account)) {
              alertDonationWebhookAccountMismatch({
                donationId: donationRow.id,
                verifiedAccount,
                rowAccount: donationRow.stripe_account,
                eventType,
                stripeId: paymentIntent.id,
              })
            } else {
              const { data: chargeRows, error } = await supabase
                .from("donations")
                .update({ stripe_charge_id: chargeId })
                .eq("id", donationRow.id)
                .eq("stripe_account", verifiedAccount)
                .eq("stripe_payment_intent_id", paymentIntent.id)
                .select("id")

              if (error) {
                console.error(`Failed to update donation ${donationRow.id} with charge_id:`, error)
              } else if (!chargeRows?.length) {
                console.error("Guarded donation charge_id update matched zero rows", {
                  donationId: donationRow.id,
                  verifiedAccount,
                  paymentIntentId: paymentIntent.id,
                  chargeId,
                })
              } else {
                console.log(`Updated donation ${donationRow.id} with charge_id ${chargeId}`)
                console.log("Internal donation notification: invoking helper", {
                  donationId: donationRow.id,
                  source: "payment_intent.succeeded",
                })
                await trySendInternalDonationNotifications({
                  supabase,
                  donationId: donationRow.id,
                  paymentIntent,
                })
              }
            }
          } else {
            console.log(`No listing or donation found for payment_intent ${paymentIntent.id}`)
          }
        }

        break
      }

      case "charge.refunded": {
        const charge = event.data.object as Stripe.Charge

        const paymentIntentId = typeof charge.payment_intent === "string" ? charge.payment_intent : null
        const chargeId = charge.id

        let listing = null
        let donation = null
        let donationMatchedBy: "payment_intent" | "charge" | null = null

        if (paymentIntentId) {
          const listingResult = await supabase
            .from("listings")
            .select("id")
            .eq("stripe_payment_intent_id", paymentIntentId)
            .single()
          listing = listingResult.data

          if (!listing) {
            const donationResult = await supabase
              .from("donations")
              .select(DONATION_WEBHOOK_SELECT)
              .eq("stripe_payment_intent_id", paymentIntentId)
              .maybeSingle()
            donation = donationResult.data
            if (donation) donationMatchedBy = "payment_intent"
          }
        }

        if (!listing && !donation && chargeId) {
          const listingResult = await supabase
            .from("listings")
            .select("id")
            .eq("stripe_charge_id", chargeId)
            .single()
          listing = listingResult.data

          if (!listing) {
            const donationResult = await supabase
              .from("donations")
              .select(DONATION_WEBHOOK_SELECT)
              .eq("stripe_charge_id", chargeId)
              .maybeSingle()
            donation = donationResult.data
            if (donation) donationMatchedBy = "charge"
          }
        }

        if (listing) {
          const { error } = await supabase
            .from("listings")
            .update({ payment_status: "refunded" })
            .eq("id", listing.id)

          if (error) {
            console.error(`Failed to update listing ${listing.id} to refunded:`, error)
          } else {
            console.log(`Updated listing ${listing.id} to refunded`)
          }
        } else if (donation) {
          const donationRow = donation as DonationWebhookRow
          if (!donationMatchesWebhookAccount(verifiedAccount, donationRow.stripe_account)) {
            alertDonationWebhookAccountMismatch({
              donationId: donationRow.id,
              verifiedAccount,
              rowAccount: donationRow.stripe_account,
              eventType,
              stripeId: chargeId,
            })
          } else {
            let refundUpdate = supabase
              .from("donations")
              .update({ payment_status: "refunded" })
              .eq("id", donationRow.id)
              .eq("stripe_account", verifiedAccount)

            if (donationMatchedBy === "payment_intent" && paymentIntentId) {
              refundUpdate = refundUpdate.eq("stripe_payment_intent_id", paymentIntentId)
            } else {
              refundUpdate = refundUpdate.eq("stripe_charge_id", chargeId)
            }

            const { data: refundRows, error } = await refundUpdate.select("id")

            if (error) {
              console.error(`Failed to update donation ${donationRow.id} to refunded:`, error)
            } else if (!refundRows?.length) {
              console.error("Guarded donation refund update matched zero rows", {
                donationId: donationRow.id,
                verifiedAccount,
                paymentIntentId,
                chargeId,
                donationMatchedBy,
              })
            } else {
              console.log(`Updated donation ${donationRow.id} to refunded`)
            }
          }
        } else {
          console.log(`No listing or donation found for refunded charge ${chargeId}`)
        }

        break
      }

      default:
        console.log(`Unhandled event type: ${eventType}`)
    }

    return NextResponse.json({ received: true }, { status: 200 })
  } catch (error) {
    // 500: Stripe retries. Caveat: `stripe_webhook_events` may already be inserted before this try; retries can hit idempotency and skip re-processing.
    console.error("Error processing webhook:", error)
    if (!isSentryDisabled()) {
      Sentry.captureException(error, { tags: { route: "stripe/webhook" } })
    }
    return new NextResponse("Webhook processing failed", { status: 500 })
  }
}
