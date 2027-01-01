import type { Token } from 'markdown-it';
import { markdown } from '#lib/markdown-parser.js';
import { MAX_JOURNAL_BODY_LEN } from '#lib/textLimits.js';

// Reads notes with the same parser as the pages, so the feed and the app agree.

interface Node {
	token: Token;
	children: Node[];
}

// markdown-it returns a flat list where `nesting` opens (1) and closes (-1) containers.
function tree(tokens: Token[]): Node[] {
	const root: Node[] = [];
	const stack = [root];
	for (const token of tokens) {
		if (token.nesting === -1) {
			stack.pop();
			continue;
		}
		const node: Node = { token, children: [] };
		stack[stack.length - 1].push(node);
		if (token.nesting === 1) stack.push(node.children);
	}
	return root;
}

// Whether the link text already says where the link goes.
function isAddress(text: string, href: string): boolean {
	const forms = [text, `http://${text}`, `https://${text}`, `mailto:${text}`];
	return forms.includes(href) || markdown.normalizeLink(text) === href;
}

function inline(tokens: Token[]): string {
	let out = '';
	const links: { token: Token; start: number }[] = [];
	for (const t of tokens) {
		switch (t.type) {
			case 'softbreak':
			case 'hardbreak':
				out += '\n';
				break;
			case 'image':
				out += inline(t.children ?? []);
				break;
			case 'link_open':
				links.push({ token: t, start: out.length });
				break;
			case 'link_close': {
				const link = links.pop();
				if (!link || link.token.info === 'auto') break;
				const href = String(link.token.attrGet('href') ?? '');
				if (!isAddress(out.slice(link.start), href)) out += ` (${href})`;
				break;
			}
			default:
				out += t.content;
		}
	}
	return out;
}

function list({ token, children }: Node): string {
	const ordered = token.type === 'ordered_list_open';
	const start = Number(token.attrGet('start') ?? 1);
	return children
		.map((item, i) => {
			const body = blocks(item.children, '\n').replace(/\n/g, '\n  ');
			return `${ordered ? `${start + i}.` : '-'} ${body}`;
		})
		.join('\n');
}

function table(sections: Node[]): string {
	return sections
		.flatMap((section) => section.children)
		.map((row) => row.children.map((cell) => blocks(cell.children, '')).join(' | '))
		.join('\n');
}

function block(node: Node): string {
	const { token, children } = node;
	switch (token.type) {
		case 'inline':
			return inline(token.children ?? []);
		case 'bullet_list_open':
		case 'ordered_list_open':
			return list(node);
		case 'table_open':
			return table(children);
		default:
			// Containers join their children; leaves such as code hold `content`.
			return token.nesting === 1 ? blocks(children, '\n\n') : token.content;
	}
}

function blocks(nodes: Node[], separator: string): string {
	return nodes
		.map((node) => block(node).trim())
		.filter(Boolean)
		.join(separator);
}

/** Render markdown notes as plain text suitable for an ICS DESCRIPTION. */
export function markdownToPlainText(md: string): string {
	// Too long to parse safely, see renderMarkdown.
	if (md.length > MAX_JOURNAL_BODY_LEN) return md;
	return blocks(tree(markdown.parse(md)), '\n\n').replace(/\u00a0/g, ' ');
}
