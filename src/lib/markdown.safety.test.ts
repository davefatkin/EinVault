import { describe, it, expect } from 'vitest';
import DOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import MarkdownIt, { type MarkdownIt as Parser } from 'markdown-it';
import { MAX_JOURNAL_BODY_LEN } from './textLimits.js';
import { renderMarkdown } from './markdown.js';
import { createMarkdown } from './markdown-parser.js';
import { MARKDOWN_CORPUS } from './markdown.corpus.js';

// The judge is DOMPurify on jsdom with its own allowlist, independent of our
// markdown-it configuration. A dependency bump that fails here is fixed in
// configuration or held back; do not loosen the judge.

const ALLOWED_TAGS = [
	'p',
	'br',
	'strong',
	'em',
	's',
	'code',
	'pre',
	'blockquote',
	'ul',
	'ol',
	'li',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'hr',
	'a',
	'table',
	'thead',
	'tbody',
	'tr',
	'th',
	'td'
];
const ALLOWED_ATTR = ['href', 'start', 'style'];
// Written out here, not imported, so the judge stays independent.
const ALLOWED_PROTOCOLS = [
	'http:',
	'https:',
	'ftp:',
	'ftps:',
	'mailto:',
	'tel:',
	'callto:',
	'sms:',
	'cid:',
	'xmpp:',
	'matrix:'
];

const { window } = new JSDOM('');
const purify = DOMPurify(window);
// One element for every input: a document per input runs out of memory.
const holder = window.document.createElement('div');

function allowedHref(href: string): boolean {
	try {
		// The base lets relative links through.
		return ALLOWED_PROTOCOLS.includes(new URL(href, 'http://x.invalid').protocol);
	} catch {
		return false;
	}
}

// Parsing hides some markup, such as a stray `<body>` or `</div>`.
const STRAY_TAG = new RegExp(`<(?!\\/?(?:${ALLOWED_TAGS.join('|')})[ >])`, 'i');

/** Returns why the HTML is unsafe or unexpected, or null if it is neither. */
function judge(html: string): string | null {
	if (STRAY_TAG.test(html)) return `stray markup in ${JSON.stringify(html)}`;
	holder.innerHTML = html;
	const clean = purify.sanitize(html, {
		ALLOWED_TAGS,
		ALLOWED_ATTR,
		ALLOW_DATA_ATTR: false,
		ALLOW_ARIA_ATTR: false
	});
	if (clean !== holder.innerHTML) {
		return `sanitizing changed ${JSON.stringify(holder.innerHTML)} to ${JSON.stringify(clean)}`;
	}
	for (const el of holder.querySelectorAll('*')) {
		const style = el.getAttribute('style');
		if (style !== null && !/^text-align:(left|right|center)$/.test(style)) {
			return `unexpected style ${JSON.stringify(style)}`;
		}
		const href = el.getAttribute('href');
		if (href !== null && !allowedHref(href)) {
			return `unexpected href ${JSON.stringify(href)}`;
		}
		const start = el.getAttribute('start');
		if (start !== null && !/^\d+$/.test(start)) {
			return `unexpected start ${JSON.stringify(start)}`;
		}
	}
	return null;
}

function failingInputs(inputs: readonly string[], render: (text: string) => string): string[] {
	return inputs.filter((input) => judge(render(input)) !== null);
}

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const ALPHABET: readonly string[] = [
	// whole entities
	'&amp;',
	'&lt;',
	'&gt;',
	'&quot;',
	'&nbsp;',
	'&nbsp',
	'&amp',
	'&not',
	'&notit;',
	'&notin;',
	'&ampx;',
	'&lt=',
	'&copy;',
	'&bne;',
	'&colon;',
	'&Tab;',
	'&NewLine;',
	'&#106;',
	'&#x6a;',
	'&#58;',
	'&#9;',
	'&#10;',
	'&#32;',
	'&#0;',
	'&#x80;',
	'&#x9F;',
	'&#xD800;',
	'&#x110000;',
	'&',
	// tags
	'</kbd>',
	'<b>',
	'</b>',
	'<IMG SRC=x ONERROR=y>',
	'<a href="x">',
	'</a>',
	'<svg/onload=y>',
	'<!--',
	'-->',
	'<!-- c -->',
	'<?',
	'<',
	'>',
	// scheme fragments
	'javascript:',
	'JaVa',
	'script:',
	'data:',
	'vbscript:',
	'http://',
	'https://',
	'mailto:',
	'www.',
	'a.test',
	'x@y.test',
	'--&gt;',
	'</script',
	// markdown markers
	'*',
	'**',
	'_',
	'__',
	'~~',
	'`',
	'```',
	'[',
	']',
	'](',
	')',
	'(',
	'![',
	'[x](http://c.test)',
	'#',
	'## ',
	'- ',
	'* ',
	'1. ',
	'- [ ] ',
	'> ',
	'|',
	'| a | b |',
	'---',
	'|---|---|',
	'\\',
	// whitespace and separators
	' ',
	' ',
	'  ',
	'\n',
	'\n',
	'\n\n',
	'\r\n',
	'\t',
	' ',
	'\u0000',
	'\u000c',
	// text
	'a',
	'b',
	'x',
	'hello',
	'é',
	'\u{1F600}',
	'ש',
	'\ud800'
];

// Rare tokens: raw-block openers (any case) and link-in-link shapes. Drawn with
// low probability so they do not crowd out the other tokens.
const RARE_ALPHABET: readonly string[] = [
	'<kbd>',
	'<code>',
	'<pre>',
	'<script>',
	'<KBD>',
	'<Code>',
	'<PRE>',
	'<ScRiPt>',
	'[<http://c.test>](http://b.test)',
	'[a [x](http://c.test) b](http://b.test)',
	'<http://c.test>'
];
const RARE_PROBABILITY = 0.003;

function generateCases(seed: number, count: number): string[] {
	const rand = mulberry32(seed);
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		const n = 1 + Math.floor(rand() * 40);
		let s = '';
		for (let j = 0; j < n; j++) {
			const pool = rand() < RARE_PROBABILITY ? RARE_ALPHABET : ALPHABET;
			s += pool[Math.floor(rand() * pool.length)];
		}
		out.push(s);
	}
	return out;
}

describe('judge', () => {
	it.each(['<body onload=alert(1)>', '<p>a</p></div>', '<img src=x>'])('rejects %s', (html) => {
		expect(judge(html)).not.toBeNull();
	});

	it('accepts allowed markup', () => {
		expect(judge('<p>a</p>')).toBeNull();
	});
});

describe('renderMarkdown safety', () => {
	it('gives the sanitizer nothing to change', { timeout: 180_000 }, () => {
		const inputs = [...MARKDOWN_CORPUS, ...generateCases(439, 20_000)];
		const failures = failingInputs(inputs, renderMarkdown);
		expect(
			failures.length,
			`${failures.length} of ${inputs.length} inputs failed, first ten:\n` +
				JSON.stringify(failures.slice(0, 10), null, 2)
		).toBe(0);
	});

	it('also covers text too long to parse', () => {
		const long = MARKDOWN_CORPUS.join('\n');
		expect(long.length).toBeGreaterThan(MAX_JOURNAL_BODY_LEN);
		expect(judge(renderMarkdown(long))).toBeNull();
	});

	// Proves the judge and the corpus can see what each piece of configuration prevents.
	const stock = new MarkdownIt();
	const broken: Record<string, (md: Parser) => void> = {
		'html on': (md) => md.set({ html: true }),
		'any link': (md) => (md.validateLink = () => true),
		'built-in link check only': (md) => (md.validateLink = stock.validateLink),
		'default images': (md) => (md.renderer.rules.image = stock.renderer.rules.image),
		'user attributes kept': (md) => md.core.ruler.disable('drop_user_attrs'),
		// A scheme with a digit, which DOMPurify's own URL check lets through.
		'extra scheme': (md) => {
			const normal = md.validateLink;
			md.validateLink = (url) => url.startsWith('h323:') || normal(url);
		}
	};

	it.each(Object.entries(broken))(
		'catches a renderer with %s',
		{ timeout: 60_000 },
		(_, mutate) => {
			const md = createMarkdown(mutate);
			expect(failingInputs(MARKDOWN_CORPUS, (text) => md.render(text)).length).toBeGreaterThan(0);
		}
	);
});
