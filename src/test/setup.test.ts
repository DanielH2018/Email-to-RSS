import { describe, expect, it } from "vitest";

describe("test setup", () => {
  it("fails a request that no handler mocks", async () => {
    const error = await fetch("http://127.0.0.1:48123/unmocked").catch(
      (e: Error) => e,
    );

    // A closed port also rejects, so only msw's own error proves the guard is on
    expect(String((error as Error).cause ?? error)).toContain("[MSW]");
  });
});
