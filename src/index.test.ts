import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpResponse, http } from "msw";
import { createMockEnv, server } from "./test/setup";

const LISTS = {
  v4: [
    { hostname: "smtp.forwardemail.net", ipv4: ["192.0.2.1"] },
    { hostname: "mx1.forwardemail.net", ipv4: ["192.0.2.2"] },
  ],
  v6: [{ hostname: "mx2.forwardemail.net", ipv6: ["2001:db8::2"] }],
};

describe("Inbound source check", () => {
  let post: (ip: string) => Promise<number>;

  const serveLists = (lists: Record<string, unknown>) =>
    server.use(
      http.get("https://forwardemail.net/ips/:file", ({ params }) =>
        HttpResponse.json(
          lists[String(params.file).replace(".json", "")] as object[],
        ),
      ),
    );

  beforeEach(async () => {
    // The module caches the IP lists
    vi.resetModules();
    const { default: app } = await import("./index");
    post = async (ip) => {
      const response = await app.request(
        "/api/inbound",
        {
          method: "POST",
          body: JSON.stringify({ recipients: ["no.such.99@example.com"] }),
          headers: { "CF-Connecting-IP": ip },
        },
        createMockEnv(),
      );
      return response.status;
    };
  });

  // A request that passes the check gets 404, since the feed does not exist
  it.each([
    ["192.0.2.2", 404],
    ["2001:db8::2", 404],
    ["192.0.2.1", 401],
    ["2001:db8::3", 401],
  ])("answers a request from %s with %i", async (ip, status) => {
    serveLists(LISTS);
    expect(await post(ip)).toBe(status);
  });

  it("uses the built-in IPs when a list has no mail servers, and asks again", async () => {
    serveLists({ v4: [], v6: [] });
    expect(await post("138.197.213.185")).toBe(404);
    expect(await post("2a02:6ea0:d71e::1")).toBe(404);
    expect(await post("192.0.2.2")).toBe(401);
    serveLists(LISTS);
    expect(await post("192.0.2.2")).toBe(404);
  });
});
