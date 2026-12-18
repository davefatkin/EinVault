import { test as base, request as pwRequest } from '@playwright/test';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, expect } from '../lib/fixtures';
import { createSeededDbNoShift, SEED } from '../lib/seed';
import { startAppServer, type AppServer } from '../lib/app-server';
import { bearerCall, createToken } from '../lib/api-tokens';
import { archiveCompanion, createCompanionViaUi, deleteCompanionByName } from '../lib/companions';
import { PNG_BYTES } from '../lib/files';
import { waitForHydration } from '../lib/hydration';
import { insertMedication, deleteMedications, dosesFor } from '../lib/medications';

const EIN = 'seed-comp-ein';
const JULIA = 'seed-comp-julia';
const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

test.describe('api tokens', () => {
	// Every test here makes its own tokens on the shared worker server. Clear them
	// first so a worker that runs many of these tests stays under the per-user cap.
	test.beforeEach(({ app }) => {
		const sqlite = new Database(path.join(app.dataDir, 'einvault.db'));
		try {
			sqlite.pragma('foreign_keys = ON');
			sqlite.prepare('DELETE FROM api_tokens').run();
		} finally {
			sqlite.close();
		}
	});

	test('create shows the raw token once; Bearer POST logs an event; revoke kills it', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Door button');

		// Reload → the raw value is gone (only the hash is stored).
		await asMember.reload();
		await expect(asMember.getByText(/Copy this token now/)).toHaveCount(0);
		await expect(asMember.getByText('Door button')).toBeVisible();

		// Headless POST /api/logs with the Bearer token creates an event.
		const res = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers: { Authorization: `Bearer ${raw}` },
			data: { companionId: EIN, type: 'walk', notes: 'e2e api walk', durationMinutes: 15 }
		});
		expect(res.status()).toBe(201);
		const body = await res.json();
		expect(body.ids).toHaveLength(1);

		// The event is visible in the UI.
		await asMember.goto(`/${EIN}/log`);
		await expect(asMember.getByText('e2e api walk')).toBeVisible();

		// Wrong token → 401.
		const bad = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers: { Authorization: 'Bearer evk_not-a-real-token' },
			data: { companionId: EIN, type: 'walk' }
		});
		expect(bad.status()).toBe(401);
		// Auth failures carry the stable envelope code, same as validation errors.
		expect((await bad.json()).code).toBe('invalidToken');

		// Revoke via UI → token stops working.
		await asMember.goto('/settings');
		await waitForHydration(asMember);
		await asMember
			.locator('div')
			.filter({ hasText: 'Door button' })
			.getByRole('button', { name: 'Revoke' })
			.first()
			.click();
		await expect(asMember.getByText('Door button')).toHaveCount(0);

		const revoked = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers: { Authorization: `Bearer ${raw}` },
			data: { companionId: EIN, type: 'walk' }
		});
		expect(revoked.status()).toBe(401);
	});

	test('execute endpoint runs a configured quick log with an empty body', async ({
		asMember,
		app
	}) => {
		// Configure a quick log in the UI.
		await asMember.goto('/settings/quick-logs');
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Add quick log' }).click();
		await asMember.locator('input[name="name"]').fill('Api treat');
		await asMember.locator('label').filter({ hasText: /Treat/i }).first().click();
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(asMember.getByText('Api treat')).toBeVisible();

		const raw = await createToken(asMember, 'Button 2');

		// Device setup: discover the quick log id.
		const list = await asMember.request.get(app.server.baseURL + '/api/quick-logs', {
			headers: { Authorization: `Bearer ${raw}` }
		});
		expect(list.status()).toBe(200);
		const { quickLogs } = await list.json();
		const target = quickLogs.find((q: { name: string }) => q.name === 'Api treat');
		expect(target).toBeTruthy();

		// Fire it with no body; all config lives in the app.
		const exec = await bearerCall(
			'POST',
			app.server.baseURL + `/api/quick-logs/${target.id}/execute`,
			{ headers: { Authorization: `Bearer ${raw}` } }
		);
		expect(exec.status()).toBe(201);
		const { ids, doses, skipped } = await exec.json();
		expect(doses).toEqual([]);
		expect(skipped).toEqual([]);
		expect(ids.length).toBeGreaterThan(0);

		// Unknown id → 404 (no existence leak).
		const nope = await bearerCall(
			'POST',
			app.server.baseURL + '/api/quick-logs/does-not-exist/execute',
			{ headers: { Authorization: `Bearer ${raw}` } }
		);
		expect(nope.status()).toBe(404);
	});

	test('companions endpoint lists targetable companions with a safe shape', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Discovery bot');

		const res = await asMember.request.get(app.server.baseURL + '/api/companions', {
			headers: { Authorization: `Bearer ${raw}` }
		});
		expect(res.status()).toBe(200);
		const { companions } = await res.json();

		const ein = companions.find((c: { id: string }) => c.id === EIN);
		expect(ein).toBeTruthy();
		// Full profile is returned…
		expect(ein.name).toBeTruthy();
		expect(ein).toHaveProperty('vetName');
		// …but internal avatar storage plumbing is not leaked (and /api/avatars
		// is session-gated, so a token holder couldn't fetch it anyway).
		expect(ein).not.toHaveProperty('avatarStorageKey');
		expect(ein).not.toHaveProperty('avatarPath');
		expect(ein).not.toHaveProperty('avatarProvider');
		expect(ein).not.toHaveProperty('avatarUrl');
	});

	test('companion detail endpoint returns full or minimal projection; unknown id is 404', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Detail bot');

		const res = await asMember.request.get(app.server.baseURL + `/api/companions/${EIN}`, {
			headers: { Authorization: `Bearer ${raw}` }
		});
		expect(res.status()).toBe(200);
		const { companion } = await res.json();
		expect(companion.id).toBe(EIN);
		// Full-scope: PII field present (may be null, but the key must exist).
		expect(companion).toHaveProperty('microchip');

		// Write-scope token gets the minimal projection, same as the list endpoint.
		const writeRaw = await createToken(asMember, 'Detail write bot', '/settings', 'write');
		const writeRes = await asMember.request.get(app.server.baseURL + `/api/companions/${EIN}`, {
			headers: { Authorization: `Bearer ${writeRaw}` }
		});
		expect(writeRes.status()).toBe(200);
		const { companion: minimal } = await writeRes.json();
		expect(minimal.id).toBe(EIN);
		expect(minimal.name).toBeTruthy();
		expect(minimal.species).toBeTruthy();
		expect(typeof minimal.isActive).toBe('boolean');
		expect(minimal).not.toHaveProperty('microchip');

		// Unknown id → 404, no enumeration oracle.
		const missing = await asMember.request.get(
			app.server.baseURL + '/api/companions/does-not-exist',
			{ headers: { Authorization: `Bearer ${raw}` } }
		);
		expect(missing.status()).toBe(404);
		expect((await missing.json()).code).toBe('notFound');
	});

	test('idempotency key makes a retried log a no-op; read-back returns events', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Idem bot');
		const headers = { Authorization: `Bearer ${raw}`, 'Idempotency-Key': 'walk-2026-07-03-08' };

		const first = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'walk', notes: 'idem walk' }
		});
		expect(first.status()).toBe(201);
		const firstBody = await first.json();

		// Same key + same body → replayed, no second event.
		const retry = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'walk', notes: 'idem walk' }
		});
		expect(retry.status()).toBe(201);
		expect(await retry.json()).toEqual(firstBody);

		// Same key + different body → 409.
		const clash = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'meal' }
		});
		expect(clash.status()).toBe(409);
		expect((await clash.json()).code).toBe('idempotencyKeyReused');

		// Read-back returns exactly one 'idem walk' event for the companion.
		const readBack = await asMember.request.get(
			app.server.baseURL + `/api/logs?companionId=${EIN}`,
			{ headers: { Authorization: `Bearer ${raw}` } }
		);
		expect(readBack.status()).toBe(200);
		const { events } = await readBack.json();
		expect(events.filter((e: { notes: string | null }) => e.notes === 'idem walk')).toHaveLength(1);
	});

	test('logs endpoint accepts valid subtypes, rejects a cross-type one, treats empty as none', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Subtype bot');
		const headers = { Authorization: `Bearer ${raw}` };

		// Valid subtypes for the type are stored and read back verbatim.
		const ok = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'bathroom', subtypes: ['poop'], notes: 'api subtype poop' }
		});
		expect(ok.status()).toBe(201);

		const readBack = await asMember.request.get(
			app.server.baseURL + `/api/logs?companionId=${EIN}`,
			{ headers }
		);
		expect(readBack.status()).toBe(200);
		const stored = (await readBack.json()).events.find(
			(e: { notes: string | null }) => e.notes === 'api subtype poop'
		);
		expect(stored?.subtypes).toEqual(['poop']);

		// A subtype that belongs to a different type is a stable 400, not silent.
		const cross = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'walk', subtypes: ['pee'] }
		});
		expect(cross.status()).toBe(400);
		expect((await cross.json()).code).toBe('invalidSubtype');

		// An empty subtypes array means "none", not 400. Stored as null.
		const empty = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'bathroom', subtypes: [], notes: 'api subtype empty' }
		});
		expect(empty.status()).toBe(201);

		const readBack2 = await asMember.request.get(
			app.server.baseURL + `/api/logs?companionId=${EIN}`,
			{ headers }
		);
		const emptyStored = (await readBack2.json()).events.find(
			(e: { notes: string | null }) => e.notes === 'api subtype empty'
		);
		expect(emptyStored?.subtypes).toBeNull();
	});

	test('logs endpoint applies species rules per companion', async ({ asMember, app }) => {
		const raw = await createToken(asMember, 'Species bot');
		const headers = { Authorization: `Bearer ${raw}` };

		const detail = await asMember.request.get(app.server.baseURL + `/api/companions/${JULIA}`, {
			headers
		});
		expect(detail.status()).toBe(200);
		expect((await detail.json()).companion.species).toBe('cat');

		// A cat can't have a bathroom event: stable 400, nothing written.
		const bathroom = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: JULIA, type: 'bathroom', notes: 'api cat bathroom' }
		});
		expect(bathroom.status()).toBe(400);
		expect((await bathroom.json()).code).toBe('typeNotAllowedForSpecies');

		// Subtypes don't turn the species rule into a subtype error.
		const bathroomPee = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: JULIA, type: 'bathroom', subtypes: ['pee'] }
		});
		expect(bathroomPee.status()).toBe(400);
		expect((await bathroomPee.json()).code).toBe('typeNotAllowedForSpecies');

		// A shared walk with a dog-only subtype: the dog keeps it, the cat drops it.
		const walk = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: {
				companionIds: [EIN, JULIA],
				type: 'walk',
				subtypes: ['hike'],
				notes: 'api shared hike'
			}
		});
		expect(walk.status()).toBe(201);

		const readBack = async (companionId: string) => {
			const res = await asMember.request.get(
				app.server.baseURL + `/api/logs?companionId=${companionId}`,
				{ headers }
			);
			expect(res.status()).toBe(200);
			return (await res.json()).events as { notes: string | null; subtypes: string[] | null }[];
		};
		const juliaEvents = await readBack(JULIA);
		expect(juliaEvents.some((e) => e.notes === 'api cat bathroom')).toBe(false);
		expect(juliaEvents.find((e) => e.notes === 'api shared hike')?.subtypes).toBeNull();
		const einEvents = await readBack(EIN);
		expect(einEvents.find((e) => e.notes === 'api shared hike')?.subtypes).toEqual(['hike']);
	});

	test('journal endpoint upserts the day entry', async ({ asMember, app }) => {
		const raw = await createToken(asMember, 'Journal bot');

		const res = await asMember.request.post(app.server.baseURL + '/api/journal', {
			headers: { Authorization: `Bearer ${raw}` },
			data: { companionId: EIN, body: 'e2e api journal', mood: 'good' }
		});
		expect(res.status()).toBe(201);

		const { date } = await res.json();
		await asMember.goto(`/${EIN}/journal/${date}`);
		await expect(asMember.locator('textarea').first()).toHaveValue('e2e api journal');
	});

	test('logs accept a custom activity id; the activities list is open to log-only tokens', async ({
		asMember,
		app
	}) => {
		const full = { Authorization: `Bearer ${await createToken(asMember, 'Custom full')}` };
		const url = app.server.baseURL + '/api/logs';

		const ok = await asMember.request.post(url, {
			headers: full,
			data: { companionId: EIN, type: 'other', customActivityId: 'ca-scent', durationMinutes: 25 }
		});
		expect(ok.status()).toBe(201);

		const wrongType = await asMember.request.post(url, {
			headers: full,
			data: { companionId: EIN, type: 'walk', customActivityId: 'ca-scent' }
		});
		expect(wrongType.status()).toBe(400);
		expect((await wrongType.json()).code).toBe('invalidActivity');

		const plain = await asMember.request.post(url, {
			headers: full,
			data: { companionId: EIN, type: 'other' }
		});
		expect(plain.status()).toBe(201);
		const plainId = (await plain.json()).ids[0] as string;

		const readBack = await asMember.request.get(`${url}?companionId=${EIN}`, { headers: full });
		const events = (await readBack.json()).events as {
			id: string;
			customActivityId: string | null;
		}[];
		expect(events.some((e) => e.customActivityId === 'ca-scent')).toBe(true);
		expect(events.find((e) => e.id === plainId)?.customActivityId).toBeNull();

		const logOnly = {
			Authorization: `Bearer ${await createToken(asMember, 'Custom log only', '/settings', 'write')}`
		};
		const list = await asMember.request.get(app.server.baseURL + '/api/custom-activities', {
			headers: logOnly
		});
		expect(list.status()).toBe(200);
		const { customActivities } = await list.json();
		expect(customActivities.find((a: { id: string }) => a.id === 'ca-agility')).toMatchObject({
			archived: true
		});
		expect(customActivities.find((a: { id: string }) => a.id === 'ca-scent')).toMatchObject({
			name: 'Scent work',
			hasDuration: true,
			archived: false
		});
	});

	test('write-only token: minimal companion shape, writes but cannot read back', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Write only bot', '/settings', 'write');
		const headers = { Authorization: `Bearer ${raw}` };

		// Companion discovery returns the minimal shape (no PII).
		const comps = await asMember.request.get(app.server.baseURL + '/api/companions', { headers });
		expect(comps.status()).toBe(200);
		const ein = (await comps.json()).companions.find((c: { id: string }) => c.id === EIN);
		expect(ein).toBeTruthy();
		expect(ein.name).toBeTruthy();
		expect(ein).not.toHaveProperty('vetName');
		expect(ein).not.toHaveProperty('microchip');

		// It can still write.
		const post = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'walk', notes: 'write-scope walk' }
		});
		expect(post.status()).toBe(201);

		// But read-back of notes and journal bodies is forbidden.
		const getLogs = await asMember.request.get(
			app.server.baseURL + `/api/logs?companionId=${EIN}`,
			{ headers }
		);
		expect(getLogs.status()).toBe(403);
		expect((await getLogs.json()).code).toBe('writeScopeReadOnly');

		const getJournal = await asMember.request.get(
			app.server.baseURL + `/api/journal?companionId=${EIN}`,
			{ headers }
		);
		expect(getJournal.status()).toBe(403);
		expect((await getJournal.json()).code).toBe('writeScopeReadOnly');
	});

	test('oversized note and journal body are rejected before storage', async ({ asMember, app }) => {
		const raw = await createToken(asMember, 'Length bot');
		const headers = { Authorization: `Bearer ${raw}` };

		const longNote = 'x'.repeat(5001);
		const noteRes = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'walk', notes: longNote }
		});
		expect(noteRes.status()).toBe(400);
		expect((await noteRes.json()).code).toBe('noteTooLong');

		const durationRes = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'walk', durationMinutes: 600 }
		});
		expect(durationRes.status()).toBe(400);
		expect((await durationRes.json()).code).toBe('invalidDuration');

		const longBody = 'y'.repeat(20001);
		const journalRes = await asMember.request.post(app.server.baseURL + '/api/journal', {
			headers,
			data: { companionId: EIN, body: longBody }
		});
		expect(journalRes.status()).toBe(400);
		expect((await journalRes.json()).code).toBe('journalTooLong');

		// A present-but-wrong-typed mood is a client bug: still rejected with a stable code.
		const badMood = await asMember.request.post(app.server.baseURL + '/api/journal', {
			headers,
			data: { companionId: EIN, mood: 42 }
		});
		expect(badMood.status()).toBe(400);
		expect((await badMood.json()).code).toBe('invalidMood');

		// A well-typed but unrecognized mood value is also rejected with the same code.
		const unrecognizedMood = await asMember.request.post(app.server.baseURL + '/api/journal', {
			headers,
			data: { companionId: EIN, mood: 'excited' }
		});
		expect(unrecognizedMood.status()).toBe(400);
		expect((await unrecognizedMood.json()).code).toBe('invalidMood');
	});

	test('loggedAt accepts full ISO 8601 and rejects garbage with a stable code', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Timestamp bot');
		const headers = { Authorization: `Bearer ${raw}` };

		// Offset-form ISO 8601 (not the bare `Z`-suffixed form) is accepted —
		// the schema only checks it's a string; parseLoggedAt is the real judge.
		const offsetForm = new Date(Date.now() - 3_600_000).toISOString().replace('Z', '+00:00');
		const okRes = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'walk', loggedAt: offsetForm }
		});
		expect(okRes.status()).toBe(201);

		// Garbage is rejected with the stable invalidLoggedAt code, not a 200
		// silently logged at "now" and not the generic invalidBody code.
		const badTs = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers,
			data: { companionId: EIN, type: 'walk', loggedAt: 'not-a-date' }
		});
		expect(badTs.status()).toBe(400);
		expect((await badTs.json()).code).toBe('invalidLoggedAt');
	});

	test('health endpoint creates and reads back an event; validates type/title/occurredAt', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Health bot');
		const headers = { Authorization: `Bearer ${raw}` };

		const res = await asMember.request.post(app.server.baseURL + '/api/health-events', {
			headers,
			data: {
				companionId: EIN,
				type: 'vet_visit',
				title: 'Annual',
				occurredAt: '2019-05-01T09:00:00Z'
			}
		});
		expect(res.status()).toBe(201);
		const { id } = await res.json();
		expect(id).toBeTruthy();

		// Read back by date filter rather than events[0]: the seed data already
		// carries a more recent health event for EIN (see demo-seed.ts), so a
		// historical 2019 record won't sort first in the unfiltered list.
		const readBack = await asMember.request.get(
			app.server.baseURL + `/api/health-events?companionId=${EIN}&date=2019-05-01`,
			{ headers }
		);
		expect(readBack.status()).toBe(200);
		const { events } = await readBack.json();
		expect(events).toHaveLength(1);
		expect(events[0].id).toBe(id);
		expect(events[0].title).toBe('Annual');

		const badType = await asMember.request.post(app.server.baseURL + '/api/health-events', {
			headers,
			data: { companionId: EIN, type: 'nope', title: 'x' }
		});
		expect(badType.status()).toBe(400);
		expect((await badType.json()).code).toBe('invalidType');

		const emptyTitle = await asMember.request.post(app.server.baseURL + '/api/health-events', {
			headers,
			data: { companionId: EIN, type: 'other', title: '' }
		});
		expect(emptyTitle.status()).toBe(400);
		expect((await emptyTitle.json()).code).toBe('titleRequired');

		// An absent title (vs. an empty one) must yield the same stable code,
		// not fall through to the generic invalidBody.
		const missingTitle = await asMember.request.post(app.server.baseURL + '/api/health-events', {
			headers,
			data: { companionId: EIN, type: 'other' }
		});
		expect(missingTitle.status()).toBe(400);
		expect((await missingTitle.json()).code).toBe('titleRequired');

		const badOccurredAt = await asMember.request.post(app.server.baseURL + '/api/health-events', {
			headers,
			data: { companionId: EIN, type: 'other', title: 'x', occurredAt: 'not-a-date' }
		});
		expect(badOccurredAt.status()).toBe(400);
		expect((await badOccurredAt.json()).code).toBe('invalidOccurredAt');

		const writeRaw = await createToken(asMember, 'Health write bot', '/settings', 'write');
		const writeGet = await asMember.request.get(
			app.server.baseURL + `/api/health-events?companionId=${EIN}`,
			{ headers: { Authorization: `Bearer ${writeRaw}` } }
		);
		expect(writeGet.status()).toBe(403);
		expect((await writeGet.json()).code).toBe('writeScopeReadOnly');
	});

	test('weight endpoint creates and reads back an entry; validates weight/unit/recordedAt', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Scale bot');
		const headers = { Authorization: `Bearer ${raw}` };

		const res = await asMember.request.post(app.server.baseURL + '/api/weight', {
			headers,
			data: { companionId: EIN, weight: 12.4, unit: 'kg', recordedAt: '2020-01-01T00:00:00Z' }
		});
		expect(res.status()).toBe(201);
		const { id } = await res.json();
		expect(id).toBeTruthy();

		const readBack = await asMember.request.get(
			app.server.baseURL + `/api/weight?companionId=${EIN}`,
			{ headers }
		);
		expect(readBack.status()).toBe(200);
		// Find by id rather than assume entries[0]: /api/weight has no date
		// filter (unlike /api/health-events), and the seed data already
		// carries more recent weight entries for EIN (see demo-seed.ts) that
		// sort ahead of our historical 2020-01-01 record.
		const { entries } = await readBack.json();
		const created = entries.find((e: { id: string }) => e.id === id);
		expect(created?.weight).toBe(12.4);

		const badWeight = await asMember.request.post(app.server.baseURL + '/api/weight', {
			headers,
			data: { companionId: EIN, weight: -3, unit: 'kg' }
		});
		expect(badWeight.status()).toBe(400);
		expect((await badWeight.json()).code).toBe('invalidWeight');

		const badUnit = await asMember.request.post(app.server.baseURL + '/api/weight', {
			headers,
			data: { companionId: EIN, weight: 5, unit: 'stone' }
		});
		expect(badUnit.status()).toBe(400);
		expect((await badUnit.json()).code).toBe('invalidUnit');

		const badRecordedAt = await asMember.request.post(app.server.baseURL + '/api/weight', {
			headers,
			data: { companionId: EIN, weight: 5, unit: 'kg', recordedAt: 'not-a-date' }
		});
		expect(badRecordedAt.status()).toBe(400);
		expect((await badRecordedAt.json()).code).toBe('invalidRecordedAt');

		// An otherwise-valid body carrying an unknown key is rejected outright
		// (schema is .strict()), not silently accepted with the extra key ignored.
		const bogusKey = await asMember.request.post(app.server.baseURL + '/api/weight', {
			headers,
			data: { companionId: EIN, weight: 5, unit: 'kg', bogusField: 1 }
		});
		expect(bogusKey.status()).toBe(400);
		expect((await bogusKey.json()).code).toBe('invalidBody');

		const writeRaw = await createToken(asMember, 'Scale write bot', '/settings', 'write');
		const writeGet = await asMember.request.get(
			app.server.baseURL + `/api/weight?companionId=${EIN}`,
			{ headers: { Authorization: `Bearer ${writeRaw}` } }
		);
		expect(writeGet.status()).toBe(403);
		expect((await writeGet.json()).code).toBe('writeScopeReadOnly');
	});

	test('log update and delete; write-scope and caretaker tokens get 403', async ({
		asMember,
		asCaretaker,
		app
	}) => {
		const raw = await createToken(asMember, 'Log edit bot');
		const auth = { Authorization: `Bearer ${raw}` };
		const created = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers: auth,
			data: { companionId: EIN, type: 'walk', notes: 'Morning walk', durationMinutes: 30 }
		});
		expect(created.status()).toBe(201);
		const [id] = (await created.json()).ids;
		const url = app.server.baseURL + `/api/logs/${id}`;

		const patch = (headers: Record<string, string>, data: Record<string, unknown>) =>
			asMember.request.patch(url, { headers, data });

		const patched = await patch(auth, { notes: '  Evening walk  ', durationMinutes: null });
		expect(patched.status()).toBe(200);
		const body = await patched.json();
		expect(body.id).toBe(id);
		expect(body.type).toBe('walk');
		expect(body.notes).toBe('Evening walk');
		expect(body.durationMinutes).toBeNull();

		const badDuration = await patch(auth, { durationMinutes: 481 });
		expect(badDuration.status()).toBe(400);
		expect((await badDuration.json()).code).toBe('invalidDuration');

		const badField = await patch(auth, { type: 'meal' });
		expect(badField.status()).toBe(400);

		const writeRaw = await createToken(asMember, 'Log edit write bot', '/settings', 'write');
		const writeAuth = { Authorization: `Bearer ${writeRaw}` };
		const writePatch = await patch(writeAuth, { notes: 'x' });
		expect(writePatch.status()).toBe(403);
		expect((await writePatch.json()).code).toBe('writeScopeReadOnly');
		const writeDel = await bearerCall('DELETE', url, { headers: writeAuth });
		expect(writeDel.status()).toBe(403);
		expect((await writeDel.json()).code).toBe('writeScopeReadOnly');

		const careRaw = await createToken(asCaretaker, 'Log edit care bot', '/care/settings');
		const careAuth = { Authorization: `Bearer ${careRaw}` };
		const carePatch = await patch(careAuth, { notes: 'x' });
		expect(carePatch.status()).toBe(403);
		expect((await carePatch.json()).code).toBe('forbidden');
		const careDel = await bearerCall('DELETE', url, { headers: careAuth });
		expect(careDel.status()).toBe(403);
		expect((await careDel.json()).code).toBe('forbidden');

		const del = await bearerCall('DELETE', url, { headers: auth });
		expect(del.status()).toBe(204);

		const readBack = await asMember.request.get(
			app.server.baseURL + `/api/logs?companionId=${EIN}`,
			{ headers: auth }
		);
		const { events } = await readBack.json();
		expect(events.some((e: { id: string }) => e.id === id)).toBe(false);

		// Not idempotent: a retry after a lost response gets 404.
		const again = await bearerCall('DELETE', url, { headers: auth });
		expect(again.status()).toBe(404);
		expect((await again.json()).code).toBe('notFound');
		const patchGone = await patch(auth, { notes: 'x' });
		expect(patchGone.status()).toBe(404);
	});

	test('log update rejects a duration on an activity that takes none', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Log duration bot');
		const headers = { Authorization: `Bearer ${raw}` };
		const create = async (data: Record<string, unknown>) => {
			const res = await asMember.request.post(app.server.baseURL + '/api/logs', {
				headers,
				data: { companionId: EIN, ...data }
			});
			expect(res.status()).toBe(201);
			return (await res.json()).ids[0] as string;
		};
		const patch = (id: string, data: Record<string, unknown>) =>
			asMember.request.patch(app.server.baseURL + `/api/logs/${id}`, { headers, data });

		// ca-brush has hasDuration: false, ca-scent has it on.
		const mealId = await create({ type: 'meal' });
		const brushId = await create({ type: 'other', customActivityId: 'ca-brush' });
		for (const id of [mealId, brushId]) {
			const rejected = await patch(id, { notes: 'not saved', durationMinutes: 30 });
			expect(rejected.status()).toBe(400);
			expect((await rejected.json()).code).toBe('invalidDuration');

			// Clearing is fine, and the rejected call above wrote nothing.
			const cleared = await patch(id, { durationMinutes: null });
			expect(cleared.status()).toBe(200);
			expect(await cleared.json()).toMatchObject({ notes: null, durationMinutes: null });
		}

		const scentId = await create({ type: 'other', customActivityId: 'ca-scent' });
		const allowed = await patch(scentId, { durationMinutes: 25 });
		expect(allowed.status()).toBe(200);
		expect((await allowed.json()).durationMinutes).toBe(25);
	});

	test('log update and delete read as 404 for an event on an archived companion', async ({
		asMember,
		app
	}) => {
		const name = 'Archived Log Dog';
		const companionId = await createCompanionViaUi(asMember, name);
		try {
			const raw = await createToken(asMember, 'Archived log bot');
			const headers = { Authorization: `Bearer ${raw}` };
			const created = await asMember.request.post(app.server.baseURL + '/api/logs', {
				headers,
				data: { companionId, type: 'walk' }
			});
			expect(created.status()).toBe(201);
			const [id] = (await created.json()).ids;
			archiveCompanion(app.dataDir, companionId);

			// Same answer as an id that doesn't exist, so ids can't be probed.
			const bodies: unknown[] = [];
			for (const eventId of [id, 'no-such-event']) {
				const url = app.server.baseURL + `/api/logs/${eventId}`;
				const patched = await asMember.request.patch(url, { headers, data: { notes: 'x' } });
				expect(patched.status()).toBe(404);
				const deleted = await bearerCall('DELETE', url, { headers });
				expect(deleted.status()).toBe(404);
				bodies.push(await patched.json(), await deleted.json());
			}
			expect(bodies[0]).toMatchObject({ code: 'notFound' });
			for (const body of bodies) expect(body).toEqual(bodies[0]);
		} finally {
			deleteCompanionByName(app.dataDir, name);
		}
	});

	test('journal photo upload takes a raw body from a client with no Origin', async ({
		asMember,
		asCaretaker,
		app
	}) => {
		const raw = await createToken(asMember, 'Journal photo bot');
		const date = '2020-03-04';
		const upload = async (
			token: string,
			query: string,
			body: Buffer = PNG_BYTES,
			type = 'image/png'
		) => {
			// A cookie-less context sends no Origin, like curl or a device.
			const ctx = await pwRequest.newContext();
			try {
				const res = await ctx.post(app.server.baseURL + `/api/journal/photos?${query}`, {
					headers: { Authorization: `Bearer ${token}`, 'Content-Type': type },
					data: body
				});
				return { status: res.status(), json: await res.json() };
			} finally {
				await ctx.dispose();
			}
		};

		const ok = await upload(
			raw,
			`companionId=${EIN}&date=${date}&caption=${encodeURIComponent('Walk map')}&filename=map.png`
		);
		expect(ok.status).toBe(201);
		expect(ok.json).toMatchObject({
			companionId: EIN,
			date,
			mediaType: 'photo',
			status: 'ready',
			caption: 'Walk map'
		});
		expect(ok.json.url).toMatch(new RegExp(`^/api/photos/journal/${EIN}/${date}/.+\\.jpg$`));

		const listed = await asMember.request.get(
			app.server.baseURL + `/api/companions/${EIN}/journal/${date}/photos`
		);
		const { photos } = await listed.json();
		expect(photos.some((p: { id: string }) => p.id === ok.json.id)).toBe(true);

		const writeRaw = await createToken(asMember, 'Journal photo write bot', '/settings', 'write');
		expect((await upload(writeRaw, `companionId=${EIN}&date=${date}`)).status).toBe(201);

		const noCompanion = await upload(raw, `date=${date}`);
		expect(noCompanion.status).toBe(400);
		expect(noCompanion.json.code).toBe('noCompanions');

		const badType = await upload(
			raw,
			`companionId=${EIN}&date=${date}`,
			Buffer.from('hello'),
			'application/pdf'
		);
		expect(badType.status).toBe(400);
		expect(badType.json.code).toBe('invalidFileType');

		const empty = await upload(raw, `companionId=${EIN}&date=${date}`, Buffer.alloc(0));
		expect(empty.status).toBe(400);
		expect(empty.json.code).toBe('noFileProvided');

		// A rejected file must not leave an empty entry for the day.
		const rejectedDate = '2020-03-05';
		for (const [body, type] of [
			[Buffer.from('hello'), 'application/pdf'],
			[Buffer.alloc(0), 'image/png']
		] as const) {
			const rejected = await upload(raw, `companionId=${EIN}&date=${rejectedDate}`, body, type);
			expect(rejected.status).toBe(400);
		}
		const entry = await asMember.request.get(
			app.server.baseURL + `/api/journal?companionId=${EIN}&date=${rejectedDate}`,
			{ headers: { Authorization: `Bearer ${raw}` } }
		);
		expect((await entry.json()).entry).toBeNull();

		// The Content-Type is case-insensitive, a missing filename stays null and
		// a long one is cut.
		const nameDate = '2020-03-06';
		const query = `companionId=${EIN}&date=${nameDate}`;
		const unnamed = await upload(raw, query, PNG_BYTES, 'Image/PNG');
		expect(unnamed.status).toBe(201);
		const named = await upload(raw, `${query}&filename=${'a'.repeat(300)}`);
		expect(named.status).toBe(201);
		const sqlite = new Database(path.join(app.dataDir, 'einvault.db'));
		try {
			const originalName = (id: string) =>
				sqlite.prepare('SELECT original_name FROM media WHERE id = ?').pluck().get(id);
			expect(originalName(unnamed.json.id)).toBeNull();
			expect(originalName(named.json.id)).toBe('a'.repeat(255));
		} finally {
			sqlite.close();
		}

		// Caretakers may only add to today's entry, as on the care page.
		const careRaw = await createToken(asCaretaker, 'Journal photo care bot', '/care/settings');
		const careOld = await upload(careRaw, `companionId=${EIN}&date=${date}`);
		expect(careOld.status).toBe(403);
		expect(careOld.json.code).toBe('forbidden');

		// An unknown companion and an archived one read the same.
		const name = 'Archived Photo Dog';
		const archivedId = await createCompanionViaUi(asMember, name);
		try {
			archiveCompanion(app.dataDir, archivedId);
			for (const id of [archivedId, 'no-such-companion']) {
				const member = await upload(raw, `companionId=${id}&date=${date}`);
				expect(member.status).toBe(400);
				expect(member.json.code).toBe('noTargets');
				const caretaker = await upload(careRaw, `companionId=${id}`);
				expect(caretaker.status).toBe(403);
				expect(caretaker.json.code).toBe('notAssigned');
			}
		} finally {
			deleteCompanionByName(app.dataDir, name);
		}
	});

	test('weight delete removes an entry; write-scope and caretaker tokens get 403', async ({
		asMember,
		asCaretaker,
		app
	}) => {
		const raw = await createToken(asMember, 'Scale delete bot');
		const auth = { Authorization: `Bearer ${raw}` };
		const created = await asMember.request.post(app.server.baseURL + '/api/weight', {
			headers: auth,
			data: { companionId: EIN, weight: 7.5, unit: 'kg', recordedAt: '2020-01-02T00:00:00Z' }
		});
		expect(created.status()).toBe(201);
		const { id } = await created.json();
		const url = app.server.baseURL + `/api/weight/${id}`;

		const writeRaw = await createToken(asMember, 'Scale delete write bot', '/settings', 'write');
		const writeDel = await bearerCall('DELETE', url, {
			headers: { Authorization: `Bearer ${writeRaw}` }
		});
		expect(writeDel.status()).toBe(403);
		expect((await writeDel.json()).code).toBe('writeScopeReadOnly');

		const careRaw = await createToken(asCaretaker, 'Scale delete care bot', '/care/settings');
		const careDel = await bearerCall('DELETE', url, {
			headers: { Authorization: `Bearer ${careRaw}` }
		});
		expect(careDel.status()).toBe(403);
		expect((await careDel.json()).code).toBe('forbidden');

		const del = await bearerCall('DELETE', url, { headers: auth });
		expect(del.status()).toBe(204);

		const readBack = await asMember.request.get(
			app.server.baseURL + `/api/weight?companionId=${EIN}`,
			{ headers: auth }
		);
		const { entries } = await readBack.json();
		expect(entries.some((e: { id: string }) => e.id === id)).toBe(false);

		// Not idempotent: a retry after a lost response gets 404.
		const again = await bearerCall('DELETE', url, { headers: auth });
		expect(again.status()).toBe(404);
		expect((await again.json()).code).toBe('notFound');
	});

	test('reminders endpoint lists due reminders by default and all with status=all', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Reminder bot');
		const headers = { Authorization: `Bearer ${raw}` };

		// Default status=due: every returned reminder is not yet completed.
		const due = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}`,
			{ headers }
		);
		expect(due.status()).toBe(200);
		const { reminders: dueReminders } = await due.json();
		expect(Array.isArray(dueReminders)).toBe(true);
		for (const reminder of dueReminders) {
			expect(reminder.completedAt).toBeNull();
		}

		// status=all may additionally include completed reminders.
		const all = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}&status=all`,
			{ headers }
		);
		expect(all.status()).toBe(200);
		expect(Array.isArray((await all.json()).reminders)).toBe(true);

		// No companionId: lists across every companion the token user may access.
		const allCompanions = await asMember.request.get(app.server.baseURL + '/api/reminders', {
			headers
		});
		expect(allCompanions.status()).toBe(200);
		expect(Array.isArray((await allCompanions.json()).reminders)).toBe(true);

		// Write-scope token cannot read reminders back.
		const writeRaw = await createToken(asMember, 'Reminder write bot', '/settings', 'write');
		const writeGet = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}`,
			{ headers: { Authorization: `Bearer ${writeRaw}` } }
		);
		expect(writeGet.status()).toBe(403);
		expect((await writeGet.json()).code).toBe('writeScopeReadOnly');

		// Unknown status value is rejected with a stable code (spec declares an enum).
		const bogusStatus = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}&status=bogus`,
			{ headers }
		);
		expect(bogusStatus.status()).toBe(400);
		expect((await bogusStatus.json()).code).toBe('invalidStatus');
	});

	test('complete endpoint marks a reminder done; guards double-complete and unknown ids', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Reminder complete bot');
		const headers = { Authorization: `Bearer ${raw}` };

		// There are no seeded incomplete reminders for EIN, so create one-off
		// reminders via the app's own form (same UI a member would use), then
		// discover their ids through the read endpoint under test above.
		async function addOneOffReminder(title: string) {
			await asMember.goto(`/${EIN}/reminders`);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			await asMember.locator('#title').fill(title);
			await asMember.locator('#dueAt').fill('2099-01-15T10:00');
			await asMember.getByRole('button', { name: 'Save Reminder' }).click();
			await expect(asMember.getByRole('button', { name: 'Save Reminder' })).toHaveCount(0, {
				timeout: 8_000
			});
		}

		async function findReminderId(title: string): Promise<string> {
			const res = await asMember.request.get(
				app.server.baseURL + `/api/reminders?companionId=${EIN}`,
				{ headers }
			);
			const { reminders } = await res.json();
			const match = reminders.find((r: { title: string }) => r.title === title);
			expect(match).toBeTruthy();
			return match.id;
		}

		await addOneOffReminder('Api complete one-off');
		const id = await findReminderId('Api complete one-off');

		const complete = await bearerCall(
			'POST',
			app.server.baseURL + `/api/reminders/${id}/complete`,
			{ headers }
		);
		expect(complete.status()).toBe(200);
		const body = await complete.json();
		expect(body.id).toBe(id);
		expect(body.completedAt).toBeTruthy();
		expect(body.nextReminderId).toBeNull();

		// Completing the same (now-completed) reminder again → 409.
		const again = await bearerCall('POST', app.server.baseURL + `/api/reminders/${id}/complete`, {
			headers
		});
		expect(again.status()).toBe(409);
		expect((await again.json()).code).toBe('alreadyCompleted');

		// Unknown id → 404, same shape as the not-owned case (no enumeration oracle).
		const unknown = await bearerCall(
			'POST',
			app.server.baseURL + '/api/reminders/does-not-exist/complete',
			{ headers }
		);
		expect(unknown.status()).toBe(404);
		expect((await unknown.json()).code).toBe('notFound');

		// A write-scope token may still complete — complete is a write. Uses a
		// fresh reminder since the first is now completed.
		await addOneOffReminder('Api complete write-scope');
		const secondId = await findReminderId('Api complete write-scope');
		const writeRaw = await createToken(
			asMember,
			'Reminder complete write bot',
			'/settings',
			'write'
		);
		const writeComplete = await bearerCall(
			'POST',
			app.server.baseURL + `/api/reminders/${secondId}/complete`,
			{ headers: { Authorization: `Bearer ${writeRaw}` } }
		);
		expect(writeComplete.status()).toBe(200);
	});

	test('complete endpoint spawns the next occurrence for a recurring reminder', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Reminder recurring bot');
		const headers = { Authorization: `Bearer ${raw}` };

		// Create a recurring reminder via the app's own form (same UI a member
		// would use), then discover its id through the read endpoint.
		await asMember.goto(`/${EIN}/reminders`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Add Reminder' }).click();
		await asMember.locator('#title').fill('Api complete recurring');
		await asMember.locator('#dueAt').fill('2099-01-15T10:00');
		await asMember.locator('#add-isRecurring').check();
		await asMember.locator('#add-recurrenceInterval').fill('1');
		await asMember.locator('select[name="recurrenceUnit"]').selectOption('day');
		await asMember.getByRole('button', { name: 'Save Reminder' }).click();
		await expect(asMember.getByRole('button', { name: 'Save Reminder' })).toHaveCount(0, {
			timeout: 8_000
		});

		const listRes = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}`,
			{ headers }
		);
		const { reminders } = await listRes.json();
		const match = reminders.find((r: { title: string }) => r.title === 'Api complete recurring');
		expect(match).toBeTruthy();
		const id = match.id;

		const done = await bearerCall('POST', app.server.baseURL + `/api/reminders/${id}/complete`, {
			headers
		});
		expect(done.status()).toBe(200);
		const body = await done.json();
		expect(typeof body.nextReminderId).toBe('string'); // spawned the next occurrence

		// The spawned occurrence shows up in a fresh due-list read.
		const after = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}`,
			{ headers }
		);
		const ids = (await after.json()).reminders.map((r: { id: string }) => r.id);
		expect(ids).toContain(body.nextReminderId);
	});

	test('skip endpoint resolves a recurring reminder and spawns the next occurrence', async ({
		asMember,
		app
	}) => {
		const raw = await createToken(asMember, 'Reminder skip bot');
		const headers = { Authorization: `Bearer ${raw}` };

		// Create a recurring reminder via the app's own form, then discover its
		// id through the read endpoint (mirrors the complete-endpoint recurring test).
		await asMember.goto(`/${EIN}/reminders`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Add Reminder' }).click();
		await asMember.locator('#title').fill('Api skip recurring');
		await asMember.locator('#dueAt').fill('2099-01-15T10:00');
		await asMember.locator('#add-isRecurring').check();
		await asMember.locator('#add-recurrenceInterval').fill('1');
		await asMember.locator('select[name="recurrenceUnit"]').selectOption('day');
		await asMember.getByRole('button', { name: 'Save Reminder' }).click();
		await expect(asMember.getByRole('button', { name: 'Save Reminder' })).toHaveCount(0, {
			timeout: 8_000
		});

		const listRes = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}`,
			{ headers }
		);
		const { reminders } = await listRes.json();
		const match = reminders.find((r: { title: string }) => r.title === 'Api skip recurring');
		expect(match).toBeTruthy();
		const id = match.id;

		const skip = await bearerCall('POST', app.server.baseURL + `/api/reminders/${id}/skip`, {
			headers
		});
		expect(skip.status()).toBe(200);
		const body = await skip.json();
		expect(body.id).toBe(id);
		expect(body.skippedAt).toBeTruthy();
		expect(typeof body.nextReminderId).toBe('string'); // spawned the next occurrence

		// The outcome is visible via a status=all read.
		const after = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}&status=all`,
			{ headers }
		);
		const afterReminders = (await after.json()).reminders;
		const skipped = afterReminders.find((r: { id: string }) => r.id === id);
		expect(skipped).toBeTruthy();
		expect(skipped.outcome).toBe('skipped');

		// Skipping the same (now-resolved) reminder again → 409.
		const again = await bearerCall('POST', app.server.baseURL + `/api/reminders/${id}/skip`, {
			headers
		});
		expect(again.status()).toBe(409);
		expect((await again.json()).code).toBe('alreadyCompleted');
	});

	test('skip endpoint rejects a non-recurring reminder with 400', async ({ asMember, app }) => {
		const raw = await createToken(asMember, 'Reminder skip non-recurring bot');
		const headers = { Authorization: `Bearer ${raw}` };

		await asMember.goto(`/${EIN}/reminders`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Add Reminder' }).click();
		await asMember.locator('#title').fill('Api skip one-off');
		await asMember.locator('#dueAt').fill('2099-01-15T10:00');
		await asMember.getByRole('button', { name: 'Save Reminder' }).click();
		await expect(asMember.getByRole('button', { name: 'Save Reminder' })).toHaveCount(0, {
			timeout: 8_000
		});

		const listRes = await asMember.request.get(
			app.server.baseURL + `/api/reminders?companionId=${EIN}`,
			{ headers }
		);
		const { reminders } = await listRes.json();
		const match = reminders.find((r: { title: string }) => r.title === 'Api skip one-off');
		expect(match).toBeTruthy();

		const skip = await bearerCall('POST', app.server.baseURL + `/api/reminders/${match.id}/skip`, {
			headers
		});
		expect(skip.status()).toBe(400);
		expect((await skip.json()).code).toBe('notRecurring');
	});

	test('shifts endpoint: admin sees all, caretaker sees only their own, write-scope is forbidden', async ({
		asAdmin,
		asCaretaker,
		app
	}) => {
		// Admin (full scope): the caretaker's active seeded shift is visible.
		const adminRaw = await createToken(asAdmin, 'Shift admin bot', '/settings');
		const adminRes = await asAdmin.request.get(app.server.baseURL + '/api/shifts', {
			headers: { Authorization: `Bearer ${adminRaw}` }
		});
		expect(adminRes.status()).toBe(200);
		const { shifts: adminShifts } = await adminRes.json();
		expect(Array.isArray(adminShifts)).toBe(true);
		expect(adminShifts.some((s: { userId: string }) => s.userId === SEED.caretaker.id)).toBe(true);

		// Caretaker (full scope): every returned shift belongs to the caretaker
		// themselves — never another user's shift.
		const careRaw = await createToken(asCaretaker, 'Shift care bot', '/care/settings');
		const careRes = await asCaretaker.request.get(app.server.baseURL + '/api/shifts', {
			headers: { Authorization: `Bearer ${careRaw}` }
		});
		expect(careRes.status()).toBe(200);
		const { shifts: careShifts } = await careRes.json();
		expect(Array.isArray(careShifts)).toBe(true);
		expect(careShifts.length).toBeGreaterThan(0);
		for (const shift of careShifts) {
			expect(shift.userId).toBe(SEED.caretaker.id);
		}

		// Write-scope token cannot read shifts back.
		const writeRaw = await createToken(asAdmin, 'Shift write bot', '/settings', 'write');
		const writeRes = await asAdmin.request.get(app.server.baseURL + '/api/shifts', {
			headers: { Authorization: `Bearer ${writeRaw}` }
		});
		expect(writeRes.status()).toBe(403);
		expect((await writeRes.json()).code).toBe('writeScopeReadOnly');
	});

	test('users endpoint: admin sees everyone, member excludes admins, caretaker sees only self', async ({
		asAdmin,
		asMember,
		asCaretaker,
		app
	}) => {
		// Admin (full scope): the whole roster, including the admin and the caretaker.
		const adminRaw = await createToken(asAdmin, 'Users admin bot', '/settings');
		const adminRes = await asAdmin.request.get(app.server.baseURL + '/api/users', {
			headers: { Authorization: `Bearer ${adminRaw}` }
		});
		expect(adminRes.status()).toBe(200);
		const { users: adminUsers } = await adminRes.json();
		expect(Array.isArray(adminUsers)).toBe(true);
		expect(adminUsers.some((u: { role: string }) => u.role === 'admin')).toBe(true);
		expect(adminUsers.some((u: { role: string }) => u.role === 'caretaker')).toBe(true);

		// Belt-and-suspenders leakage guard: no sensitive column ever reaches the
		// wire, independent of the toApiUser drift test.
		for (const u of adminUsers) {
			expect(u).not.toHaveProperty('passwordHash');
			expect(u).not.toHaveProperty('email');
			expect(u).not.toHaveProperty('totpSecret');
			expect(u).not.toHaveProperty('phone');
		}
		// Admin keeps the full roster, including usernames.
		expect(adminUsers.every((u: { username?: string }) => typeof u.username === 'string')).toBe(
			true
		);

		// Member (full scope): everyone except admins, and no `username` (the
		// login identifier) on any row — a member gets the reduced
		// toApiUserPublic shape.
		const memberRaw = await createToken(asMember, 'Users member bot', '/settings');
		const memberRes = await asMember.request.get(app.server.baseURL + '/api/users', {
			headers: { Authorization: `Bearer ${memberRaw}` }
		});
		expect(memberRes.status()).toBe(200);
		const { users: memberUsers } = await memberRes.json();
		expect(Array.isArray(memberUsers)).toBe(true);
		expect(memberUsers.length).toBeGreaterThan(0);
		expect(memberUsers.some((u: { role: string }) => u.role === 'admin')).toBe(false);
		for (const u of memberUsers) {
			expect(u.username).toBeUndefined();
			expect(typeof u.displayName).toBe('string');
		}

		// Caretaker (full scope): exactly one entry, themselves, and their own
		// username is still present (only members lose it).
		const careRaw = await createToken(asCaretaker, 'Users care bot', '/care/settings');
		const careRes = await asCaretaker.request.get(app.server.baseURL + '/api/users', {
			headers: { Authorization: `Bearer ${careRaw}` }
		});
		expect(careRes.status()).toBe(200);
		const { users: careUsers } = await careRes.json();
		expect(careUsers).toHaveLength(1);
		expect(careUsers[0].id).toBe(SEED.caretaker.id);
		expect(typeof careUsers[0].username).toBe('string');

		// Write-scope token cannot read users back.
		const writeRaw = await createToken(asAdmin, 'Users write bot', '/settings', 'write');
		const writeRes = await asAdmin.request.get(app.server.baseURL + '/api/users', {
			headers: { Authorization: `Bearer ${writeRaw}` }
		});
		expect(writeRes.status()).toBe(403);
		expect((await writeRes.json()).code).toBe('writeScopeReadOnly');
	});

	test('users endpoint paginates with limit/offset and rejects invalid pagination', async ({
		asAdmin,
		app
	}) => {
		const adminRaw = await createToken(asAdmin, 'Users pagination bot', '/settings');
		const get = (query: string) =>
			asAdmin.request.get(app.server.baseURL + `/api/users${query}`, {
				headers: { Authorization: `Bearer ${adminRaw}` }
			});

		const limited = await get('?limit=1');
		expect(limited.status()).toBe(200);
		const limitedBody = await limited.json();
		expect(limitedBody.users).toHaveLength(1);
		expect(limitedBody.hasMore).toBe(true);

		const full = await get('?limit=200');
		expect(full.status()).toBe(200);
		expect((await full.json()).hasMore).toBe(false);

		const zero = await get('?limit=0');
		expect(zero.status()).toBe(400);
		expect((await zero.json()).code).toBe('invalidPagination');

		const nonNumeric = await get('?limit=abc');
		expect(nonNumeric.status()).toBe(400);
		expect((await nonNumeric.json()).code).toBe('invalidPagination');
	});

	test('caretaker token may write today’s journal but not a past date', async ({
		asCaretaker,
		app
	}) => {
		const raw = await createToken(asCaretaker, 'Care journal bot', '/care/settings');
		const headers = { Authorization: `Bearer ${raw}` };

		// Today's entry is allowed (caretaker is on shift and assigned to Ein).
		const today = await asCaretaker.request.post(app.server.baseURL + '/api/journal', {
			headers,
			data: { companionId: EIN, body: 'care journal today' }
		});
		expect(today.status()).toBe(201);

		// A past date is forbidden, matching the web editor's today-only lock.
		const past = await asCaretaker.request.post(app.server.baseURL + '/api/journal', {
			headers,
			data: { companionId: EIN, date: '2020-01-01', body: 'backdated' }
		});
		expect(past.status()).toBe(403);
		expect((await past.json()).code).toBe('forbidden');
	});

	test('caretaker token may write a health event for an assigned, on-shift companion', async ({
		asCaretaker,
		app
	}) => {
		const raw = await createToken(asCaretaker, 'Care health bot', '/care/settings');

		const res = await asCaretaker.request.post(app.server.baseURL + '/api/health-events', {
			headers: { Authorization: `Bearer ${raw}` },
			data: { companionId: EIN, type: 'vet_visit', title: 'Shift checkup' }
		});
		expect(res.status()).toBe(201);
	});

	test('caretaker token cannot create an incident', async ({ asCaretaker, app }) => {
		const raw = await createToken(asCaretaker, 'Care incident bot', '/care/settings');
		const res = await asCaretaker.request.post(app.server.baseURL + '/api/health-events', {
			headers: { Authorization: `Bearer ${raw}` },
			data: { companionId: EIN, type: 'incident', title: 'Should not exist' }
		});
		expect(res.status()).toBe(403);
		expect((await res.json()).code).toBe('forbidden');
	});

	test('caretaker token gets 403 on the incident endpoints', async ({
		asCaretaker,
		asMember,
		app
	}) => {
		const base = app.server.baseURL;
		const memberRaw = await createToken(asMember, 'Incident owner bot');
		const mh = { Authorization: `Bearer ${memberRaw}` };
		const created = await asMember.request.post(base + '/api/health-events', {
			headers: mh,
			data: { companionId: EIN, type: 'incident', title: 'Caretaker 403 probe' }
		});
		expect(created.status()).toBe(201);
		const { id } = await created.json();
		try {
			const raw = await createToken(asCaretaker, 'Care incident reader', '/care/settings');
			const headers = { Authorization: `Bearer ${raw}` };
			const list = await asCaretaker.request.get(base + `/api/health-events/${id}/updates`, {
				headers
			});
			expect(list.status()).toBe(403);
			expect((await list.json()).code).toBe('forbidden');
			const add = await asCaretaker.request.post(base + `/api/health-events/${id}/updates`, {
				headers,
				data: { body: 'nope' }
			});
			expect(add.status()).toBe(403);
			const resolve = await asCaretaker.request.post(base + `/api/health-events/${id}/resolve`, {
				headers,
				data: {}
			});
			expect(resolve.status()).toBe(403);
		} finally {
			await asMember.request.post(base + `/api/health-events/${id}/resolve`, {
				headers: mh,
				data: {}
			});
		}
	});

	test('member token creates an incident, adds an update, links a vet visit, resolves it', async ({
		asMember,
		app
	}) => {
		const base = app.server.baseURL;
		const raw = await createToken(asMember, 'Incident bot');
		const headers = { Authorization: `Bearer ${raw}` };
		const create = await asMember.request.post(base + '/api/health-events', {
			headers,
			data: { companionId: EIN, type: 'incident', title: 'Api limp', severity: 'mild' }
		});
		expect(create.status()).toBe(201);
		const { id } = await create.json();
		try {
			// Validation: vet fields and severity misuse.
			const vet = await asMember.request.post(base + '/api/health-events', {
				headers,
				data: { companionId: EIN, type: 'incident', title: 'x', vetName: 'Dr' }
			});
			expect(vet.status()).toBe(400);
			expect((await vet.json()).code).toBe('invalidField');
			const sev = await asMember.request.post(base + '/api/health-events', {
				headers,
				data: { companionId: EIN, type: 'vet_visit', title: 'x', severity: 'mild' }
			});
			expect(sev.status()).toBe(400);
			expect((await sev.json()).code).toBe('invalidSeverity');

			const read = await asMember.request.get(
				base + `/api/health-events?companionId=${EIN}&limit=50`,
				{ headers }
			);
			const found = (await read.json()).events.find((e: { id: string }) => e.id === id);
			expect(found.severity).toBe('mild');
			expect(found.resolvedAt).toBeNull();

			const up = await asMember.request.post(base + `/api/health-events/${id}/updates`, {
				headers,
				data: { body: 'Walking better', severity: 'moderate' }
			});
			expect(up.status()).toBe(201);
			const update = await up.json();
			expect(update.body).toBe('Walking better');
			const patched = await asMember.request.patch(
				base + `/api/health-events/${id}/updates/${update.id}`,
				{ headers, data: { body: 'Walking much better' } }
			);
			expect(patched.status()).toBe(200);
			const pj = await patched.json();
			expect(pj.body).toBe('Walking much better');
			expect(pj.severity).toBe('moderate');
			const ups = await asMember.request.get(base + `/api/health-events/${id}/updates`, {
				headers
			});
			expect((await ups.json()).updates).toHaveLength(1);

			const visit = await asMember.request.post(base + '/api/health-events', {
				headers,
				data: { companionId: EIN, type: 'vet_visit', title: 'Limp checkup' }
			});
			const visitId = (await visit.json()).id;
			const link = await asMember.request.post(base + `/api/health-events/${id}/links`, {
				headers,
				data: { healthEventId: visitId }
			});
			expect(link.status()).toBe(201);
			// An incident cannot link to an incident.
			const bad = await asMember.request.post(base + `/api/health-events/${id}/links`, {
				headers,
				data: { healthEventId: id }
			});
			expect(bad.status()).toBe(400);
			const links = await asMember.request.get(base + `/api/health-events/${id}/links`, {
				headers
			});
			expect((await links.json()).links.map((l: { id: string }) => l.id)).toEqual([visitId]);
			const unlink = await bearerCall(
				'DELETE',
				base + `/api/health-events/${id}/links?healthEventId=${visitId}`,
				{ headers }
			);
			expect(unlink.status()).toBe(204);

			const del = await bearerCall(
				'DELETE',
				base + `/api/health-events/${id}/updates/${update.id}`,
				{ headers }
			);
			expect(del.status()).toBe(204);

			const early = await asMember.request.post(base + `/api/health-events/${id}/resolve`, {
				headers,
				data: { resolvedAt: '2000-01-01T00:00:00Z' }
			});
			expect(early.status()).toBe(400);
			expect((await early.json()).code).toBe('resolvedBeforeStart');
			const res = await asMember.request.post(base + `/api/health-events/${id}/resolve`, {
				headers,
				data: {}
			});
			expect(res.status()).toBe(200);
			expect((await res.json()).resolvedAt).not.toBeNull();
			const reopen = await asMember.request.post(base + `/api/health-events/${id}/resolve`, {
				headers,
				data: { resolvedAt: null }
			});
			expect((await reopen.json()).resolvedAt).toBeNull();
		} finally {
			// The API has no health-event DELETE; resolving keeps the banner off other specs.
			await asMember.request.post(base + `/api/health-events/${id}/resolve`, {
				headers,
				data: {}
			});
		}
	});

	test('admin revokes a member’s API access; tokens 401 until re-granted', async ({
		asMember,
		asAdmin,
		app
	}) => {
		const raw = await createToken(asMember, 'Access test');

		// Sanity: token works.
		const ok = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers: { Authorization: `Bearer ${raw}` },
			data: { companionId: EIN, type: 'play' }
		});
		expect(ok.status()).toBe(201);

		// Admin revokes API access for the member (jet) via the users Manage drawer.
		await asAdmin.goto('/admin/users');
		await waitForHydration(asAdmin);
		const row = asAdmin.locator('div.px-6.py-4').filter({ hasText: 'jet' });
		await expect(row).toBeVisible({ timeout: 6_000 });
		await row.getByRole('button', { name: /manage/i }).click();
		await asAdmin.getByRole('button', { name: 'Revoke API access' }).click();
		await expect(asAdmin.getByRole('button', { name: 'Grant API access' })).toBeVisible();

		// Existing token now 401s…
		const blocked = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers: { Authorization: `Bearer ${raw}` },
			data: { companionId: EIN, type: 'play' }
		});
		expect(blocked.status()).toBe(401);

		// …and the member's settings card shows the revoked notice.
		await asMember.goto('/settings');
		await waitForHydration(asMember);
		await expect(asMember.getByText(/revoked your API access/)).toBeVisible();

		// A grant/revoke notification email reached the fake SMTP sink if the
		// member has an email configured; the seeded member may not, so we only
		// assert the toggle round-trip here (notification path is unit-adjacent).

		// Re-grant restores the token without recreating it.
		await asAdmin.getByRole('button', { name: 'Grant API access' }).click();
		await expect(asAdmin.getByRole('button', { name: 'Revoke API access' })).toBeVisible();

		const restored = await asMember.request.post(app.server.baseURL + '/api/logs', {
			headers: { Authorization: `Bearer ${raw}` },
			data: { companionId: EIN, type: 'play' }
		});
		expect(restored.status()).toBe(201);
	});

	test('medications: write-scope token lists them and logs a dose; alias and ended rules', async ({
		asMember,
		app
	}) => {
		const ids: string[] = [];
		try {
			const med = insertMedication(app.dataDir, {
				companionId: EIN,
				name: 'E2E Carprofen',
				dose: '1 tablet',
				instructions: 'with food'
			});
			const ended = insertMedication(app.dataDir, {
				companionId: EIN,
				name: 'E2E Old Course',
				endedOn: '2020-01-01'
			});
			ids.push(med, ended);

			const raw = await createToken(asMember, 'Med write bot', '/settings', 'write');
			const headers = { Authorization: `Bearer ${raw}` };
			const fullRaw = await createToken(asMember, 'Med full bot');
			const fullHeaders = { Authorization: `Bearer ${fullRaw}` };
			const base = app.server.baseURL;

			// A write-scope token can read the list (to discover ids): active
			// medications only, in the minimal shape.
			const list = await asMember.request.get(`${base}/api/medications?companionId=${EIN}`, {
				headers
			});
			expect(list.status()).toBe(200);
			const listed = (await list.json()).medications;
			const names = listed.map((m: { name: string }) => m.name);
			expect(names).toContain('E2E Carprofen');
			expect(names).not.toContain('E2E Old Course');
			expect(Object.keys(listed.find((m: { id: string }) => m.id === med)).sort()).toEqual([
				'active',
				'companionId',
				'id',
				'name',
				'nextDueAt'
			]);
			const writeAll = await asMember.request.get(
				`${base}/api/medications?companionId=${EIN}&status=all`,
				{ headers }
			);
			expect((await writeAll.json()).medications.map((m: { id: string }) => m.id)).not.toContain(
				ended
			);

			// A full-scope token gets ended ones too with status=all.
			const all = await asMember.request.get(
				`${base}/api/medications?companionId=${EIN}&status=all`,
				{ headers: fullHeaders }
			);
			const allMeds = (await all.json()).medications;
			expect(allMeds.find((m: { id: string }) => m.id === ended).active).toBe(false);

			const bad = await asMember.request.get(`${base}/api/medications?status=nope`, { headers });
			expect(bad.status()).toBe(400);
			expect((await bad.json()).code).toBe('invalidStatus');

			// Log a dose.
			const dose = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers,
				data: { note: 'with a treat' }
			});
			expect(dose.status()).toBe(201);
			const body = await dose.json();
			expect(body.doseId).toBeTruthy();
			expect(body.completedReminderId).toBeNull();
			expect(dosesFor(app.dataDir, med)).toHaveLength(1);

			// Ended medication: 409 medicationEnded. Unknown id: 404.
			const endedRes = await asMember.request.post(`${base}/api/medications/${ended}/doses`, {
				headers,
				data: {}
			});
			expect(endedRes.status()).toBe(409);
			expect((await endedRes.json()).code).toBe('medicationEnded');
			const unknown = await asMember.request.post(`${base}/api/medications/nope/doses`, {
				headers,
				data: {}
			});
			expect(unknown.status()).toBe(404);

			// Strict body: unknown field and array body are invalidBody; empty/{} still log.
			const unknownField = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers,
				data: { givenat: new Date().toISOString() }
			});
			expect(unknownField.status()).toBe(400);
			expect((await unknownField.json()).code).toBe('invalidBody');
			const arrayBody = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers,
				data: []
			});
			expect(arrayBody.status()).toBe(400);
			const tooLong = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers,
				data: { note: 'x'.repeat(20_001) }
			});
			expect(tooLong.status()).toBe(400);
			expect((await tooLong.json()).code).toBe('noteTooLong');
			expect(dosesFor(app.dataDir, med)).toHaveLength(1);

			// Bad status is a 400 even for an inaccessible companion.
			const badStatus = await asMember.request.get(
				`${base}/api/medications?companionId=nope&status=nope`,
				{ headers }
			);
			expect(badStatus.status()).toBe(400);

			// Bad givenAt is a stable 400.
			const badAt = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers,
				data: { givenAt: 'not-a-date' }
			});
			expect(badAt.status()).toBe(400);
			expect((await badAt.json()).code).toBe('invalidGivenAt');

			// A dose before the start date (2026-01-01) is refused.
			const early = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers,
				data: { givenAt: new Date(2025, 11, 31, 12).toISOString() }
			});
			expect(early.status()).toBe(400);
			expect((await early.json()).code).toBe('givenBeforeStart');

			// A givenAt well ahead of the server clock is refused.
			const ahead = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers,
				data: { givenAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() }
			});
			expect(ahead.status()).toBe(400);
			expect((await ahead.json()).code).toBe('givenInFuture');

			// Idempotency: a keyed retry writes one dose.
			const key = { ...headers, 'Idempotency-Key': 'med-dose-1' };
			const first = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers: key,
				data: {}
			});
			const second = await asMember.request.post(`${base}/api/medications/${med}/doses`, {
				headers: key,
				data: {}
			});
			expect((await second.json()).doseId).toBe((await first.json()).doseId);
			expect(dosesFor(app.dataDir, med)).toHaveLength(2);

			// A body-less POST (like a smart button) still logs a dose.
			const bodyless = await bearerCall('POST', `${base}/api/medications/${med}/doses`, {
				headers
			});
			expect(bodyless.status()).toBe(201);
			expect(dosesFor(app.dataDir, med)).toHaveLength(3);

			// A full-scope token sees the last dose and who gave it.
			const after = await asMember.request.get(`${base}/api/medications?companionId=${EIN}`, {
				headers: fullHeaders
			});
			const lastGiven = (await after.json()).medications.find(
				(m: { id: string }) => m.id === med
			).lastGiven;
			expect(lastGiven.at).toBeTruthy();
			expect(lastGiven.by).toBe(SEED.member.displayName);

			// A full-scope token sees the deprecated alias as markdown; write-scope has none.
			const detail = await asMember.request.get(`${base}/api/companions/${EIN}`, {
				headers: fullHeaders
			});
			const alias = (await detail.json()).companion.medicationSchedule as string;
			expect(alias.split('\n')).toContain('- E2E Carprofen, 1 tablet: with food');
			expect(alias).not.toContain('E2E Old Course');
			const listAll = await asMember.request.get(`${base}/api/companions`, {
				headers: fullHeaders
			});
			const julia = (await listAll.json()).companions.find((c: { id: string }) => c.id === JULIA);
			expect(julia.medicationSchedule).toBeNull();
		} finally {
			deleteMedications(app.dataDir, ids);
		}
	});

	test('medications: caretaker sees only active ones and can log a dose on shift', async ({
		asCaretaker,
		app
	}) => {
		const ids: string[] = [];
		try {
			const med = insertMedication(app.dataDir, { companionId: EIN, name: 'E2E Care Pill' });
			const ended = insertMedication(app.dataDir, {
				companionId: EIN,
				name: 'E2E Care Old',
				endedOn: '2020-01-01'
			});
			ids.push(med, ended);
			const raw = await createToken(asCaretaker, 'Care med bot', '/care/settings');
			const headers = { Authorization: `Bearer ${raw}` };
			const list = await asCaretaker.request.get(
				`${app.server.baseURL}/api/medications?status=all`,
				{ headers }
			);
			const names = (await list.json()).medications.map((m: { name: string }) => m.name);
			expect(names).toContain('E2E Care Pill');
			expect(names).not.toContain('E2E Care Old');

			const res = await asCaretaker.request.post(
				`${app.server.baseURL}/api/medications/${med}/doses`,
				{ headers, data: {} }
			);
			expect(res.status()).toBe(201);
			expect(dosesFor(app.dataDir, med)[0].givenBy).toBe(SEED.caretaker.id);
		} finally {
			deleteMedications(app.dataDir, ids);
		}
	});
});

// ---------------------------------------------------------------------------
// Off-shift caretaker reminder-complete: dedicated per-test server with no
// active shift (the shared worker's asCaretaker fixture is always on-shift).
// ---------------------------------------------------------------------------

interface OffShiftWorld {
	server: AppServer;
	dataDir: string;
}

const offShiftTest = base.extend<{ world: OffShiftWorld }>({
	// eslint-disable-next-line no-empty-pattern
	world: async ({}, use, testInfo) => {
		const dir = path.join(
			REPO_ROOT,
			'.test-data',
			`api-tokens-offshift-${testInfo.workerIndex}-${testInfo.testId}`
		);
		const dbPath = createSeededDbNoShift(dir);
		let server: AppServer;
		try {
			server = await startAppServer({ dbPath });
		} catch (err) {
			fs.rmSync(dir, { recursive: true, force: true });
			throw err;
		}
		await use({ server, dataDir: dir });
		await server.stop();
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

offShiftTest(
	'off-shift caretaker: completing a reminder on an unassigned companion is 404, not 403',
	async ({ world, browser }) => {
		const ctx = await browser.newContext({ baseURL: world.server.baseURL });
		const page = await ctx.newPage();
		await page.goto('/auth/login');
		await page.getByLabel('Username').fill(SEED.caretaker.username);
		await page.getByLabel('Password').fill(SEED.password);
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(page.getByLabel('Username')).toHaveCount(0, { timeout: 10_000 });

		const raw = await createToken(page, 'Offshift complete bot', '/care/settings');
		const headers = { Authorization: `Bearer ${raw}` };

		// The caretaker (faye) is off-shift on this server and is assigned only to
		// Ein, never to Edward. seed-reminder-4 belongs to Edward and isn't
		// completed, so this exercises the assignment-only pre-check: it must read
		// as 404 (not the 403 noActiveShift an off-shift caretaker would otherwise
		// get for ANY existing reminder id — which would let a token distinguish
		// "exists" from "unknown" without ever being assigned to the companion).
		const unassigned = await bearerCall(
			'POST',
			world.server.baseURL + '/api/reminders/seed-reminder-4/complete',
			{ headers }
		);
		expect(unassigned.status()).toBe(404);
		expect((await unassigned.json()).code).toBe('notFound');

		// Defense-in-depth check: a reminder on the companion the caretaker IS
		// assigned to (Ein) still passes the assignment pre-check and reaches the
		// real 403 noActiveShift — the fix must not over-mask a genuine shift error.
		const assigned = await bearerCall(
			'POST',
			world.server.baseURL + '/api/reminders/seed-reminder-1/complete',
			{ headers }
		);
		expect(assigned.status()).toBe(403);
		expect((await assigned.json()).code).toBe('noActiveShift');

		await ctx.close();
	}
);

offShiftTest(
	'off-shift caretaker: logging a medication dose is 403 noActiveShift; unassigned is 404',
	async ({ world, browser }) => {
		const ctx = await browser.newContext({ baseURL: world.server.baseURL });
		const page = await ctx.newPage();
		await page.goto('/auth/login');
		await page.getByLabel('Username').fill(SEED.caretaker.username);
		await page.getByLabel('Password').fill(SEED.password);
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(page.getByLabel('Username')).toHaveCount(0, { timeout: 10_000 });

		const raw = await createToken(page, 'Offshift med bot', '/care/settings');
		const headers = { Authorization: `Bearer ${raw}` };
		const ids: string[] = [];
		try {
			const assigned = insertMedication(world.dataDir, { companionId: EIN, name: 'Off Ein' });
			const unassigned = insertMedication(world.dataDir, {
				companionId: 'seed-comp-edward',
				name: 'Off Edward'
			});
			ids.push(assigned, unassigned);

			const res = await bearerCall(
				'POST',
				`${world.server.baseURL}/api/medications/${assigned}/doses`,
				{ headers }
			);
			expect(res.status()).toBe(403);
			expect((await res.json()).code).toBe('noActiveShift');
			expect(dosesFor(world.dataDir, assigned)).toHaveLength(0);

			const other = await bearerCall(
				'POST',
				`${world.server.baseURL}/api/medications/${unassigned}/doses`,
				{ headers }
			);
			expect(other.status()).toBe(404);
			expect((await other.json()).code).toBe('notFound');
		} finally {
			deleteMedications(world.dataDir, ids);
			await ctx.close();
		}
	}
);

test('journal photo upload over BODY_SIZE_LIMIT is 413, not noFileProvided', async ({
	browser
}, testInfo) => {
	const dir = path.join(REPO_ROOT, '.test-data', `api-tokens-body-limit-${testInfo.testId}`);
	const dbPath = createSeededDbNoShift(dir);
	let server: AppServer | undefined;
	try {
		server = await startAppServer({ dbPath, env: { BODY_SIZE_LIMIT: '1M' } });
		const { baseURL } = server;
		const ctx = await browser.newContext({ baseURL });
		const page = await ctx.newPage();
		await page.goto('/auth/login');
		await page.getByLabel('Username').fill(SEED.member.username);
		await page.getByLabel('Password').fill(SEED.password);
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(page.getByLabel('Username')).toHaveCount(0, { timeout: 10_000 });
		const raw = await createToken(page, 'Body limit bot');
		await ctx.close();

		const body = Buffer.concat([PNG_BYTES, Buffer.alloc(2 * 1024 * 1024)]);
		// node:http, since the server may answer before the body is fully sent.
		const post = (headers: Record<string, string | number>) =>
			new Promise<number | undefined>((resolve, reject) => {
				const req = http.request(
					`${baseURL}/api/journal/photos?companionId=${EIN}&date=2020-03-04`,
					{
						method: 'POST',
						headers: { Authorization: `Bearer ${raw}`, 'Content-Type': 'image/png', ...headers }
					},
					(res) => {
						res.resume();
						resolve(res.statusCode);
					}
				);
				req.on('error', reject);
				req.end(body);
			});
		expect(await post({ 'Content-Length': body.length })).toBe(413);
		expect(await post({ 'Transfer-Encoding': 'chunked' })).toBe(413);
	} finally {
		await server?.stop();
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
