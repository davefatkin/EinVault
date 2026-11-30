import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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

	it('does not load jsdom', () => {
		const src = readFileSync(new URL('./markdown-plain.ts', import.meta.url), 'utf8');
		const imports = src.match(/^\s*import[^;]*;/gm) ?? [];
		expect(imports.join('\n')).not.toMatch(/markdown\.js|dompurify|jsdom/i);
		expect(imports).toHaveLength(1);
	});
});
