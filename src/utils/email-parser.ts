import { EmailData } from "../types";
import { EmailBody, renderEmailContent } from "./email-content";

/** The fields this Worker reads from a ForwardEmail webhook payload. */
export interface ForwardEmailPayload extends EmailBody {
  recipients?: string[];
  from?: {
    value?: Array<{ address?: string; name?: string }>;
    text?: string;
  };
  subject?: string;
  date?: string;
  messageId?: string;
  headerLines?: Array<{ key: string; line: string }>;
}

// The subject is copied into the feed metadata, which every read loads.
const MAX_SUBJECT_CHARS = 500;

/**
 * Simple email parser specialized for ForwardEmail.net's webhook format
 */
export class EmailParser {
  /**
   * Extract the feed ID from an email address
   * @param emailAddress The email address (e.g., apple.mountain.42@domain.com)
   * @returns The feed ID or null if not found
   */
  static extractFeedId(emailAddress: string): string | null {
    // Match pattern for noun1.noun2.XY before the @ symbol
    const match = emailAddress.match(/^([a-z]+\.[a-z]+\.\d{2})@/i);
    return match ? match[1].toLowerCase() : null;
  }

  /**
   * Parse email data from ForwardEmail.net's webhook payload
   * @param payload ForwardEmail.net webhook payload
   */
  static async parseForwardEmailPayload(
    payload: ForwardEmailPayload,
  ): Promise<EmailData & { id: string }> {
    // Extract the sender information using ForwardEmail's structure
    const sender = payload.from?.value?.[0];
    const from =
      payload.from?.text ||
      (sender?.address
        ? `${sender.name || ""} <${sender.address}>`
        : "Unknown Sender");

    const subject =
      this.decodeEncodedWords(
        (payload.subject || "").slice(0, 4 * MAX_SUBJECT_CHARS),
      )
        .trim()
        .slice(0, MAX_SUBJECT_CHARS) || "No Subject";
    const content = await renderEmailContent(payload);

    return {
      id: await this.identify([
        payload.messageId || payload.date || "",
        from,
        subject,
        content,
      ]),
      subject,
      from,
      content,
      receivedAt: this.receivedAt(payload.date),
      headers: this.extractHeaders(payload.headerLines || []),
    };
  }

  /**
   * Derive an ID that a redelivery of the same email shares. The content is
   * part of it because some senders reuse one Message-ID for every issue.
   */
  private static async identify(parts: string[]): Promise<string> {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(parts)),
    );
    return Buffer.from(digest).toString("hex").slice(0, 32);
  }

  /**
   * Read the Date header, using the arrival time when it is unusable. A date in
   * the future would pin the email to the top of a reader.
   */
  private static receivedAt(date: string | undefined): number {
    const now = Date.now();
    const sent = date ? new Date(date).getTime() : NaN;
    return sent > 0 && sent <= now ? sent : now;
  }

  private static extractHeaders(
    headerLines: Array<{ key: string; line: string }>,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const { key, line } of headerLines) {
      headers[key.toLowerCase()] = line.slice(line.indexOf(":") + 1).trim();
    }
    return headers;
  }

  /**
   * Decode the RFC 2047 encoded words that ForwardEmail leaves in a subject,
   * such as =?UTF-8?Q?What's_new??= with its unescaped question mark
   * @param text Text that may contain encoded words
   */
  static decodeEncodedWords(text: string): string {
    return text.replace(
      /=\?([\w-]+)(?:\*[\w-]+)?\?([BQ])\?(.*?)\?=(?=\s|$)/gi,
      (word, charset, encoding, encoded) => {
        try {
          const bytes =
            encoding.toUpperCase() === "B"
              ? Buffer.from(encoded, "base64")
              : this.decodeQuotedPrintable(encoded);
          return new TextDecoder(charset).decode(bytes);
        } catch {
          // An unknown charset leaves the word readable as it stands
          return word;
        }
      },
    );
  }

  private static decodeQuotedPrintable(text: string): Uint8Array {
    const binary = text
      .replace(/_/g, " ")
      .replace(/=([0-9A-F]{2})/gi, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
    return Buffer.from(binary, "latin1");
  }
}
