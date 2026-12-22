import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { multipart, rawEmail, webhookPayload } from "../test/emails";
import { EmailParser } from "./email-parser";

const NOW = Date.UTC(2026, 11, 16);

const parse = async (...email: Parameters<typeof rawEmail>) =>
  EmailParser.parseForwardEmailPayload(
    await webhookPayload(rawEmail(...email)),
  );

describe("EmailParser", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["apple.mountain.42@example.com", "apple.mountain.42"],
    ["Apple.Mountain.42@Example.com", "apple.mountain.42"],
    ["apple.mountain.421@example.com", null],
    ["apple.mountain.42", null],
    ["feed:apple.mountain.42@example.com", null],
    ["apple.mountain.42:config@example.com", null],
    ["", null],
  ])("reads the feed ID of %j as %j", (address, feedId) => {
    expect(EmailParser.extractFeedId(address)).toBe(feedId);
  });

  it.each([
    ["emoji", "=?UTF-8?B?8J+Yig==?= =?UTF-8?Q?caf=C3=A9?=", "😊café"],
    ["right-to-left text", "שלום עולם", "שלום עולם"],
    [
      "a character split over two words",
      "=?UTF-8?B?8J8=?= =?UTF-8?B?mIo=?=",
      "😊",
    ],
    [
      "an unescaped question mark",
      "=?utf-8?Q?What=E2=80=99s_new??=",
      "What’s new?",
    ],
    ["an old character set", "=?iso-8859-1?Q?caf=E9?_ok?=", "café? ok"],
    [
      "an unknown character set",
      "=?x-nope?Q?why?_ok?=",
      "=?x-nope?Q?why?_ok?=",
    ],
    ["only spaces", "   ", "No Subject"],
    ["nothing", null, "No Subject"],
    ["a repeated header", ["First", "Second"], "First"],
  ])("reads a subject with %s", async (_, header, subject) => {
    expect((await parse("<p>x</p>", { Subject: header })).subject).toBe(
      subject,
    );
  });

  it("shortens a subject that would bloat the feed metadata", async () => {
    const { subject } = await parse("<p>x</p>", { Subject: "a".repeat(5000) });
    expect(subject).toHaveLength(500);
  });

  it.each([
    [
      "a normal date",
      "Tue, 15 Dec 2026 10:00:00 +0000",
      Date.UTC(2026, 11, 15, 10),
    ],
    ["no date", null, NOW],
    ["an unreadable date", "yesterday-ish", NOW],
    ["a date in the future", "Fri, 01 Jan 2038 00:00:00 +0000", NOW],
    ["a five-digit year", "Fri, 01 Jan 12038 00:00:00 +0000", NOW],
    ["a date before 1970", "Mon, 01 Jan 1900 00:00:00 +0000", NOW],
  ])("dates an email with %s", async (_, header, receivedAt) => {
    expect((await parse("<p>x</p>", { Date: header })).receivedAt).toBe(
      receivedAt,
    );
  });

  it.each([
    ["shift_jis", [0x93, 0xfa, 0x96, 0x7b], "日本"],
    ["iso-8859-1", [0x63, 0x61, 0x66, 0xe9], "café"],
    ["us-ascii", [...Buffer.from("café")], "café"],
    ["x-nope", [...Buffer.from("café")], "café"],
  ])("reads a body labelled %s", async (charset, bytes, content) => {
    const email = await parse(Buffer.from(bytes), {
      "Content-Type": `text/html; charset=${charset}`,
    });
    expect(email.content).toBe(content);
  });

  it("keeps every part of a nested multipart email", async () => {
    const inner = multipart(
      "inner",
      "Content-Type: text/plain\r\n\r\nplain",
      'Content-Type: text/html\r\n\r\n<p><img src="cid:logo"></p>',
    );
    const related = multipart(
      "related",
      `Content-Type: multipart/alternative; boundary=inner\r\n\r\n${inner}`,
      "Content-Type: image/png\r\nContent-ID: <logo>\r\nContent-Transfer-Encoding: base64\r\n\r\nQUFB",
    );
    const { content } = await parse(
      multipart(
        "outer",
        `Content-Type: multipart/related; boundary=related\r\n\r\n${related}`,
        "Content-Type: text/html\r\n\r\n<p>Footer</p>",
      ),
      { "Content-Type": "multipart/mixed; boundary=outer" },
    );
    expect(content).toContain('<img src="data:image/png;base64,QUFB">');
    expect(content).toContain("<p>Footer</p>");
    expect(content).not.toContain("Attachments not included");
  });

  it("accepts header names that are not valid regular expressions", async () => {
    const { headers } = await parse("<p>x</p>", {
      "X-Odd(Name": "a: b",
      "X-**": "c",
    });
    expect(headers).toMatchObject({ "x-odd(name": "a: b", "x-**": "c" });
  });

  it("names the sender Unknown when there is no From header", async () => {
    expect((await parse("<p>x</p>", { From: null })).from).toBe(
      "Unknown Sender",
    );
  });
});
