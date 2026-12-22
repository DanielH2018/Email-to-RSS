import { describe, expect, it } from "vitest";
import { renderEmailContent } from "./email-content";

const image = (cid: string, size: number, contentType = "image/png") => ({
  cid,
  contentType,
  filename: `${cid}.png`,
  content: { data: new Array(size).fill(65) },
});

describe("renderEmailContent", () => {
  it("keeps ordinary HTML byte for byte", async () => {
    const html = `<!DOCTYPE html><html><head><style>p { margin: 0 }</style></head><body><!--[if mso]><table><![endif]-->
<p dir=rtl>שלום 👋 &amp; caf&eacute;</p><table><tr><td><b>unclosed
<a href='https://example.org/u?a=1&b=2'>Unsubscribe</a></body></html>`;
    expect(await renderEmailContent({ html })).toBe(html);
  });

  it("turns plain text into HTML with its lines, links and symbols", async () => {
    const text =
      "One\r\nTwo\r\n\r\nif a < b, see <https://example.org/a?b=1&c=2>.\n";
    expect(await renderEmailContent({ html: false, text })).toBe(
      "<p>One<br>\nTwo</p>\n" +
        '<p>if a &lt; b, see &lt;<a href="https://example.org/a?b=1&amp;c=2">https://example.org/a?b=1&amp;c=2</a>&gt;.</p>',
    );
  });

  it.each([
    ["an empty page", "<html><title>Issue</title><body>&nbsp; </body></html>"],
    ["only a stylesheet", "<style>p { color: red }</style><!-- none -->"],
    ["only a tracking pixel", '<img src="https://e.example/p" width="1">'],
  ])("shows the text part when the HTML is %s", async (_, html) => {
    expect(await renderEmailContent({ html, text: "The issue" })).toBe(
      "<p>The issue</p>",
    );
  });

  it("prefers HTML that shows only an image to the text part", async () => {
    const html = '<img src="https://example.org/issue.png" width="600">';
    expect(await renderEmailContent({ html, text: "View online" })).toBe(html);
  });

  it("says so when an email has nothing to show and names its attachments", async () => {
    const attachments = [
      { filename: "issue <5>.pdf", contentType: "application/pdf" },
      { contentType: "message/rfc822" },
    ];
    const content = await renderEmailContent({ attachments });
    expect(content).toContain("This email has no readable content.");
    expect(content).toContain(
      "Attachments not included: issue &lt;5&gt;.pdf, message/rfc822",
    );
  });

  it.each([
    ["<p>a</p><script>alert(1)</script>", "<p>a</p>"],
    ["<p>a</p><script>alert(1)", "<p>a</p>"],
    ["<p>a</p><iframe src='https://e.example'></iframe>", "<p>a</p>"],
    ['<p onclick="x()">a</p>', "<p>a</p>"],
    ["<img/onerror=alert(1)/src=x>", "<img>"],
    ['<a href="javascript:x">a</a>', "<a>a</a>"],
    ['<a href=" JaVa\tscript:x">a</a>', "<a>a</a>"],
    ['<a href="java&#115;cript:x">a</a>', "<a>a</a>"],
    [`<a href="${" ".repeat(300)}javascript:x">a</a>`, "<a>a</a>"],
    ['<a href="javascript&colon;x">a</a>', "<a>a</a>"],
    ['<a href="data:text/html,x">a</a>', "<a>a</a>"],
    [
      '<noscript><p title="</noscript><img src=x onerror=x>">a</p></noscript>',
      '<p title="<img src=x>">a</p></noscript>',
    ],
  ])("removes active content from %s", async (html, expected) => {
    expect((await renderEmailContent({ html })).replace(/ (?=>)/g, "")).toBe(
      expected,
    );
  });

  // Quadratic patterns would run into the test timeout
  it.each(["<!--", "<img", "<img ", "<style></style", "src=", " on", "href="])(
    "handles a body made of %j in reasonable time",
    async (piece) => {
      const html = piece.repeat(300_000 / piece.length);
      await renderEmailContent({ html, text: "x" });
      await renderEmailContent({ html: html + " ".repeat(300_000), text: "x" });
    },
  );

  it("shows HTML it cannot parse safely as text", async () => {
    const html = "<select><xmp>a</xmp></select>";
    expect(await renderEmailContent({ html })).toBe(
      "<p>&lt;select&gt;&lt;xmp&gt;a&lt;/xmp&gt;&lt;/select&gt;</p>",
    );
  });

  it("embeds inline images and names the ones it leaves out", async () => {
    const content = await renderEmailContent({
      html: '<img src="cid:logo"><img src="cid:big"><img src="cid:fake">',
      attachments: [
        image("logo", 3),
        image("big", 300 * 1024),
        image("fake", 3, 'image/png" onerror="x'),
      ],
    });
    expect(content).toContain(
      '<img src="data:image/png;base64,QUFB"><img src="cid:big"><img src="cid:fake">',
    );
    expect(content).toContain("Attachments not included: big.png, fake.png");
  });

  it("limits the total size of an inline image that is used many times", async () => {
    const html = '<img src="cid:logo">'.repeat(1000);
    const content = await renderEmailContent({
      html,
      attachments: [image("logo", 100 * 1024)],
    });
    expect(content.match(/data:image/g)).toHaveLength(2);
  });

  it("cuts a body that KV could not store and says so", async () => {
    const content = await renderEmailContent({ text: '"'.repeat(30_000_000) });
    expect(content).toContain("too large to keep whole");
    expect(JSON.stringify(content).length).toBeLessThan(25 * 1024 * 1024);
  });
});
