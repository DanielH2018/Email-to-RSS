import { describe, it, expect, beforeEach, vi } from "vitest";
import { Hono } from "hono";
import app from "./admin";
import { createMockEnv } from "../test/setup";
import { Env } from "../types";

describe("Admin Routes", () => {
  let testApp: Hono;
  let mockEnv: Env;
  let request: (path: string, init?: RequestInit) => Promise<Response>;
  let loginAndGetCookie: () => Promise<string>;

  beforeEach(() => {
    mockEnv = createMockEnv();
    testApp = new Hono();
    testApp.route("/admin", app);
    request = (path, init = {}) => testApp.request(path, init, mockEnv);
    loginAndGetCookie = async () => {
      const formData = new FormData();
      formData.append("password", "test-password");
      const response = await request("/admin/login", {
        method: "POST",
        body: formData,
      });
      expect(response.status).toBe(302);
      const setCookie = response.headers.get("Set-Cookie");
      expect(setCookie).toBeTruthy();
      return (setCookie as string).split(";")[0];
    };
  });

  describe("Authentication", () => {
    it("should redirect to login page when not authenticated", async () => {
      const res = await request("/admin");
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/admin/login");
    });

    it("should allow access to login page without authentication", async () => {
      const res = await request("/admin/login");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/html");
    });

    it("should set auth cookie and redirect on successful login", async () => {
      const formData = new FormData();
      formData.append("password", "test-password");

      const res = await request("/admin/login", {
        method: "POST",
        body: formData,
      });

      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/admin");
      const cookie = res.headers.get("Set-Cookie");
      expect(cookie).toContain("admin_auth=");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
      expect(cookie).toContain("Secure");
      expect(cookie).toContain("Path=/");
    });

    it("should reject login with incorrect password", async () => {
      const formData = new FormData();
      formData.append("password", "wrong-password");

      const res = await request("/admin/login", {
        method: "POST",
        body: formData,
      });

      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/admin/login?error=invalid");
    });

    it("should reject login with missing password", async () => {
      const formData = new FormData();

      const res = await request("/admin/login", {
        method: "POST",
        body: formData,
      });

      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/admin/login?error=invalid");
    });
  });

  describe("Protected Routes", () => {
    it("should allow access to dashboard with valid auth cookie", async () => {
      const authCookie = await loginAndGetCookie();
      const res = await request("/admin", {
        headers: {
          Cookie: authCookie,
        },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/html");
    });

    it("should reject access with forged auth cookie", async () => {
      const res = await request("/admin", {
        headers: {
          Cookie: "admin_auth=true",
        },
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/admin/login");
    });

    describe("Feed Creation", () => {
      it("should prevent feed creation without authentication", async () => {
        const formData = new FormData();
        formData.append("title", "Test Feed");
        formData.append("description", "Test Description");

        const res = await request("/admin/feeds/create", {
          method: "POST",
          body: formData,
        });

        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe("/admin/login");

        // Verify no feed was created
        const feedList = await mockEnv.EMAIL_STORAGE.get("feeds:list", "json");
        expect(feedList).toBeNull();
      });

      it("should allow feed creation with valid authentication", async () => {
        const authCookie = await loginAndGetCookie();
        const formData = new FormData();
        formData.append("title", "Test Feed");
        formData.append("description", "Test Description");

        const res = await request("/admin/feeds/create", {
          method: "POST",
          headers: {
            Cookie: authCookie,
          },
          body: formData,
        });

        expect(res.status).toBe(302); // Redirects back to dashboard
        expect(res.headers.get("Location")).toBe("/admin?view=list");

        // Verify feed was created in KV
        const feedList = (await mockEnv.EMAIL_STORAGE.get(
          "feeds:list",
          "json",
        )) as { feeds: Array<{ id: string; title: string }> } | null;
        expect(feedList).toBeTruthy();
        expect(feedList?.feeds.length).toBe(1);
        expect(feedList?.feeds[0].title).toBe("Test Feed");

        // Verify feed config was created
        const feedId = feedList?.feeds[0].id as string;
        const feedConfig = await mockEnv.EMAIL_STORAGE.get(
          `feed:${feedId}:config`,
          "json",
        );
        expect(feedConfig).toBeTruthy();
        expect(feedConfig.title).toBe("Test Feed");
        expect(feedConfig.description).toBe("Test Description");
        expect(feedConfig.feed_key).toMatch(/^[0-9a-f]{32}$/);
      });

      it("replaces the key of a feed's address and keeps its settings", async () => {
        const configKey = "feed:apple.mountain.42:config";
        const stored = { title: "Old", allowed_senders: ["example.org"] };
        await mockEnv.EMAIL_STORAGE.put(configKey, JSON.stringify(stored));
        await mockEnv.EMAIL_STORAGE.put(
          "feed:apple.mountain.42:metadata",
          JSON.stringify({ emails: [] }),
        );
        await mockEnv.EMAIL_STORAGE.put(
          "feeds:list",
          JSON.stringify({
            feeds: [{ id: "apple.mountain.42", title: "Old" }],
          }),
        );
        const headers = { Cookie: await loginAndGetCookie() };
        const page = async (path: string) =>
          (await request(path, { headers })).text();
        const pages = ["/admin", "/admin/feeds/apple.mountain.42/emails"];
        for (const path of pages) {
          expect(await page(path)).toContain("No address yet");
        }

        const keys: string[] = [];
        for (let i = 0; i < 2; i++) {
          const res = await request("/admin/feeds/apple.mountain.42/address", {
            method: "POST",
            headers,
          });
          expect(res.headers.get("Location")).toBe(pages[1]);
          const config = await mockEnv.EMAIL_STORAGE.get(configKey, "json");
          expect(config).toMatchObject(stored);
          for (const path of pages) {
            expect(await page(path)).toContain(
              `/rss/apple.mountain.42?k=${config.feed_key}`,
            );
          }
          keys.push(config.feed_key);
        }
        expect(keys[0]).not.toBe(keys[1]);
      });

      it("should reject feed creation with missing title", async () => {
        const authCookie = await loginAndGetCookie();
        const formData = new FormData();
        formData.append("description", "Test Description");

        const res = await request("/admin/feeds/create", {
          method: "POST",
          headers: {
            Cookie: authCookie,
          },
          body: formData,
        });

        expect(res.status).toBe(400);

        // Verify no feed was created
        const feedList = await mockEnv.EMAIL_STORAGE.get("feeds:list", "json");
        expect(feedList).toBeNull();
      });
    });

    describe("Feed Management", () => {
      it("should prevent feed deletion without authentication", async () => {
        const res = await request("/admin/feeds/test-feed/delete", {
          method: "POST",
        });

        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe("/admin/login");
      });

      it("should answer 401 JSON to an unauthenticated delete that accepts JSON", async () => {
        const res = await request("/admin/feeds/test-feed/delete", {
          method: "POST",
          headers: {
            Accept: "application/json",
          },
        });

        expect(res.status).toBe(401);
        const payload = await res.json();
        expect(payload.ok).toBe(false);
      });

      it("should allow feed deletion with valid authentication", async () => {
        const authCookie = await loginAndGetCookie();
        // First create a feed
        const formData = new FormData();
        formData.append("title", "Test Feed");
        formData.append("description", "Test Description");

        const createRes = await request("/admin/feeds/create", {
          method: "POST",
          headers: {
            Cookie: authCookie,
          },
          body: formData,
        });

        expect(createRes.status).toBe(302);

        // Get the feed ID
        const feedList = (await mockEnv.EMAIL_STORAGE.get(
          "feeds:list",
          "json",
        )) as { feeds: Array<{ id: string; title: string }> } | null;
        const feedId = feedList?.feeds[0].id as string;

        // Now delete it
        const deleteRes = await request(`/admin/feeds/${feedId}/delete`, {
          method: "POST",
          headers: {
            Cookie: authCookie,
          },
        });

        expect(deleteRes.status).toBe(302);
        expect(deleteRes.headers.get("Location")).toBe("/admin?view=list");

        // Verify feed was deleted
        const updatedFeedList = (await mockEnv.EMAIL_STORAGE.get(
          "feeds:list",
          "json",
        )) as { feeds: Array<{ id: string; title: string }> } | null;
        expect(updatedFeedList).toBeTruthy();
        expect(updatedFeedList?.feeds.length).toBe(0);

        // Verify feed config was deleted
        const feedConfig = await mockEnv.EMAIL_STORAGE.get(
          `feed:${feedId}:config`,
          "json",
        );
        expect(feedConfig).toBeNull();
      });

      it("should return JSON for feed deletion when requested", async () => {
        const authCookie = await loginAndGetCookie();
        const formData = new FormData();
        formData.append("title", "JSON Feed");
        formData.append("description", "Test Description");

        const createRes = await request("/admin/feeds/create", {
          method: "POST",
          headers: {
            Cookie: authCookie,
          },
          body: formData,
        });

        expect(createRes.status).toBe(302);

        const feedList = (await mockEnv.EMAIL_STORAGE.get(
          "feeds:list",
          "json",
        )) as { feeds: Array<{ id: string; title: string }> } | null;
        const feedId = feedList?.feeds[0].id as string;

        const deleteRes = await request(
          `/admin/feeds/${feedId}/delete?view=list`,
          {
            method: "POST",
            headers: {
              Cookie: authCookie,
              Accept: "application/json",
            },
          },
        );

        expect(deleteRes.status).toBe(200);
        const payload = await deleteRes.json();
        expect(payload.ok).toBe(true);
        expect(payload.feedId).toBe(feedId);
      });

      it("should allow bulk feed deletion with valid authentication", async () => {
        const authCookie = await loginAndGetCookie();

        for (const title of ["Feed A", "Feed B"]) {
          const formData = new FormData();
          formData.append("title", title);
          formData.append("description", "Test");
          const createRes = await request("/admin/feeds/create", {
            method: "POST",
            headers: { Cookie: authCookie },
            body: formData,
          });
          expect(createRes.status).toBe(302);
        }

        const feedListBefore = (await mockEnv.EMAIL_STORAGE.get(
          "feeds:list",
          "json",
        )) as {
          feeds: Array<{ id: string; title: string }>;
        } | null;
        expect(feedListBefore?.feeds.length).toBe(2);

        const feedIds = feedListBefore?.feeds.map((feed) => feed.id);
        const bulkDeleteRes = await request("/admin/feeds/bulk-delete", {
          method: "POST",
          headers: {
            Cookie: authCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ feedIds }),
        });

        expect(bulkDeleteRes.status).toBe(200);
        expect(await bulkDeleteRes.json()).toMatchObject({
          ok: true,
          deletedFeedIds: feedIds,
        });

        const feedListAfter = (await mockEnv.EMAIL_STORAGE.get(
          "feeds:list",
          "json",
        )) as {
          feeds: Array<{ id: string; title: string }>;
        } | null;
        expect(feedListAfter?.feeds.length).toBe(0);
      });
    });

    describe("Deleting a feed's stored mail", () => {
      const FEED_ID = "apple.mountain.42";

      // More keys than one page of the listing holds
      const seedFeed = async () => {
        const kv = mockEnv.EMAIL_STORAGE;
        await kv.put(`feed:${FEED_ID}:config`, JSON.stringify({ title: "A" }));
        await kv.put(`feed:${FEED_ID}:metadata`, `{"emails":[]}`);
        for (let i = 0; i < 150; i++) {
          await kv.put(`feed:${FEED_ID}:${1000 + i}`, "{}");
        }
        await kv.put(
          "feeds:list",
          JSON.stringify({ feeds: [{ id: FEED_ID, title: "A" }] }),
        );
      };
      const keysLeft = async () =>
        (await mockEnv.EMAIL_STORAGE.list({ prefix: `feed:${FEED_ID}:` })).keys;
      const listedFeeds = async () =>
        ((await mockEnv.EMAIL_STORAGE.get("feeds:list", "json")) as any).feeds;

      const deleteOne = async () =>
        request(`/admin/feeds/${FEED_ID}/delete`, {
          method: "POST",
          headers: {
            Cookie: await loginAndGetCookie(),
            Accept: "application/json",
          },
        });
      const deleteSelected = async () =>
        request("/admin/feeds/bulk-delete", {
          method: "POST",
          headers: {
            Cookie: await loginAndGetCookie(),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ feedIds: [FEED_ID] }),
        });

      it.each([
        ["one feed", deleteOne],
        ["selected feeds", deleteSelected],
      ])("removes all of it when deleting %s", async (_, deleteFeed) => {
        await seedFeed();

        const res = await deleteFeed();

        expect(await res.json()).toMatchObject({ ok: true });
        expect(await keysLeft()).toEqual([]);
        expect(await listedFeeds()).toEqual([]);
      });

      it("keeps a feed listed until a repeated delete has removed it all", async () => {
        await seedFeed();
        const kv = mockEnv.EMAIL_STORAGE;
        const realDelete = kv.delete.bind(kv);
        const limitReached = vi
          .spyOn(kv, "delete")
          .mockImplementation(async (key) => {
            if (key.endsWith(":1120")) throw new Error("KV limit reached");
            await realDelete(key);
          });

        const res = await deleteOne();

        expect(res.status).toBe(500);
        expect(await listedFeeds()).toHaveLength(1);

        limitReached.mockRestore();
        expect((await deleteOne()).status).toBe(200);
        expect(await keysLeft()).toEqual([]);
        expect(await listedFeeds()).toEqual([]);
      });
    });

    describe("Email Management", () => {
      it("should show a large email in a sandboxed frame", async () => {
        const authCookie = await loginAndGetCookie();
        const content = `<p class="x">${"word ".repeat(100_000)}</p>`;
        await mockEnv.EMAIL_STORAGE.put(
          "feed:apple.mountain.42:1",
          JSON.stringify({ subject: "Big", from: "a", content, receivedAt: 1 }),
        );

        const res = await request("/admin/emails/feed:apple.mountain.42:1", {
          headers: { Cookie: authCookie },
        });

        expect(res.status).toBe(200);
        const [frame] = (await res.text()).match(/<iframe[^>]*>/) || [];
        expect(frame).toContain("&lt;p class=&quot;x&quot;&gt;word ");
        expect(frame).toContain('sandbox="allow-popups ');
        expect(frame).not.toMatch(/allow-scripts|allow-same-origin/);
      });

      it("escapes a stranger's subject in the copy field", async () => {
        await mockEnv.EMAIL_STORAGE.put(
          "feed:apple.mountain.42:1",
          JSON.stringify({
            subject: `"><img src=x> 'a'`,
            from: "a",
            content: "",
            receivedAt: 1,
          }),
        );

        const res = await request("/admin/emails/feed:apple.mountain.42:1", {
          headers: { Cookie: await loginAndGetCookie() },
        });

        expect(await res.text()).toContain(
          'data-copy="&quot;&gt;&lt;img src=x&gt; &#39;a&#39;"',
        );
      });

      it("should return JSON for email deletion when requested", async () => {
        const authCookie = await loginAndGetCookie();
        const formData = new FormData();
        formData.append("title", "Email Feed");
        formData.append("description", "Test Description");

        const createRes = await request("/admin/feeds/create", {
          method: "POST",
          headers: {
            Cookie: authCookie,
          },
          body: formData,
        });

        expect(createRes.status).toBe(302);

        const feedList = (await mockEnv.EMAIL_STORAGE.get(
          "feeds:list",
          "json",
        )) as { feeds: Array<{ id: string; title: string }> } | null;
        const feedId = feedList?.feeds[0].id as string;
        const emailKey = `feed:${feedId}:emails:123456`;

        await mockEnv.EMAIL_STORAGE.put(
          emailKey,
          JSON.stringify({
            subject: "Hello",
            from: "sender@example.com",
            content: "<p>Hi</p>",
            receivedAt: 123456,
            headers: {},
          }),
        );

        const feedMetadataKey = `feed:${feedId}:metadata`;
        const feedMetadata = (await mockEnv.EMAIL_STORAGE.get(
          feedMetadataKey,
          "json",
        )) as {
          emails: Array<{ key: string; subject: string; receivedAt: number }>;
        } | null;
        const updatedMetadata = {
          emails: [
            ...(feedMetadata?.emails || []),
            { key: emailKey, subject: "Hello", receivedAt: 123456 },
          ],
        };
        await mockEnv.EMAIL_STORAGE.put(
          feedMetadataKey,
          JSON.stringify(updatedMetadata),
        );

        const deleteRes = await request(
          `/admin/emails/${emailKey}/delete?feedId=${feedId}`,
          {
            method: "POST",
            headers: {
              Cookie: authCookie,
              Accept: "application/json",
            },
          },
        );

        expect(deleteRes.status).toBe(200);
        const payload = await deleteRes.json();
        expect(payload.ok).toBe(true);
        expect(payload.emailKey).toBe(emailKey);

        const deletedEmail = await mockEnv.EMAIL_STORAGE.get(emailKey, "json");
        expect(deletedEmail).toBeNull();

        const metadataAfter = (await mockEnv.EMAIL_STORAGE.get(
          feedMetadataKey,
          "json",
        )) as {
          emails: Array<{ key: string; subject: string; receivedAt: number }>;
        } | null;
        expect(metadataAfter?.emails.length).toBe(0);
      });
    });
  });
});
