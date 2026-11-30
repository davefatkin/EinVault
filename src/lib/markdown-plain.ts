import { Marked, type Token, type Tokens } from 'marked';

// Standalone on purpose: the HTML renderer pulls in a DOM-based sanitizer the
// calendar feed has no need for. Options mirror it so notes tokenize the way
// the app renders them.
const marked = new Marked({ gfm: true, breaks: true });

const ENTITIES: Record<string, string> = {
	'&amp;': '&',
	'&lt;': '<',
	'&gt;': '>',
	'&quot;': '"',
	'&#39;': "'",
	'&nbsp;': ' '
};

function decode(text: string): string {
	return text.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m]);
}

function inline(tokens: Token[] | undefined, fallback = ''): string {
	if (!tokens) return decode(fallback);
	let out = '';
	for (const t of tokens) {
		switch (t.type) {
			case 'html':
			case 'tag':
				break;
			case 'br':
				out += '\n';
				break;
			case 'codespan':
				out += decode((t as Tokens.Codespan).text);
				break;
			case 'link': {
				const link = t as Tokens.Link;
				const text = inline(link.tokens, link.text);
				const bare = [link.href, `http://${text}`, `https://${text}`, `mailto:${text}`];
				out +=
					text === link.href || bare.slice(1).includes(link.href) ? text : `${text} (${link.href})`;
				break;
			}
			case 'image':
				out += decode((t as Tokens.Image).text);
				break;
			default: {
				const nested = (t as { tokens?: Token[] }).tokens;
				out += inline(nested, (t as { text?: string }).text ?? '');
			}
		}
	}
	return out;
}

function list(token: Tokens.List): string {
	const start = typeof token.start === 'number' ? token.start : 1;
	return token.items
		.map((item, i) => {
			const body = blocks(item.tokens, '\n').replace(/\n/g, '\n  ');
			const box = item.task ? (item.checked ? '[x] ' : '[ ] ') : '';
			return `${token.ordered ? `${start + i}.` : '-'} ${box}${body}`;
		})
		.join('\n');
}

function blocks(tokens: Token[], separator: string): string {
	const parts: string[] = [];
	for (const t of tokens) {
		let text = '';
		switch (t.type) {
			case 'space':
			case 'hr':
			case 'html':
				break;
			case 'list':
				text = list(t as Tokens.List);
				break;
			case 'code':
				text = (t as Tokens.Code).text;
				break;
			case 'blockquote':
				text = blocks((t as Tokens.Blockquote).tokens, '\n\n');
				break;
			case 'table': {
				const table = t as Tokens.Table;
				const rows = [table.header, ...table.rows];
				text = rows.map((row) => row.map((c) => inline(c.tokens, c.text)).join(' | ')).join('\n');
				break;
			}
			default:
				text = inline((t as { tokens?: Token[] }).tokens, (t as { text?: string }).text ?? '');
		}
		text = text.trim();
		if (text) parts.push(text);
	}
	return parts.join(separator);
}

/** Render markdown notes as plain text suitable for an ICS DESCRIPTION. */
export function markdownToPlainText(md: string): string {
	return blocks(marked.lexer(md), '\n\n').trim();
}
