import { describe, it, expect } from 'vitest';
import { NOTE_FILTER_MAX_TAGS } from '#lib/notes.js';
import { buildOpenApiDocument } from './spec';

describe('buildOpenApiDocument', () => {
	const doc = buildOpenApiDocument();

	it('registers every current Bearer path with its methods', () => {
		const paths = doc.paths ?? {};
		expect(Object.keys(paths['/api/logs'] ?? {})).toEqual(expect.arrayContaining(['get', 'post']));
		expect(Object.keys(paths['/api/journal'] ?? {})).toEqual(
			expect.arrayContaining(['get', 'post'])
		);
		expect(paths['/api/quick-logs']).toHaveProperty('get');
		expect(paths['/api/quick-logs/{id}/execute']).toHaveProperty('post');
		expect(paths['/api/companions']).toHaveProperty('get');
	});

	it('secures every operation with bearerAuth', () => {
		const ops = Object.values(doc.paths ?? {}).flatMap((p) => Object.values(p ?? {}));
		expect(ops.length).toBeGreaterThan(0);
		for (const op of ops) {
			expect(op.security).toEqual([{ bearerAuth: [] }]);
		}
	});

	it('documents the read-back query params on the GET endpoints', () => {
		const params = (doc.paths?.['/api/logs']?.get?.parameters ?? []).map((p) =>
			'name' in p ? p.name : undefined
		);
		expect(params).toEqual(expect.arrayContaining(['companionId', 'date']));
	});

	it('registers the notes endpoints', () => {
		const paths = doc.paths ?? {};
		expect(Object.keys(paths['/api/notes'] ?? {})).toEqual(expect.arrayContaining(['get', 'post']));
		expect(Object.keys(paths['/api/notes/{id}'] ?? {})).toEqual(
			expect.arrayContaining(['get', 'patch', 'delete'])
		);
	});

	it('registers the log update and delete endpoints', () => {
		const paths = doc.paths ?? {};
		expect(Object.keys(paths['/api/logs/{id}'] ?? {})).toEqual(
			expect.arrayContaining(['patch', 'delete'])
		);
	});

	it('registers the weight endpoints', () => {
		const paths = doc.paths ?? {};
		expect(Object.keys(paths['/api/weight'] ?? {})).toEqual(
			expect.arrayContaining(['get', 'post'])
		);
		expect(Object.keys(paths['/api/weight/{id}'] ?? {})).toEqual(['delete']);
	});

	it('registers the journal photo upload as a raw-body endpoint', () => {
		const paths = doc.paths ?? {};
		const post = paths['/api/journal/photos']?.post;
		expect(post).toBeDefined();
		const types = Object.keys((post?.requestBody as { content: Record<string, unknown> }).content);
		expect(types).toEqual(expect.arrayContaining(['image/jpeg', 'video/mp4']));
		expect(types).not.toContain('multipart/form-data');
	});

	it('documents invalidBody on the note write endpoints', () => {
		const paths = doc.paths ?? {};
		const post = paths['/api/notes']?.post?.responses?.['400'] as { description: string };
		const patch = paths['/api/notes/{id}']?.patch?.responses?.['400'] as { description: string };
		expect(post.description).toContain('invalidBody');
		expect(patch.description).toContain('invalidBody');
	});

	it('marks Companion.notesForSitter deprecated', () => {
		const companion = doc.components?.schemas?.Companion as {
			properties: Record<string, { deprecated?: boolean }>;
		};
		expect(companion.properties.notesForSitter.deprecated).toBe(true);
	});

	it('documents the multi-tag notes filter', () => {
		const get = doc.paths?.['/api/notes']?.get;
		const params = (get?.parameters ?? []) as {
			name: string;
			schema?: { type?: string; maxItems?: number };
		}[];
		expect(params.find((p) => p.name === 'tag')?.schema?.type).toBe('array');
		expect(params.find((p) => p.name === 'tag')?.schema?.maxItems).toBe(NOTE_FILTER_MAX_TAGS);
		expect(params.map((p) => p.name)).toContain('match');
		const bad = get?.responses?.['400'] as { description: string };
		expect(bad.description).toContain('invalidMatch');
		expect(bad.description).toContain('tooManyFilterTags');
		expect(doc.info.version).toBe('1.5.0');
		expect(doc.paths?.['/api/custom-activities']?.get).toBeTruthy();
	});
});
