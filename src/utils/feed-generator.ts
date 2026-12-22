import { Feed } from 'feed';
import { FeedConfig, EmailData } from '../types';
import { escapeHtml } from './email-content';

// An email plus the trailing timestamp of its KV key, which is the only
// identifier the email view route can resolve (receivedAt is the email's
// Date header and never matches the key)
export interface RssItem {
  data: EmailData;
  linkId: string;
}

// A feed carries up to 20 emails and repeats each body, so one huge email could
// exhaust the 128 MB of memory that a Worker has
const MAX_FEED_CONTENT_CHARS = 500_000;

// Characters that XML 1.0 forbids even when escaped
const INVALID_XML_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

/**
 * Generate an RSS feed from a list of emails
 */
export function generateRssFeed(
  feedConfig: FeedConfig,
  items: RssItem[],
  baseUrl: string,
  feedId: string
): string {
  // Create a new feed
  const feed = new Feed({
    title: feedConfig.title,
    description: feedConfig.description || '',
    id: feedConfig.feed_url,
    link: feedConfig.site_url,
    language: feedConfig.language,
    updated: new Date(),
    generator: 'Email-to-RSS',
    copyright: `Copyright © ${new Date().getFullYear()} ${feedConfig.title}`,
    feedLinks: {
      rss: feedConfig.feed_url
    },
    author: feedConfig.author ? {
      name: feedConfig.author,
      email: `noreply@${new URL(feedConfig.site_url).hostname}`
    } : undefined
  });

  // Add each email as a feed item
  for (const { data: email, linkId } of items) {
    const date = new Date(email.receivedAt);
    const link = `${baseUrl}/rss/${feedId}/emails/${linkId}`;
    const content = feedContent(email.content, link);
    // Readers tell items apart by this ID, so an email stored without one keeps
    // the formula it was first published under
    const uniqueId = email.id ?? `${email.receivedAt}-${Buffer.from(email.subject).toString('base64').substring(0, 10)}`;

    feed.addItem({
      title: feedTitle(email.subject),
      id: uniqueId,
      link,
      description: content,
      content,
      author: [
        {
          name: email.from,
        },
      ],
      date: date,
    });
  }

  // Return the RSS feed as XML
  return feed.rss2().replace(INVALID_XML_CHARS, '');
}

/**
 * Escape a subject that a reader would take for HTML. Other subjects stay as
 * they are, because some readers show a title without decoding it.
 */
function feedTitle(subject: string): string {
  return /<|]]>|&(?:#|\w+;)/.test(subject) ? escapeHtml(subject) : subject;
}

/**
 * Prepare an email body for the CDATA sections of a feed item
 */
function feedContent(content: string, link: string): string {
  if (content.length > MAX_FEED_CONTENT_CHARS) {
    return `<p>This email is too large for the feed. <a href="${link}">Read it in full</a>.</p>`;
  }
  // The feed library escapes only the first of these in a section
  return content.replace(/]]>/g, ']]&gt;');
} 