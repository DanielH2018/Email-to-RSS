import { EmailData, FeedConfig, FeedMetadata, FeedList, EmailMetadata } from '../types';

// Bounds the KV reads that one delivery spends on relisting lost emails
const MAX_RECOVERED_EMAILS = 20;

/**
 * Store an email in KV and list it in the feed's metadata.
 *
 * Storing the same email again changes nothing, so a failed delivery can be
 * retried. The metadata is one shared value with no locking, so two deliveries
 * at once can drop each other's entry. Each call therefore also relists stored
 * emails that the metadata has lost.
 */
export async function storeEmail(
  kv: KVNamespace,
  feedId: string,
  emailData: EmailData & { id: string }
): Promise<void> {
  const key = `feed:${feedId}:${emailData.id}`;
  await kv.put(key, JSON.stringify(emailData));

  const metadata = (await getFeedMetadata(kv, feedId)) || { emails: [] };
  const listed = new Set(metadata.emails.map((entry) => entry.key));
  const lost = (await listEmailKeys(kv, feedId)).filter(
    (storedKey) => storedKey !== key && !listed.has(storedKey)
  );

  const added = await Promise.all(
    lost.slice(0, MAX_RECOVERED_EMAILS).map(async (lostKey) => {
      const lostEmail = await getEmailData(kv, lostKey);
      return lostEmail && toEmailMetadata(lostKey, lostEmail);
    })
  );
  if (!listed.has(key)) {
    added.unshift(toEmailMetadata(key, emailData));
  }

  const entries = added.filter((entry) => entry !== null);
  if (entries.length > 0) {
    metadata.emails.unshift(...entries);
    await kv.put(`feed:${feedId}:metadata`, JSON.stringify(metadata));
  }
}

function toEmailMetadata(key: string, emailData: EmailData): EmailMetadata {
  return { key, subject: emailData.subject, receivedAt: emailData.receivedAt };
}

/**
 * List the keys of the emails that a feed stores under an ID. Emails stored
 * before IDs existed are left out: a feed can hold a backlog of unlisted ones,
 * and relisting them would push its current items out. Returns none when KV
 * refuses, because the free plan has a small daily quota of list operations.
 */
async function listEmailKeys(kv: KVNamespace, feedId: string): Promise<string[]> {
  const prefix = `feed:${feedId}:`;
  const names: string[] = [];
  let cursor: string | undefined;
  try {
    do {
      const page = await kv.list({ prefix, cursor });
      names.push(...page.keys.map((entry) => entry.name));
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  } catch (error) {
    console.error(`Could not list the stored emails of feed ${feedId}:`, error);
    return [];
  }
  return names.filter((name) => /^[0-9a-f]{32}$/.test(name.slice(prefix.length)));
}

/**
 * Get feed metadata
 */
export async function getFeedMetadata(
  kv: KVNamespace,
  feedId: string
): Promise<FeedMetadata | null> {
  const feedMetadataKey = `feed:${feedId}:metadata`;
  return await kv.get(feedMetadataKey, { type: 'json' }) as FeedMetadata | null;
}

/**
 * Get feed configuration
 */
export async function getFeedConfig(
  kv: KVNamespace,
  feedId: string
): Promise<FeedConfig | null> {
  const feedConfigKey = `feed:${feedId}:config`;
  return await kv.get(feedConfigKey, { type: 'json' }) as FeedConfig | null;
}

/**
 * Get email data
 */
export async function getEmailData(
  kv: KVNamespace,
  key: string
): Promise<EmailData | null> {
  return await kv.get(key, { type: 'json' }) as EmailData | null;
}

/**
 * Create a new feed
 */
export async function createFeed(
  kv: KVNamespace,
  feedId: string,
  feedConfig: FeedConfig
): Promise<void> {
  // Store feed configuration
  const feedConfigKey = `feed:${feedId}:config`;
  await kv.put(feedConfigKey, JSON.stringify(feedConfig));
  
  // Create empty metadata for the feed
  const feedMetadataKey = `feed:${feedId}:metadata`;
  await kv.put(feedMetadataKey, JSON.stringify({
    emails: []
  }));
  
  // Add feed to the list of all feeds
  await addFeedToList(kv, feedId, feedConfig.title, feedConfig.description);
}

/**
 * Add a feed to the global list
 */
export async function addFeedToList(
  kv: KVNamespace,
  feedId: string,
  title: string,
  description?: string
): Promise<void> {
  const feedListKey = 'feeds:list';
  const existingList = await kv.get(feedListKey, { type: 'json' }) as FeedList | null;
  
  const feedList: FeedList = existingList || { feeds: [] };
  
  feedList.feeds.push({
    id: feedId,
    title,
    description
  });
  
  await kv.put(feedListKey, JSON.stringify(feedList));
}

/**
 * Get all feeds
 */
export async function getAllFeeds(kv: KVNamespace): Promise<FeedList> {
  const feedListKey = 'feeds:list';
  const feedList = await kv.get(feedListKey, { type: 'json' }) as FeedList | null;
  
  return feedList || { feeds: [] };
} 
