// Bump this version whenever the consent text changes. Users must consent again to the new version.
export const CONSENT_VERSION = "bot_terms-2026-11-14";

export const CONSENT_TYPE = "bot_terms";

export const CONSENT_TEXT = [
  "Before we start, please read this.",
  "",
  "MediAlert stores the medicines and schedule you add, your reply history, and the caregivers you approve. It uses this only to send reminders and caregiver alerts.",
  "",
  "Telegram delivers these messages. Bot chats are not end-to-end encrypted, so Telegram's servers can see message content.",
  "",
  "MediAlert is a reminder tool. It is not medical advice and does not replace a doctor or pharmacist.",
  "",
  "Tap the button to agree.",
].join("\n");

export const CONSENT_CALLBACK = "consent:agree";
