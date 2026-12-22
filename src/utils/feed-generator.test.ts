import { describe, expect, it } from "vitest";
import { readFeed } from "../test/emails";
import type { EmailData, FeedConfig } from "../types";
import { generateRssFeed } from "./feed-generator";

const ORIGIN = "https://feeds.example.com";

const config: FeedConfig = {
  title: "Feed",
  language: "en",
  site_url: `${ORIGIN}/rss/apple.mountain.42`,
  feed_url: `${ORIGIN}/rss/apple.mountain.42`,
  created_at: 0,
};

const publish = (email: Partial<EmailData>) => {
  const data: EmailData = {
    id: "0123abcd",
    subject: "Hello",
    from: "news@example.org",
    content: "<p>Hello</p>",
    receivedAt: Date.UTC(2026, 11, 15),
    headers: {},
    ...email,
  };
  const items = [{ data, linkId: "0123abcd" }];
  return readFeed(generateRssFeed(config, items, ORIGIN, "apple.mountain.42"));
};

describe("generateRssFeed", () => {
  it("identifies an item by the ID of its email", () => {
    expect(publish({})[0].guid).toBe("0123abcd");
  });

  // A changed guid would show every stored email as unread again
  it("keeps the guid of an email stored without an ID", () => {
    const [item] = publish({ id: undefined, receivedAt: 1782758098000 });
    expect(item.guid).toBe("1782758098000-SGVsbG8=");
  });

  it("drops the characters that XML forbids and keeps the rest", () => {
    const [item] = publish({
      subject: "a\u0008b\u001bc 👋 שלום",
      from: "A\u0000 <a@example.org>",
      content: "<p>a\u0000b\u000bc\uffff\td 👋</p>",
    });
    expect(item.title).toBe("abc 👋 שלום");
    expect(item.author).toBe("A <a@example.org>");
    expect(item["content:encoded"]).toBe("<p>abc\td 👋</p>");
  });

  it("does not let a body or a subject add items to the feed", () => {
    const forged = "]]>]]></title></item><item><title>Fake</title></item>";
    const items = publish({ subject: forged, content: forged });
    expect(items).toHaveLength(1);
    expect(items[0]["content:encoded"]).toBe(forged.replace(/]]>/g, "]]&gt;"));
  });

  it.each([
    ["Why <div> beats <table>", "Why &lt;div&gt; beats &lt;table&gt;"],
    ["Write &amp; in HTML", "Write &amp;amp; in HTML"],
    ["Q&A: AI's budget", "Q&A: AI's budget"],
  ])("titles an item so that a reader shows %j", (subject, title) => {
    expect(publish({ subject })[0].title).toBe(title);
  });

  it("links to an email that is too large for the feed", () => {
    const [item] = publish({ content: "a".repeat(500_001) });
    expect(item["content:encoded"]).toContain(
      `<a href="${ORIGIN}/rss/apple.mountain.42/emails/0123abcd">`,
    );
  });
});
