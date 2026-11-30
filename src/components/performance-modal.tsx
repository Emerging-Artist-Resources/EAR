"use client"

import { useEffect, useRef } from "react"
import { Modal } from "@/components/ui/modal"
import { EventWizard } from "@/components/event-forms/event-wizard/EventWizard"
import { captureAnalyticsEvent } from "@/lib/analytics/capture"
import { reduceListingFormOpened } from "@/lib/analytics/listing-form-events"
import { analyticsUserType } from "@/lib/analytics/user-type"
import { useAuth } from "@/hooks/use-auth"

interface PerformanceModalProps {
  isOpen: boolean
  onClose: () => void
  onSuccess: (info?: { wasApprovedResubmit?: boolean }) => void
  /** When set, modal opens in edit mode for this listing id */
  listingId?: string | null
}

export default function PerformanceModal({ isOpen, onClose, onSuccess, listingId }: PerformanceModalProps) {
  const openedRef = useRef(false)
  const { role, isAuthed, isLoading } = useAuth()

  useEffect(() => {
    try {
      const decision = reduceListingFormOpened(openedRef.current, {
        isOpen,
        isNewListing: !listingId,
        authReady: !isLoading,
      })
      openedRef.current = decision.sent
      if (!decision.capture) return
      captureAnalyticsEvent("listing_form_opened", {
        user_type: analyticsUserType(role, isAuthed),
      })
    } catch {
      // Opening the form must not depend on analytics.
    }
  }, [isOpen, listingId, isLoading, role, isAuthed])

  const handleClose = () => {
    onClose()
  }

  const title = listingId ? "Edit listing" : "Submit a Listing"

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={title}
      closeOnOverlay={false}
      contentClassName="max-w-4xl border-border-default bg-surface-modal-warm text-text-primary"
    >
      <EventWizard
        key={listingId ?? "new-listing"}
        listingId={listingId ?? undefined}
        onSuccess={onSuccess}
        onClose={handleClose}
      />
    </Modal>
  )
}