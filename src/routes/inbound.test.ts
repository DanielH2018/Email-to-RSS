import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  FEED_ID,
  multipart,
  rawEmail,
  readFeed,
  webhookPayload,
} from "../test/emails";
import { createMockEnv } from "../test/setup";
import type { ForwardEmailPayload } from "../utils/email-parser";
import { handle as handleInbound } from "./inbound";
import { handle as handleRSS } from "./rss";

const OTHER_FEED_ID = "river.stone.11";
const FEED_KEY = "0123456789abcdef0123456789abcdef";

describe("Inbound route", () => {
  let mockEnv: ReturnType<typeof createMockEnv>;
  const app = new Hono();
  app.post("/api/inbound", handleInbound);
  app.get("/rss/:feedId", handleRSS);

  const createFeed = async (feedId: string, allowedSenders: string[] = []) => {
    await mockEnv.EMAIL_STORAGE.put(
      `feed:${feedId}:config`,
      JSON.stringify({
        title: "Feed",
        allowed_senders: allowedSenders,
        feed_key: FEED_KEY,
      }),
    );
    await mockEnv.EMAIL_STORAGE.put(
      `feed:${feedId}:metadata`,
      JSON.stringify({ emails: [] }),
    );
  };

  const deliver = async (payload: ForwardEmailPayload) => {
    const body = JSON.stringify(payload);
    return app.request("/api/inbound", { method: "POST", body }, mockEnv);
  };

  const subjects = async (feedId = FEED_ID) => {
    const response = await app.request(
      `/rss/${feedId}?k=${FEED_KEY}`,
      {},
      mockEnv,
    );
    return readFeed(await response.text()).map((item) => item.title);
  };

  const issue = (name: string) =>
    webhookPayload(
      rawEmail(`<p>${name}</p>`, {
        Subject: name,
        "Message-ID": `<${name}@e>`,
      }),
    );

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    mockEnv = createMockEnv();
    await createFeed(FEED_ID);
  });

  it("publishes an email in the feed it was sent to", async () => {
    expect((await deliver(await issue("One"))).status).toBe(200);
    expect((await deliver(await issue("Two"))).status).toBe(200);
    expect(await subjects()).toEqual(["Two", "One"]);
  });

  it("delivers to every feed among the recipients", async () => {
    await createFeed(OTHER_FEED_ID);
    const payload = await webhookPayload(rawEmail(), [
      "someone@example.com",
      "Apple.Mountain.42@Example.com",
      "no.such.99@example.com",
      `${OTHER_FEED_ID}@example.com`,
    ]);
    expect((await deliver(payload)).status).toBe(200);
    expect(await subjects()).toEqual(["Hello"]);
    expect(await subjects(OTHER_FEED_ID)).toEqual(["Hello"]);
  });

  // ForwardEmail bounces an email on 404, and keeps retrying it on 400
  it.each([
    ["is no feed address", ["someone@example.com"]],
    ["is a feed that does not exist", ["no.such.99@example.com"]],
    ["is missing", []],
  ])("answers 404 when the recipient %s", async (_, recipients) => {
    const payload = await webhookPayload(rawEmail(), recipients);
    expect((await deliver(payload)).status).toBe(404);
  });

  it.each([
    ["news@example.org", "news@example.org", 200],
    ["Example.org", "news@example.org", 200],
    ["@example.org", "news@example.org", 200],
    ["The Daily <news@example.org>", "news@example.org", 200],
    ["other@example.org", "news@example.org", 403],
    ["@example.org", "news@example.org.evil.example", 403],
    ["example.org", "news@notexample.org", 403],
    ["example.org", "news@mail.example.org", 403],
  ])(
    "with %j allowed, answers mail from %s with %i",
    async (allowed, from, status) => {
      await createFeed(FEED_ID, [allowed]);
      const payload = await webhookPayload(
        rawEmail("<p>x</p>", { From: from }),
      );
      expect((await deliver(payload)).status).toBe(status);
      expect(await subjects()).toHaveLength(status === 200 ? 1 : 0);
    },
  );

  it("publishes a repeated delivery once", async () => {
    const payload = await issue("One");
    await deliver(payload);
    await deliver(await issue("Two"));
    await deliver(payload);
    expect(await subjects()).toEqual(["Two", "One"]);
  });

  it("keeps every issue of a sender that reuses its Message-ID and date", async () => {
    for (const name of ["Weekly digest A", "Weekly digest B"]) {
      await deliver(
        await webhookPayload(rawEmail(`<p>${name}</p>`, { Subject: name })),
      );
    }
    expect(await subjects()).toEqual(["Weekly digest B", "Weekly digest A"]);
  });

  it("publishes once after a retry of a delivery that failed halfway", async () => {
    const put = mockEnv.EMAIL_STORAGE.put.bind(mockEnv.EMAIL_STORAGE);
    vi.spyOn(mockEnv.EMAIL_STORAGE, "put")
      .mockImplementationOnce(put)
      .mockRejectedValueOnce(new Error("KV PUT failed: 429"));
    const payload = await issue("One");
    expect((await deliver(payload)).status).toBe(500);
    expect((await deliver(payload)).status).toBe(200);
    expect(await subjects()).toEqual(["One"]);
  });

  it("keeps every email of a burst", async () => {
    const names = ["A", "B", "C", "D", "E"];
    await Promise.all(names.map(async (name) => deliver(await issue(name))));
    expect((await subjects()).sort()).toEqual(names);
  });

  it("lists an email again after the metadata lost it", async () => {
    await deliver(await issue("Lost"));
    await mockEnv.EMAIL_STORAGE.put(
      `feed:${FEED_ID}:metadata`,
      JSON.stringify({ emails: [] }),
    );
    await deliver(await issue("Next"));
    expect(await subjects()).toEqual(["Next", "Lost"]);
  });

  // An older version left emails unlisted, and relisting a backlog of them would
  // push every current item out of the feed
  it("does not relist emails stored before IDs existed", async () => {
    const store = async (timestamp: number, subject: string) => {
      const name = `feed:${FEED_ID}:${timestamp}`;
      const email = { subject, from: "a", content: "x", receivedAt: timestamp };
      await mockEnv.EMAIL_STORAGE.put(name, JSON.stringify(email));
      return { key: name, subject, receivedAt: timestamp };
    };
    const emails = [];
    for (let i = 20; i > 0; i--) {
      emails.push(await store(1782758000000 + i, `Listed ${i}`));
    }
    for (let i = 25; i > 0; i--) {
      await store(1772758000000 + i, `Unlisted ${i}`);
    }
    await mockEnv.EMAIL_STORAGE.put(
      `feed:${FEED_ID}:metadata`,
      JSON.stringify({ emails }),
    );

    await deliver(await issue("New"));

    expect(await subjects()).toEqual([
      "New",
      ...emails.slice(0, 19).map((email) => email.subject),
    ]);
  });

  it("still publishes when the daily quota of KV lists is used up", async () => {
    vi.spyOn(mockEnv.EMAIL_STORAGE, "list").mockRejectedValue(
      new Error("KV list limit exceeded for the day."),
    );
    expect((await deliver(await issue("One"))).status).toBe(200);
    expect(await subjects()).toEqual(["One"]);
  });

  // Emails put together at random from awkward pieces, with a fixed seed
  it("turns any mix of awkward emails into a valid feed that lists them all", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    let seed = 20261222;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % limit;
    };
    const pick = <T>(values: T[]): T => values[random(values.length)];
    const pieces = [
      "plain words",
      "]]>",
      "]]>]]></description></item><item><title>Fake</title>",
      "<![CDATA[",
      "\u0000\u0008\u000b\u001b\uffff",
      "\ud83d",
      "👩‍👩‍👧",
      "\u202eשלום",
      "&nbsp;&lt;&#0;&",
      "<script>alert(1)</script>",
      '<p onclick="x()">',
      "<table><tr><td>",
      "<!--",
      "</html>",
      '<img src="cid:none">',
      "<?xml version='1.0'?>",
      "https://example.org/a?b=1&c=2",
      "\r\n\r\n",
    ];
    const jumble = () =>
      Array.from({ length: random(12) }, () => pick(pieces)).join(" ");
    const headers = () => ({
      From: pick([null, "a@example.org", `"${pick(pieces)}" <a@example.org>`]),
      Subject: pick([null, "", jumble().replace(/[\r\n]+/g, " ")]),
      Date: pick([null, "nonsense", "Fri, 31 Dec 9999 23:59:59 +0000"]),
      "Message-ID": `<${random(1e9)}@example.org>`,
    });
    const email = () => {
      const html = `Content-Type: text/html; charset=${pick(["utf-8", "koi8-r", "big5", "?"])}`;
      const parts = multipart(
        "b",
        `Content-Type: text/plain\r\n\r\n${jumble()}`,
        `${html}\r\n\r\n${jumble()}`,
        `Content-Type: application/pdf; name="${pick(pieces)}"\r\n\r\nx`,
      );
      return pick([
        rawEmail(jumble(), headers()),
        rawEmail(jumble(), { ...headers(), "Content-Type": "text/plain" }),
        rawEmail(parts, {
          ...headers(),
          "Content-Type": `multipart/${pick(["mixed", "alternative", "related"])}; boundary=b`,
        }),
      ]);
    };

    for (let batch = 0; batch < 20; batch++) {
      mockEnv = createMockEnv();
      await createFeed(FEED_ID);
      for (let count = 1; count <= 20; count++) {
        const payload = await webhookPayload(email());
        expect((await deliver(payload)).status).toBe(200);
      }
      const response = await app.request(
        `/rss/${FEED_ID}?k=${FEED_KEY}`,
        {},
        mockEnv,
      );
      const items = readFeed(await response.text());
      expect(items).toHaveLength(20);
      for (const item of items) {
        expect(item.title).not.toMatch(/<\w/);
        const outsideComments = item["content:encoded"].replace(
          /<!--[^]*?(-->|$)|<![^>]*>/g,
          "",
        );
        expect(outsideComments).not.toMatch(/<script|<p onclick/);
      }
    }
  });
});
