export interface EmailAttachment {
  filename?: string;
  contentType?: string;
  cid?: string;
  content?: { data?: number[] };
}

export interface EmailBody {
  html?: string | false;
  text?: string;
  attachments?: EmailAttachment[];
}

// A character takes at most 6 bytes once escaped and JSON-encoded, so a body cut
// here always fits in a 25 MiB KV value.
const MAX_BODY_CHARS = 4_000_000;
const MAX_INLINE_IMAGE_BYTES = 256 * 1024;

const ACTIVE_ELEMENTS =
  "script, iframe, frame, object, embed, applet, base, meta[http-equiv], animate, animateTransform, animateMotion, set";
const EVENT_HANDLER = /[\s"'/]on[a-z]+\s*=/i;
const UNUSUAL_URL =
  /(?:href|src|action|data|background|poster)\s*=[\x00-\x20]*(?:["'][\x00-\x20]*)?(?![\x00-\x20]|https?:|mailto:|tel:|cid:|data:image\/)[a-z\t\n\r]*(?::|&(?:#|colon|tab|newline))/i;

// Each branch also matches up to the end of the input. Without that, a body of
// repeated unclosed markup would take quadratic time.
const MARKUP =
  /<!--[^]*?(?:-->|$)|<(style|script|title)\b[^]*?(?:<\/\1[^>]*(?:>|$)|$)|<[^>]*(?:>|$)/gi;
const INVISIBLE_TEXT =
  /&(?:nbsp|zwnj|zwj|shy|#160|#173|#847|#8203|#8204);|[\s\u00ad\u034f\u200b-\u200d\u2060\ufeff]/gi;

/**
 * Turns the body of an inbound email into the HTML that feeds and the email
 * page display.
 *
 * Active content is removed, plain text becomes HTML, and small inline images
 * are embedded. Whatever cannot be kept is named in the result, so a reader can
 * tell that something is missing.
 */
export async function renderEmailContent(body: EmailBody): Promise<string> {
  const attachments = body.attachments || [];
  const images = new InlineImages(attachments);
  const html = body.html || "";
  const text = body.text?.trim() ? body.text : "";
  const htmlShows = showsSomething(html);
  const source = htmlShows || !text ? html : text;
  const kept = source.slice(0, MAX_BODY_CHARS);

  let content: string;
  try {
    content =
      source === text ? textToHtml(kept) : await cleanHtml(kept, images);
  } catch (error) {
    console.error("Could not clean an HTML body, keeping it as text:", error);
    content = textToHtml((text || html).slice(0, MAX_BODY_CHARS));
  }

  const notes: string[] = [];
  if (!htmlShows && !text) {
    notes.push("This email has no readable content.");
  }
  if (source.length > kept.length) {
    notes.push(
      "This email was too large to keep whole, so its end is missing.",
    );
  }
  const dropped = attachments.filter((item) => !images.embedded.has(item));
  if (dropped.length > 0) {
    const names = dropped.map(
      (item) => item.filename || item.contentType || "unnamed",
    );
    notes.push(`Attachments not included: ${names.join(", ")}`);
  }

  return (
    notes.map((note) => `<p><em>${escapeHtml(note)}</em></p>\n`).join("") +
    content
  );
}

/** Escapes text for use in HTML content and quoted attributes. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

class InlineImages {
  readonly embedded = new Set<EmailAttachment>();
  private remaining = MAX_INLINE_IMAGE_BYTES;

  constructor(private readonly attachments: EmailAttachment[]) {}

  /** Returns a data URI for a `cid:` URL, or null when it cannot be embedded. */
  resolve(url: string): string | null {
    const id = url.slice("cid:".length);
    const image = this.attachments.find(
      (item) =>
        item.cid && (item.cid === id || encodeURIComponent(item.cid) === id),
    );
    const data = image?.content?.data;
    if (
      !image ||
      !Array.isArray(data) ||
      !/^image\/[\w.+-]+$/.test(image.contentType || "")
    ) {
      return null;
    }
    // Charged for every use, since each one repeats the bytes in the HTML.
    if (data.length > this.remaining) {
      return null;
    }
    this.remaining -= data.length;
    this.embedded.add(image);
    return `data:${image.contentType};base64,${Buffer.from(data).toString("base64")}`;
  }
}

/** Removes active content from an HTML body and embeds its inline images. */
async function cleanHtml(html: string, images: InlineImages): Promise<string> {
  const rewriter = new HTMLRewriter()
    .on(ACTIVE_ELEMENTS, {
      element(element) {
        element.remove();
      },
    })
    // Scripting decides how a parser reads noscript, so its markup is unwrapped.
    .on("noscript", {
      element(element) {
        element.removeAndKeepContent();
      },
    })
    .on('[src^="cid:" i]', {
      element(element) {
        const dataUri = images.resolve(element.getAttribute("src") || "");
        if (dataUri) {
          element.setAttribute("src", dataUri);
        }
      },
    });

  // A callback for every element of a normal newsletter would use more than the
  // 10 ms of CPU that the free plan allows, so only suspicious HTML gets one.
  if (EVENT_HANDLER.test(html) || UNUSUAL_URL.test(html)) {
    rewriter.on("*", {
      element(element) {
        for (const [name, value] of [...element.attributes]) {
          if (/^on/i.test(name) || isScriptUrl(value)) {
            element.removeAttribute(name);
          }
        }
      },
    });
  }

  return rewriter.transform(new Response(html)).text();
}

function isScriptUrl(attributeValue: string): boolean {
  const url = attributeValue
    .replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (_, hex, decimal) =>
      String.fromCharCode(hex ? parseInt(hex, 16) : Number(decimal)),
    )
    .replace(/&colon;/gi, ":")
    .replace(/&(?:tab|newline);|[\x00-\x20]/gi, "");
  return /^(?:javascript|vbscript|data(?!:image\/)):/i.test(url);
}

/** Reports whether HTML shows any text, or any image larger than a pixel. */
function showsSomething(html: string): boolean {
  return (
    /<img\b(?![^<>]*\b(?:width|height)\s*=\s*["']?[01](?:px)?["'\s/>])/i.test(
      html,
    ) || html.replace(MARKUP, "").replace(INVISIBLE_TEXT, "") !== ""
  );
}

function textToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .filter((paragraph) => paragraph.trim())
    .map(
      (paragraph) =>
        `<p>${linkify(paragraph).trim().replace(/\n/g, "<br>\n")}</p>`,
    )
    .join("\n");
}

function linkify(text: string): string {
  return text
    .split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?'()[\]])/)
    .map((part, index) => {
      const escaped = escapeHtml(part);
      return index % 2 === 1 ? `<a href="${escaped}">${escaped}</a>` : escaped;
    })
    .join("");
}
