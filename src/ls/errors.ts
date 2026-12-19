/**
 * Error strings and HTTP codes copied verbatim from docs.lemonsqueezy.com/api/license-api
 * (snapshot 2026-12-20, spec/api_license-api.txt). Shipped clients often string-match these,
 * so they must not be reworded.
 */
export const LS_ERRORS = {
  keyNotFound: { status: 404, message: 'license_key not found.' },
  instanceNotFound: { status: 404, message: 'instance_id not found.' },
  disabled: { status: 400, message: 'This license key is disabled.' },
  expired: { status: 400, message: 'This license key is expired.' },
  subscriptionInactive: { status: 400, message: "This license key's subscription is not active." },
  activationLimit: { status: 400, message: 'This license key has reached the activation limit.' },
} as const;

/** The docs give 422 for a missing field but no wording. Lemon Squeezy runs on Laravel, so we use
 *  Laravel's default `required` rule text. Marked as inferred in the README. */
export function requiredFieldMessage(field: string): string {
  return `The ${field.replace(/_/g, ' ')} field is required.`;
}

/** Subscription states Lemon Squeezy treats as "not active" for activation (docs: past due, unpaid, incomplete). */
export const INACTIVE_SUB_STATES = new Set(['past_due', 'unpaid', 'incomplete', /* Stripe-only: */ 'paused']);
