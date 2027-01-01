import type { Token } from 'markdown-it';
import { markdown } from '#lib/markdown-parser.js';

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
				if (!link) break;
				const href = String(link.token.attrGet('href') ?? '');
				const text = out.slice(link.start);
				if (link.token.info !== 'auto') {
					if (text !== href) out += ` (${href})`;
				} else if (/[\s\p{C}]/u.test(text)) {
					// Autolink text is percent-decoded: a space would cut the URL short, and
					// control characters do not belong in a calendar entry.
					out = out.slice(0, link.start) + href;
				}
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
	return blocks(tree(markdown.parse(md)), '\n\n').replace(/\u00a0/g, ' ');
}
