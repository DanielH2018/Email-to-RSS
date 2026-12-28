import { Context } from 'hono';
import { Env, FeedConfig, EmailData } from '../types';
import { escapeHtml } from '../utils/email-content';
import { emailUrl, feedUrl, opensFeed } from '../utils/feed-address';
import { generateRssFeed, RssItem } from '../utils/feed-generator';
import { getFeedConfig, getFeedMetadata } from '../utils/storage';

// The page shows HTML from any sender, so it gets an origin of its own and runs
// no scripts
const EMAIL_PAGE_POLICY = [
  'sandbox allow-popups allow-popups-to-escape-sandbox',
  "default-src 'none'",
  'img-src * data:',
  'media-src *',
  'font-src * data:',
  "style-src * 'unsafe-inline'"
].join('; ');

/**
 * Generates an RSS feed for a specific feed ID
 */
export async function handle(c: Context): Promise<Response> {
  try {
    // Type assertion for environment variables
    const env = c.env as unknown as Env;

    // Extract the feed ID from the route params
    const feedId = c.req.param('feedId');

    if (!feedId) {
      return new Response('Feed ID is required', { status: 400 });
    }

    // Get the KV namespace
    const emailStorage = env.EMAIL_STORAGE;

    // Check if the feed exists
    const [storedConfig, feedMetadata] = await Promise.all([
      getFeedConfig(emailStorage, feedId),
      getFeedMetadata(emailStorage, feedId)
    ]);
    const key = c.req.query('k');

    if (!storedConfig || !feedMetadata || !key || !opensFeed(storedConfig, key)) {
      return new Response('Feed not found', { status: 404 });
    }

    // URLs are built from the request origin: the worker's public host
    // (email-rss.<domain>) differs from env.DOMAIN, which is only correct
    // for email addresses. Stored configs may carry a stale domain, so the
    // URL fields are always overridden at render time.
    const baseUrl = new URL(c.req.url).origin;

    const address = feedUrl(baseUrl, feedId, key);
    const feedConfig: FeedConfig = {
      ...storedConfig,
      site_url: address,
      feed_url: address
    };

    // Get the emails for this feed (up to the last 20)
    const emails = feedMetadata.emails.slice(0, 20);
    const items: RssItem[] = [];

    // Fetch all email content. Items link by the last part of the KV key, NOT
    // by receivedAt, which is the email's own Date header and never matches it.
    for (const email of emails) {
      const linkId = email.key.split(':').pop() as string;
      try {
        const emailData = await emailStorage.get(email.key, { type: 'json' }) as EmailData | null;
        if (emailData) {
          items.push({ data: emailData, link: emailUrl(baseUrl, feedId, linkId, key) });
        } else {
          console.warn(`Feed ${feedId} lists email ${linkId}, which is not stored`);
        }
      } catch (error) {
        // An unreadable email costs the feed one item, not the whole feed
        console.error(`Could not read email ${linkId} of feed ${feedId}:`, error);
      }
    }

    // Generate the RSS feed XML
    const rssXml = generateRssFeed(feedConfig, items);

    // Return the RSS feed with appropriate content type
    return new Response(rssXml, {
      status: 200,
      headers: {
        'Content-Type': 'application/rss+xml',
        'Cache-Control': 'max-age=1800' // 30 minutes cache
      }
    });
  } catch (error) {
    console.error('Error generating RSS feed:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}

/**
 * Renders a single stored email as a standalone HTML page.
 * This is the target of the per-item <link> in the generated RSS.
 */
export async function handleEmailView(c: Context): Promise<Response> {
  try {
    const env = c.env as unknown as Env;
    const feedId = c.req.param('feedId');
    const timestamp = c.req.param('timestamp');

    if (!feedId || !timestamp) {
      return new Response('Not Found', { status: 404 });
    }

    // Emails exist under several key formats (feed:<id>:<email id>, and the
    // older feed:<id>:<ts> and feed:<id>:email:<ts>), so resolve the real key
    // through the feed metadata instead of reconstructing it.
    const [feedConfig, feedMetadata] = await Promise.all([
      getFeedConfig(env.EMAIL_STORAGE, feedId),
      getFeedMetadata(env.EMAIL_STORAGE, feedId)
    ]);
    if (!opensFeed(feedConfig, c.req.query('k'))) {
      return new Response('Email not found', { status: 404 });
    }

    const entry = feedMetadata?.emails.find((email) => email.key.endsWith(`:${timestamp}`));

    if (!entry) {
      return new Response('Email not found', { status: 404 });
    }

    const emailData = await env.EMAIL_STORAGE.get(entry.key, { type: 'json' }) as EmailData | null;

    if (!emailData) {
      return new Response('Email not found', { status: 404 });
    }

    const escapedSubject = escapeHtml(emailData.subject);
    const htmlContent = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapedSubject}</title>
    <style>
      body {
        font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', 'Helvetica Neue', Arial, sans-serif;
        line-height: 1.5;
        padding: 16px;
        margin: 0 auto;
        max-width: 720px;
        color: #333;
        box-sizing: border-box;
      }
      img {
        max-width: 100%;
        height: auto;
      }
      a {
        color: #0070f3;
      }
      @media (prefers-color-scheme: dark) {
        body {
          background-color: #1c1c1e;
          color: #ffffff;
        }
        a {
          color: #0a84ff;
        }
      }
    </style>
  </head>
  <body>
    <h1>${escapedSubject}</h1>
    ${emailData.content}
  </body>
</html>`;

    return new Response(htmlContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': EMAIL_PAGE_POLICY,
        'Cache-Control': 'max-age=1800' // 30 minutes cache
      }
    });
  } catch (error) {
    console.error('Error rendering email view:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}
