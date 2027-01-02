import MarkdownIt, { type MarkdownIt as Parser, type Token } from 'markdown-it';

// No sanitizer runs on the output: `html: false` escapes typed HTML, and
// markdown.safety.test.ts checks that the result stays safe.

const SCHEMES = new Set([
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
]);

// linkify-it takes closing markers into the URL, which breaks both the address
// and the formatting. GitHub's spec leaves these characters out of a bare link.
// An unchanged instance measures the match.
const NOT_AT_LINK_END = '?!.,:*_~';
const stockLinkify = new MarkdownIt().linkify;

/** `mutate` runs last, so the safety test can build broken variants. */
export function createMarkdown(mutate?: (md: Parser) => void) {
	// `breaks` keeps users' single newlines as written.
	const md = new MarkdownIt({ html: false, breaks: true, linkify: true });

	md.renderer.rules.image = () => '';

	// The default percent-decodes the text of bare links, which can break them.
	md.normalizeLinkText = (url) => url;

	const builtinValidateLink = md.validateLink;
	md.validateLink = (url) => {
		if (!builtinValidateLink(url)) return false;
		try {
			// The base lets relative links through.
			return SCHEMES.has(new URL(url, 'http://x.invalid').protocol);
		} catch {
			return false;
		}
	};

	// Otherwise bare `//host/path` becomes a link.
	md.linkify.add('//', null);

	for (const schema of ['http:', 'https:', 'ftp:']) {
		md.linkify.add(schema, {
			validate: (text: string, pos: number) => {
				let length = stockLinkify.testSchemaAt(text, schema, pos);
				while (length > 0 && NOT_AT_LINK_END.includes(text[pos + length - 1])) length--;
				return length;
			}
		});
	}

	// Leaves `href` as the only attribute carrying user text.
	md.core.ruler.push('drop_user_attrs', (state) => {
		for (const token of state.tokens) {
			if (token.type === 'fence') token.info = '';
			for (const child of token.children ?? []) {
				if (child.type === 'link_open') {
					child.attrs = child.attrs?.filter(([name]) => name === 'href') ?? null;
				}
			}
		}
	});

	mutate?.(md);

	// A fresh `env` per call: link definitions are stored there.
	return {
		render: (text: string): string => md.render(text, {}),
		parse: (text: string): Token[] => md.parse(text, {}),
		normalizeLink: (url: string): string => md.normalizeLink(url),
		escape: md.utils.escapeHtml
	};
}

export const markdown = createMarkdown();
