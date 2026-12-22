import { simpleParser } from "mailparser";
import { SaxesParser } from "saxes";
import type { ForwardEmailPayload } from "../utils/email-parser";

export const FEED_ID = "apple.mountain.42";

const DEFAULT_HEADERS = {
  From: "The Daily <news@example.org>",
  Subject: "Hello",
  Date: "Tue, 15 Dec 2026 10:00:00 +0000",
  "Message-ID": "<1@example.org>",
  "Content-Type": "text/html; charset=utf-8",
};

/**
 * Writes an email as it travels over SMTP. A header set to null is left out, and
 * a header set to an array is repeated.
 */
export function rawEmail(
  body: string | Buffer = "<p>Hello</p>",
  headers: Record<string, string | string[] | null> = {},
): Buffer {
  const lines = Object.entries({ ...DEFAULT_HEADERS, ...headers }).flatMap(
    ([name, value]) =>
      [value ?? []].flat().map((single) => `${name}: ${single}`),
  );
  const head = Buffer.from(`${lines.join("\r\n")}\r\n\r\n`);
  return Buffer.concat([head, Buffer.from(body as string)]);
}

/** Joins MIME parts, each given as its headers and body, into one body. */
export function multipart(boundary: string, ...parts: string[]): string {
  return `${parts.map((part) => `--${boundary}\r\n${part}\r\n`).join("")}--${boundary}--\r\n`;
}

/** Parses an email with the options that ForwardEmail uses for its webhook. */
export async function webhookPayload(
  email: Buffer,
  recipients = [`${FEED_ID}@example.com`],
): Promise<ForwardEmailPayload> {
  const mail = await simpleParser(email, {
    skipHtmlToText: true,
    skipTextLinks: true,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
  return JSON.parse(JSON.stringify({ ...mail, headers: "", recipients }));
}

export type FeedItem = Record<string, string>;

/**
 * Reads the items of an RSS feed. Throws on anything that is not well-formed,
 * and on an item that RSS 2.0 does not allow.
 */
export function readFeed(xml: string): FeedItem[] {
  const parser = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  const items: FeedItem[] = [];
  parser.on("error", (error) => {
    throw error;
  });
  parser.on("opentag", (tag) => {
    path.push(tag.name);
    if (path.join("/") === "rss/channel/item") {
      items.push({});
    }
  });
  parser.on("closetag", () => path.pop());
  const addText = (text: string) => {
    if (path.length === 4 && path[2] === "item") {
      const item = items[items.length - 1];
      item[path[3]] = (item[path[3]] ?? "") + text;
    }
  };
  parser.on("text", addText);
  parser.on("cdata", addText);
  parser.write(xml).close();

  for (const item of items) {
    if (!item.title && !item.description) {
      throw new Error("An item needs a title or a description");
    }
    if (!/^\w{3}, \d\d \w{3} \d{4} \d\d:\d\d:\d\d GMT$/.test(item.pubDate)) {
      throw new Error(`Not an RFC 822 date: ${item.pubDate}`);
    }
  }
  if (new Set(items.map((item) => item.guid)).size !== items.length) {
    throw new Error("Two items share a guid");
  }
  return items;
}
