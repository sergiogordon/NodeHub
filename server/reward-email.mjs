import { ProviderError } from "./provider-http.mjs";

// No provider has been selected or authorized. Environment flags, draft fields
// and account-email verification must never turn this adapter into a sender.
const readiness = Object.freeze({
  mode: "manual_only",
  deliveryAvailable: false,
  provider: null,
  senderVerified: false,
  receiptTrackingAvailable: false,
});

export function createRewardEmailTransport() {
  return Object.freeze({
    readiness,
    async send() {
      throw new ProviderError("REWARD_EMAIL_DELIVERY_UNAVAILABLE", 409);
    },
  });
}
