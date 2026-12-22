import { Context } from "hono";
import { EmailParser, ForwardEmailPayload } from "../utils/email-parser";
import { getFeedConfig, storeEmail } from "../utils/storage";
import { Env, FeedConfig } from "../types";

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function extractIncomingSenderAddresses(
  payload: ForwardEmailPayload,
): string[] {
  const valueEntries = payload.from?.value || [];
  const structuredAddresses = valueEntries
    .map((entry) => entry.address || "")
    .map(normalizeEmail)
    .filter(Boolean);

  if (structuredAddresses.length > 0) {
    return Array.from(new Set(structuredAddresses));
  }

  // Fallback parser for plain text like "Name <sender@example.com>"
  const fromText = payload.from?.text || "";
  const matches =
    fromText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  return Array.from(new Set(matches.map(normalizeEmail)));
}

function senderMatchesAllowlist(
  sender: string,
  allowedSender: string,
): boolean {
  const normalizedSender = normalizeEmail(sender);
  // An entry may be written as "@example.com" or "Name <news@example.com>"
  const normalizedAllowed = normalizeEmail(allowedSender)
    .replace(/^.*<([^<>]*)>$/, "$1")
    .replace(/^@/, "");

  if (!normalizedAllowed) {
    return false;
  }

  if (normalizedAllowed.includes("@")) {
    return normalizedSender === normalizedAllowed;
  }

  const senderDomain = normalizedSender.split("@")[1] || "";
  return senderDomain === normalizedAllowed;
}

function isSenderAllowed(
  payload: ForwardEmailPayload,
  feedId: string,
  feedConfig: FeedConfig,
): boolean {
  const allowedSenders = (feedConfig.allowed_senders || [])
    .map(normalizeEmail)
    .filter(Boolean);
  if (allowedSenders.length === 0) {
    return true;
  }

  const incomingSenders = extractIncomingSenderAddresses(payload);
  const senderAllowed = incomingSenders.some((sender) =>
    allowedSenders.some((allowedSender) =>
      senderMatchesAllowlist(sender, allowedSender),
    ),
  );
  if (!senderAllowed) {
    console.warn(`Rejected email for feed ${feedId}; sender not in allowlist`, {
      incomingSenders,
      allowedSenders,
    });
  }
  return senderAllowed;
}

/**
 * Handle incoming emails from ForwardEmail.net webhook
 *
 * ForwardEmail sends one request for all the recipients of an email. It bounces
 * the email for good on 403 and 404, and retries on any other failure.
 */
export async function handle(c: Context): Promise<Response> {
  try {
    // Type assertion for environment variables
    const env = c.env as unknown as Env;

    // Parse the incoming JSON payload
    const payload: ForwardEmailPayload = await c.req.json();
    const recipients = payload.recipients || [];

    // Log basic information about the incoming email
    console.log("Received email:", {
      to: recipients,
      from: payload.from?.text || "Unknown",
      subject: payload.subject,
      contentType: payload.html ? "HTML" : "Text",
    });

    // Extract feed IDs from email addresses (e.g., apple.mountain.42@domain.com -> apple.mountain.42)
    const feedIds = new Set(
      recipients.map(EmailParser.extractFeedId).filter((id) => id !== null),
    );
    if (feedIds.size === 0) {
      console.error(`No feed address among the recipients: ${recipients}`);
      return new Response("Invalid email address format", { status: 404 });
    }

    // Decide on every feed before parsing, so a refused email costs little CPU
    const acceptingFeedIds: string[] = [];
    let refusal = new Response("Feed does not exist", { status: 404 });
    for (const feedId of feedIds) {
      const feedConfig = await getFeedConfig(env.EMAIL_STORAGE, feedId);
      if (!feedConfig) {
        console.error(
          `Feed with ID ${feedId} does not exist or has been deleted`,
        );
      } else if (!isSenderAllowed(payload, feedId, feedConfig)) {
        refusal = new Response("Sender not allowed for this feed", {
          status: 403,
        });
      } else {
        acceptingFeedIds.push(feedId);
      }
    }
    if (acceptingFeedIds.length === 0) {
      return refusal;
    }

    const emailData = await EmailParser.parseForwardEmailPayload(payload);
    for (const feedId of acceptingFeedIds) {
      await storeEmail(env.EMAIL_STORAGE, feedId, emailData);
      console.log(`Successfully processed email for feed ${feedId}`);
    }
    return new Response("Email processed successfully", { status: 200 });
  } catch (error) {
    console.error("Error processing email:", error);
    return new Response("Error processing email", { status: 500 });
  }
}
