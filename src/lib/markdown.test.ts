import { describe, it, expect } from 'vitest';
import { MAX_JOURNAL_BODY_LEN } from './textLimits.js';
import { renderMarkdown } from './markdown.js';

describe('renderMarkdown', () => {
	it('renders basic markdown', () => {
		const html = renderMarkdown('**bold** and *em* and `code`');
		expect(html).toContain('<strong>bold</strong>');
		expect(html).toContain('<em>em</em>');
		expect(html).toContain('<code>code</code>');
	});

	it('turns a single newline into a line break', () => {
		const html = renderMarkdown('line one\nline two');
		expect(html).toContain('<br');
		expect(html).toContain('line one');
		expect(html).toContain('line two');
	});

	const cases: [name: string, input: string, output: string][] = [
		['typed HTML shows as text', 'a <b>x</b><br>', '<p>a &lt;b&gt;x&lt;/b&gt;&lt;br&gt;</p>\n'],
		['HTML comments show as text', '<!-- hi -->', '<p>&lt;!-- hi --&gt;</p>\n'],
		[
			'script blocks show as text',
			'<script>alert(1)</script>',
			'<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n'
		],
		[
			'blocked links show their source',
			'[x](JaVaScRiPt:alert(1))',
			'<p>[x](JaVaScRiPt:alert(1))</p>\n'
		],
		[
			'link titles are dropped',
			'[ok](https://example.com "tip")',
			'<p><a href="https://example.com">ok</a></p>\n'
		],
		['fence language is dropped', '```js\nx\n```', '<pre><code>x\n</code></pre>\n'],
		['images render nothing', '![a](https://x.test/p.png)', '<p></p>\n'],
		[
			'lists keep their start',
			'5. five\n6. six',
			'<ol start="5">\n<li>five</li>\n<li>six</li>\n</ol>\n'
		],
		['task markers stay visible', '- [x] done', '<ul>\n<li>[x] done</li>\n</ul>\n'],
		['double tilde strikes, single does not', '~~x~~ ~y~', '<p><s>x</s> ~y~</p>\n'],
		[
			'https URLs link',
			'https://x.test/a?b=1&c=2',
			'<p><a href="https://x.test/a?b=1&amp;c=2">https://x.test/a?b=1&amp;c=2</a></p>\n'
		],
		[
			'bare URLs show as typed',
			'https://x.test/caf%E9',
			'<p><a href="https://x.test/caf%E9">https://x.test/caf%E9</a></p>\n'
		],
		['email addresses link', 'a@b.com', '<p><a href="mailto:a@b.com">a@b.com</a></p>\n'],
		['bare www stays text', 'www.example.com', '<p>www.example.com</p>\n'],
		['file names stay text', 'see readme.md', '<p>see readme.md</p>\n'],
		['double-slash paths stay text', '//host.com/x', '<p>//host.com/x</p>\n'],
		[
			'link-like text survives in full',
			'www.a.b://12345678 TAKE 1 TABLET',
			'<p>www.a.b://12345678 TAKE 1 TABLET</p>\n'
		],
		[
			'plain symbols are escaped once',
			'Tom & Jerry, 4 < 5 kg, I <3 him',
			'<p>Tom &amp; Jerry, 4 &lt; 5 kg, I &lt;3 him</p>\n'
		],
		['CRLF counts as one line break', 'a\r\nb', '<p>a<br>\nb</p>\n'],
		['blank input renders nothing', ' \n ', ''],
		[
			'bare links stop before closing strikethrough',
			'~~buy https://shop.test/p/12~~ done',
			'<p><s>buy <a href="https://shop.test/p/12">https://shop.test/p/12</a></s> done</p>\n'
		],
		[
			'bare links stop before closing italics',
			'_More: https://vet.com/rex_',
			'<p><em>More: <a href="https://vet.com/rex">https://vet.com/rex</a></em></p>\n'
		],
		[
			'bare links stop before closing bold',
			'__https://vet.com/rex__ x',
			'<p><strong><a href="https://vet.com/rex">https://vet.com/rex</a></strong> x</p>\n'
		],
		[
			'underscores inside a link stay',
			'https://x.com/__init__.py',
			'<p><a href="https://x.com/__init__.py">https://x.com/__init__.py</a></p>\n'
		],
		[
			'tildes inside a link stay',
			'https://x.com/~rex/',
			'<p><a href="https://x.com/~rex/">https://x.com/~rex/</a></p>\n'
		],
		[
			'bare links stop before nested bold and strikethrough',
			'**~~https://x.com/a~~**',
			'<p><strong><s><a href="https://x.com/a">https://x.com/a</a></s></strong></p>\n'
		],
		[
			'bare links stop before nested bold and italics',
			'**_https://x.com/a_**',
			'<p><strong><em><a href="https://x.com/a">https://x.com/a</a></em></strong></p>\n'
		],
		[
			'asterisks inside a link stay',
			'https://x.com/a*b',
			'<p><a href="https://x.com/a*b">https://x.com/a*b</a></p>\n'
		],
		[
			'bare links stop before a bold full stop',
			'**See https://x.com/a.**',
			'<p><strong>See <a href="https://x.com/a">https://x.com/a</a>.</strong></p>\n'
		],
		[
			'bare links stop before bold and a colon',
			'**https://x.com/a**: note',
			'<p><strong><a href="https://x.com/a">https://x.com/a</a></strong>: note</p>\n'
		],
		[
			'punctuation inside a link stays',
			'https://x.com/a:b.c,d?e!f',
			'<p><a href="https://x.com/a:b.c,d?e!f">https://x.com/a:b.c,d?e!f</a></p>\n'
		]
	];

	it('shows text over the limit as typed, without parsing it', () => {
		const max = 'x'.repeat(MAX_JOURNAL_BODY_LEN);
		expect(renderMarkdown(`**${max.slice(4)}**`)).toContain('<strong>');
		expect(renderMarkdown(`**<b>${max}**\n"a" & b`)).toBe(
			`<p>**&lt;b&gt;${max}**<br>\n&quot;a&quot; &amp; b</p>\n`
		);
	});

	it.each(cases)('%s', (_, input, output) => {
		expect(renderMarkdown(input)).toBe(output);
	});

	it('renders tables with column alignment', () => {
		const html = renderMarkdown('| a |\n|:-:|\n| 1 |');
		expect(html).toContain('<th style="text-align:center">a</th>');
		expect(html).toContain('<td style="text-align:center">1</td>');
	});

	it('links only the allowed schemes', () => {
		const allowed = [
			'http',
			'https',
			'ftp',
			'ftps',
			'mailto',
			'tel',
			'callto',
			'sms',
			'cid',
			'xmpp',
			'matrix'
		];
		for (const scheme of allowed) {
			expect(renderMarkdown(`[x](${scheme}:y)`), scheme).toContain(`href="${scheme}:y"`);
		}

		const blocked = ['javascript', 'data', 'vbscript', 'file', 'blob', 'about', 'intent'].map(
			(scheme) => `[x](${scheme}:y)`
		);
		for (const input of blocked) {
			const hrefs = [...renderMarkdown(input).matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
			for (const href of hrefs) {
				const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1];
				if (scheme) expect(allowed, input).toContain(scheme.toLowerCase());
			}
		}

		// The encoded tab makes this a relative URL, not a script one.
		expect(renderMarkdown('[x](java&#9;script:alert(1))')).toBe(
			'<p><a href="java%09script:alert(1)">x</a></p>\n'
		);
	});
});
