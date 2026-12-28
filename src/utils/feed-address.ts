import { FeedConfig } from '../types';

/**
 * The address of a feed ends in a random key, which its config stores. The feed
 * and its email pages answer only at an address with that key.
 */
export function newFeedKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function feedUrl(origin: string, feedId: string, key: string): string {
  return `${origin}/rss/${feedId}?k=${key}`;
}

export function emailUrl(origin: string, feedId: string, linkId: string, key: string): string {
  return `${origin}/rss/${feedId}/emails/${linkId}?k=${key}`;
}

/**
 * Tell whether a request's `k` opens the feed. A feed without a key stays shut.
 * The time it takes does not depend on how much of the key is right.
 */
export function opensFeed(config: FeedConfig | null, given: string | undefined): boolean {
  const key = config?.feed_key;
  if (!key || !given || given.length !== key.length) {
    return false;
  }
  let difference = 0;
  for (let i = 0; i < key.length; i++) {
    difference |= key.charCodeAt(i) ^ given.charCodeAt(i);
  }
  return difference === 0;
}
