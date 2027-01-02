import { describe, expect, it } from 'vitest';
import { MAX_JOURNAL_BODY_LEN } from './textLimits.js';
import { markdownToPlainText } from './markdown-plain.js';

describe('markdownToPlainText', () => {
	it('keeps comparison and approximate signs', () => {
		expect(markdownToPlainText('Temp > 39.5, dose ~2 ml')).toBe('Temp > 39.5, dose ~2 ml');
	});

	it('keeps underscores in words and URLs', () => {
		const text = 'see snake_case and https://x.example/a_b';
		expect(markdownToPlainText(text)).toBe(text);
	});

	it('drops emphasis markers', () => {
		expect(markdownToPlainText('**Very** _tired_ ~~not~~')).toBe('Very tired not');
	});

	it('renders lists as dash lines', () => {
		expect(markdownToPlainText('- one\n- two')).toBe('- one\n- two');
	});

	it('keeps link text and url', () => {
		expect(markdownToPlainText('[chart](https://x.example)')).toBe('chart (https://x.example)');
		expect(markdownToPlainText('<https://x.example>')).toBe('https://x.example');
	});

	it('ends a bare link before closing strikethrough', () => {
		expect(markdownToPlainText('~~buy https://shop.test/p/12~~ done')).toBe(
			'buy https://shop.test/p/12 done'
		);
	});

	it.each([
		['[rex@vet.com](mailto:rex@vet.com)', 'rex@vet.com'],
		['[www.vet.com](http://www.vet.com)', 'www.vet.com'],
		['[vet.com](https://vet.com)', 'vet.com'],
		['[https://x.example/ü](https://x.example/ü)', 'https://x.example/ü']
	])('prints %s once', (input, output) => {
		expect(markdownToPlainText(input)).toBe(output);
	});

	it('separates paragraphs and headings with blank lines', () => {
		expect(markdownToPlainText('# Visit\n\nAll good')).toBe('Visit\n\nAll good');
	});

	it('keeps code', () => {
		const out = markdownToPlainText('`a_b` and\n\n```\nx > y\n```');
		expect(out).toContain('a_b');
		expect(out).toContain('x > y');
	});

	it('returns empty for blank or markup-only input', () => {
		expect(markdownToPlainText('')).toBe('');
		expect(markdownToPlainText('   ')).toBe('');
		expect(markdownToPlainText('***')).toBe('');
	});

	it('numbers ordered lists from their start', () => {
		expect(markdownToPlainText('1. one\n2. two')).toBe('1. one\n2. two');
		expect(markdownToPlainText('3. c\n4. d')).toBe('3. c\n4. d');
	});

	it('keeps task list checkboxes', () => {
		expect(markdownToPlainText('- [ ] a\n- [x] b')).toBe('- [ ] a\n- [x] b');
	});

	it('does not repeat autolinked urls and addresses', () => {
		expect(markdownToPlainText('www.example.com')).toBe('www.example.com');
		expect(markdownToPlainText('me@x.com')).toBe('me@x.com');
	});

	it('turns non-breaking space entities into spaces', () => {
		expect(markdownToPlainText('a&nbsp;b')).toBe('a b');
	});

	it('keeps single line breaks, tables and blockquotes', () => {
		expect(markdownToPlainText('a\nb')).toBe('a\nb');
		expect(markdownToPlainText('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('a | b\n1 | 2');
		expect(markdownToPlainText('> quoted\n>\n> more')).toBe('quoted\n\nmore');
	});

	it('prints an autolink once when its href is encoded', () => {
		expect(markdownToPlainText('https://x.example/ü')).toBe('https://x.example/ü');
		expect(markdownToPlainText('<http://münchen.de>')).toBe('http://münchen.de');
	});

	it('prints autolinks exactly as typed', () => {
		const inputs = [
			'https://x.example/caf%E9',
			'https://x.example/a%20b',
			'https://x.example/a%22b%3Cc%3Ed',
			'https://x.example/?q=%FF%FE',
			'see https://x.example/a%20b now'
		];
		for (const code of ['%00', '%1B', '%7F', '%E2%80%AE']) {
			inputs.push(`https://x.example/a${code}b`);
		}
		for (const input of inputs) {
			expect(markdownToPlainText(input)).toBe(input);
		}
	});

	it('keeps typed HTML and blocked links as written', () => {
		expect(markdownToPlainText('a <b>x</b>')).toBe('a <b>x</b>');
		expect(markdownToPlainText('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
	});

	it('keeps image alt text', () => {
		expect(markdownToPlainText('![Rex](https://x.example/p.png)')).toBe('Rex');
	});

	it('does not carry link definitions from one note to the next', () => {
		markdownToPlainText('[a]: https://secret.example');
		expect(markdownToPlainText('[a]')).toBe('[a]');
	});

	it('keeps nested lists indented', () => {
		expect(markdownToPlainText('- a\n  - b')).toBe('- a\n  - b');
	});

	it('returns text over the limit as typed', () => {
		const long = '**a** '.repeat(MAX_JOURNAL_BODY_LEN);
		expect(markdownToPlainText(long)).toBe(long);
	});
});
