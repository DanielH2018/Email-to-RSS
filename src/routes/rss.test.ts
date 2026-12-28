import { describe, it, expect, beforeEach } from "vitest";
import { Hono } from "hono";
import { handle as handleRSS, handleEmailView } from "./rss";
import { readFeed } from "../test/emails";
import { createMockEnv } from "../test/setup";
import { EmailData, FeedConfig, FeedMetadata } from "../types";

const ORIGIN = "https://email-rss.example.com";

describe("RSS Routes", () => {
  let testApp: Hono;
  let mockEnv: ReturnType<typeof createMockEnv>;
  let request: (path: string, init?: RequestInit) => Promise<Response>;

  const feedId = "paper.frost.31";
  const key = "0123456789abcdef0123456789abcdef";
  // An email stored before IDs existed is keyed by storage time, while
  // receivedAt is the email's own Date header — they always differ.
  const receivedAt = 1782758098000;
  const storedAt = 1782758100123;
  const emailKey = `feed:${feedId}:${storedAt}`;

  // Legacy second format written by storage.ts (feed:<id>:email:<ts>)
  const legacyStoredAt = 1782154136999;
  const legacyEmailKey = `feed:${feedId}:email:${legacyStoredAt}`;

  const emailData: EmailData = {
    subject: "AI's budget",
    from: "news@example.org",
    content: "<p>Hello newsletter</p>",
    receivedAt,
    headers: {},
  };

  const legacyEmailData: EmailData = {
    ...emailData,
    subject: "Older issue",
    content: "<p>Legacy content</p>",
  };

  beforeEach(async () => {
    mockEnv = createMockEnv();
    testApp = new Hono();
    const rss = new Hono();
    rss.get("/:feedId", handleRSS);
    rss.get("/:feedId/emails/:timestamp", handleEmailView);
    testApp.route("/rss", rss);
    request = async (path, init = {}) => testApp.request(path, init, mockEnv);

    // Stored config deliberately carries a stale/wrong domain (the bug being fixed)
    const staleConfig: FeedConfig = {
      title: "The New Atlantis",
      description: "Converted email newsletter",
      language: "en",
      site_url: `https://wrong-domain.com/rss/${feedId}`,
      feed_url: `https://wrong-domain.com/rss/${feedId}`,
      feed_key: key,
      created_at: receivedAt,
    };
    const metadata: FeedMetadata = {
      emails: [
        { key: emailKey, subject: emailData.subject, receivedAt },
        {
          key: legacyEmailKey,
          subject: legacyEmailData.subject,
          receivedAt: receivedAt - 1000,
        },
      ],
    };
    await mockEnv.EMAIL_STORAGE.put(
      `feed:${feedId}:config`,
      JSON.stringify(staleConfig),
    );
    await mockEnv.EMAIL_STORAGE.put(
      `feed:${feedId}:metadata`,
      JSON.stringify(metadata),
    );
    await mockEnv.EMAIL_STORAGE.put(emailKey, JSON.stringify(emailData));
    await mockEnv.EMAIL_STORAGE.put(
      legacyEmailKey,
      JSON.stringify(legacyEmailData),
    );
  });

  describe("the key in an address", () => {
    const paths = [`/rss/${feedId}`, `/rss/${feedId}/emails/${storedAt}`];

    it.each(paths)("opens %s only when it is the feed's own", async (path) => {
      const url = `${ORIGIN}${path}`;
      expect((await request(`${url}?k=${key}`)).status).toBe(200);
      const wrong = `${key.slice(0, -1)}0`;
      for (const query of ["", "?k=", `?k=${key.slice(1)}`, `?k=${wrong}`]) {
        expect((await request(`${url}${query}`)).status).toBe(404);
      }
    });

    it.each(paths)("leaves %s shut while the feed has none", async (path) => {
      const configKey = `feed:${feedId}:config`;
      const config = await mockEnv.EMAIL_STORAGE.get(configKey, "json");
      delete config.feed_key;
      await mockEnv.EMAIL_STORAGE.put(configKey, JSON.stringify(config));
      for (const query of ["", "?k=", "?k=undefined"]) {
        expect((await request(`${ORIGIN}${path}${query}`)).status).toBe(404);
      }
    });
  });

  describe("GET /rss/:feedId", () => {
    it("returns 404 for an unknown feed", async () => {
      const res = await request(`${ORIGIN}/rss/no.such.feed?k=${key}`);
      expect(res.status).toBe(404);
    });

    it("builds channel and item URLs from the request origin, not DOMAIN or stored config", async () => {
      const res = await request(`${ORIGIN}/rss/${feedId}?k=${key}`);
      expect(res.status).toBe(200);
      const xml = await res.text();
      expect(xml).toContain(`<link>${ORIGIN}/rss/${feedId}?k=${key}</link>`);
      expect(xml).not.toContain("wrong-domain.com");
      expect(xml).not.toContain(`https://${mockEnv.DOMAIN}/`);
    });

    it("links items by their KV key timestamp so the links resolve", async () => {
      const res = await request(`${ORIGIN}/rss/${feedId}?k=${key}`);
      const xml = await res.text();
      expect(xml).toContain(
        `<link>${ORIGIN}/rss/${feedId}/emails/${storedAt}?k=${key}</link>`,
      );
      expect(xml).toContain(
        `<link>${ORIGIN}/rss/${feedId}/emails/${legacyStoredAt}?k=${key}</link>`,
      );
    });

    it("leaves out an email it cannot read and publishes the others", async () => {
      await mockEnv.EMAIL_STORAGE.put(emailKey, "{not json");
      const res = await request(`${ORIGIN}/rss/${feedId}?k=${key}`);
      expect(res.status).toBe(200);
      const items = readFeed(await res.text());
      expect(items.map((item) => item.title)).toEqual(["Older issue"]);
    });
  });

  describe("GET /rss/:feedId/emails/:timestamp", () => {
    it("renders the stored email as HTML", async () => {
      const res = await request(
        `${ORIGIN}/rss/${feedId}/emails/${storedAt}?k=${key}`,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/html");
      const body = await res.text();
      expect(body).toContain("<p>Hello newsletter</p>");
      expect(body).toContain(emailData.subject);
    });

    it("resolves emails stored under the legacy feed:<id>:email:<ts> key format", async () => {
      const res = await request(
        `${ORIGIN}/rss/${feedId}/emails/${legacyStoredAt}?k=${key}`,
      );
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain("<p>Legacy content</p>");
    });

    it("isolates the page from the rest of the site", async () => {
      const res = await request(
        `${ORIGIN}/rss/${feedId}/emails/${storedAt}?k=${key}`,
      );
      const policy = res.headers.get("Content-Security-Policy");
      expect(policy).toMatch(/^sandbox /);
      expect(policy).not.toMatch(/allow-scripts|allow-same-origin/);
    });

    it("returns 404 for a missing email", async () => {
      const res = await request(
        `${ORIGIN}/rss/${feedId}/emails/1234567890?k=${key}`,
      );
      expect(res.status).toBe(404);
    });
  });
});
