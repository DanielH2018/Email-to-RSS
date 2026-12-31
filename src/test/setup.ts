import { beforeAll, afterAll, afterEach } from "vitest";
import {
  ElementHandlers,
  HTMLRewriter as WasmHTMLRewriter,
} from "html-rewriter-wasm";
import { setupServer } from "msw/node";

/**
 * Mock implementation of Cloudflare Workers runtime environment
 * Based on: https://developers.cloudflare.com/workers/testing/
 */

// Define Cloudflare Workers runtime globals
declare global {
  // CF Worker specific globals
  var caches: CacheStorage;
  var crypto: Crypto;
  var Response: typeof Response;
  var Request: typeof Request;
  var URLSearchParams: typeof URLSearchParams;
  var URL: typeof URL;
  var Headers: typeof Headers;
  var FormData: typeof FormData;
  var Blob: typeof Blob;
  var atob: (data: string) => string;
  var btoa: (data: string) => string;
}

// The largest value that KV stores
const MAX_KV_VALUE_BYTES = 25 * 1024 * 1024;

/**
 * Mock KV namespace implementation
 * Simulates Cloudflare Workers KV storage using an in-memory Map
 */
class MockKV {
  private store: Map<string, any> = new Map();

  async get(
    key: string,
    typeOrOptions:
      | "text"
      | "json"
      | "arrayBuffer"
      | "stream"
      | { type: "text" | "json" | "arrayBuffer" | "stream" } = "text",
  ) {
    const type =
      typeof typeOrOptions === "string" ? typeOrOptions : typeOrOptions.type;
    const value = this.store.get(key);
    if (!value) return null;
    return type === "json" ? JSON.parse(value) : value;
  }

  async put(key: string, value: any) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (Buffer.byteLength(text) > MAX_KV_VALUE_BYTES) {
      throw new Error("KV PUT failed: 413 Value length exceeds limit");
    }
    this.store.set(key, text);
    return undefined; // Match CF Workers KV behavior
  }

  async delete(key: string) {
    this.store.delete(key);
    return undefined; // Match CF Workers KV behavior
  }

  async list(options?: { prefix?: string; cursor?: string; limit?: number }) {
    // As in KV, the cursor marks a key, so deletes between pages skip nothing
    const after = options?.cursor || "";
    const matching = Array.from(this.store.keys())
      .filter((key) => !options?.prefix || key.startsWith(options.prefix))
      .filter((key) => key > after)
      .sort();
    const page = matching.slice(0, options?.limit || 1000);
    const complete = page.length === matching.length;

    return {
      keys: page.map((name) => ({ name })),
      list_complete: complete,
      cursor: complete ? "" : page[page.length - 1],
    };
  }
}

/**
 * Mock Cache implementation
 * Simulates Cloudflare Workers Cache API using an in-memory Map
 */
class MockCache implements Cache {
  private store: Map<string, Response> = new Map();

  async put(request: RequestInfo, response: Response): Promise<undefined> {
    const key = request instanceof Request ? request.url : request;
    this.store.set(key, response.clone());
    return undefined;
  }

  async match(
    request: RequestInfo,
    options?: CacheQueryOptions,
  ): Promise<Response | undefined> {
    const key = request instanceof Request ? request.url : request;
    const response = this.store.get(key);
    return response?.clone();
  }

  async delete(
    request: RequestInfo,
    options?: CacheQueryOptions,
  ): Promise<boolean> {
    const key = request instanceof Request ? request.url : request;
    return this.store.delete(key);
  }

  // Required Cache interface methods with minimal implementations
  async add(): Promise<void> {
    throw new Error("Not implemented");
  }
  async addAll(): Promise<void> {
    throw new Error("Not implemented");
  }
  async keys(): Promise<Request[]> {
    return [];
  }
}

/**
 * HTMLRewriter implementation
 * Runs the parser that Cloudflare Workers uses, compiled to WebAssembly
 */
class NodeHTMLRewriter {
  private elementHandlers: Array<[string, ElementHandlers]> = [];

  on(selector: string, handlers: ElementHandlers) {
    this.elementHandlers.push([selector, handlers]);
    return this;
  }

  transform(response: Response): Response {
    const { elementHandlers } = this;
    return new Response(
      new ReadableStream({
        async start(controller) {
          const rewriter = new WasmHTMLRewriter((chunk) =>
            controller.enqueue(chunk.slice()),
          );
          for (const [selector, handlers] of elementHandlers) {
            rewriter.on(selector, handlers);
          }
          try {
            await rewriter.write(new Uint8Array(await response.arrayBuffer()));
            await rewriter.end();
          } finally {
            rewriter.free();
          }
          controller.close();
        },
      }),
    );
  }
}

// Create MSW server for mocking external requests
export const server = setupServer();

// Setup before tests
beforeAll(() => {
  // Setup MSW server
  server.listen({ onUnhandledFrame: "error" });

  // Mock Cloudflare Workers runtime globals
  global.caches = {
    default: new MockCache(),
    open: async () => new MockCache(),
  } as unknown as CacheStorage;

  global.HTMLRewriter = NodeHTMLRewriter as unknown as typeof HTMLRewriter;

  // Mock crypto for generating random values
  if (!global.crypto) {
    global.crypto = require("crypto").webcrypto;
  }

  // Ensure other required globals are available
  if (!global.FormData) {
    const { FormData } = require("undici");
    global.FormData = FormData;
  }

  if (!global.Headers) {
    const { Headers } = require("undici");
    global.Headers = Headers;
  }

  if (!global.Request) {
    const { Request } = require("undici");
    global.Request = Request;
  }

  if (!global.Response) {
    const { Response } = require("undici");
    global.Response = Response;
  }
});

// Clean up after tests
afterAll(() => {
  server.close();
});

afterEach(() => {
  server.resetHandlers();
});

/**
 * Create a mock environment for testing
 * @returns Mock environment with KV storage and configuration
 */
export const createMockEnv = () => ({
  EMAIL_STORAGE: new MockKV(),
  DOMAIN: "test.getmynews.app",
  ADMIN_PASSWORD: "test-password",
});
