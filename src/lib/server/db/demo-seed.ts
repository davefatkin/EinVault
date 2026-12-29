import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { copyFileSync, mkdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
// Import schema via a relative leaf path, NOT the `#lib/server/db` import. This module
// is loaded by the Playwright test runner (through tests/lib/seed.ts) outside
// Vite, where `#lib` and `$env` do not resolve. The live `db` instance is
// passed in by the boot caller instead, so this module pulls in no alias/$env.
import * as schema from './schema';
import type { ExpenseCategory } from '../../activityTypes';
import { localDateISO } from '../../date';

// Drizzle handle type accepted by the seed functions and the boot-only helpers.
// The app's db (passed in) and per-test sqlite dbs both satisfy it.
type SeedDb = BetterSQLite3Database<typeof schema>;

// One hash for all seed users; computed once per process (bcrypt cost 12 ~100ms).
export const SEED_PASSWORD_HASH = bcrypt.hashSync('test-password-123', 12);

export const SEED = {
	password: 'test-password-123',
	admin: { id: 'seed-spike', username: 'spike', displayName: 'Spike' },
	member: { id: 'seed-jet', username: 'jet', displayName: 'Jet' },
	caretaker: { id: 'seed-faye', username: 'faye', displayName: 'Faye' },
	resetUser: { id: 'seed-vicious', username: 'vicious', displayName: 'Vicious' },
	companions: {
		ein: {
			id: 'seed-comp-ein',
			name: 'Ein',
			species: 'dog',
			breed: 'Pembroke Welsh Corgi',
			sex: 'male',
			dob: '2022-03-15',
			dobApproximate: true,
			homecomingDate: '2022-05-20',
			weightUnit: 'lbs',
			microchip: '981020012345678',
			bio: 'A Pembroke Welsh Corgi with a quiet secret: he is a data dog, the product of a research lab that left him improbably, almost unnervingly intelligent. Patient, unbothered, and far more aware of what is going on than he ever lets show.',
			feedingSchedule: 'Half cup of kibble at 7am and 6pm.',
			walkSchedule: 'Two short walks, after breakfast and before dark.',
			vetName: 'Dr. Bacchus',
			vetPhone: '(555) 287-3300',
			vetClinic: 'Animal Treasure Veterinary',
			emergencyContactName: 'Annie',
			emergencyContactPhone: '(555) 010-1979'
		},
		edward: {
			id: 'seed-comp-edward',
			name: 'Edward',
			species: 'dog',
			breed: 'Mixed breed (mostly mischief)',
			sex: 'female',
			dob: '2024-09-02',
			weightUnit: 'lbs',
			microchip: '981020087654321',
			bio: 'Named after a one-of-a-kind kid and just as untamable. A barefoot-at-heart mutt who treats the whole house as a playground and every closed door as a personal challenge. Pure chaos with a wagging tail.',
			feedingSchedule: 'Free-fed kibble; extra treats only after she does a trick.',
			walkSchedule: 'One long off-leash run whenever she tolerates the leash.',
			vetName: 'Dr. Bacchus',
			vetPhone: '(555) 287-3300',
			vetClinic: 'Animal Treasure Veterinary',
			emergencyContactName: 'Mr. Appledelhi',
			emergencyContactPhone: '(555) 010-2244'
		},
		julia: {
			id: 'seed-comp-julia',
			name: 'Julia',
			species: 'cat',
			breed: 'Russian Blue',
			sex: 'female',
			dob: '2021-11-20',
			weightUnit: 'lbs',
			microchip: '981020055512345',
			bio: 'Elegant, elusive, and entirely on her own schedule. Appears exactly when dinner does.',
			feedingSchedule: 'Wet food at 7am and 7pm, dry food free-fed.',
			walkSchedule: 'Wand-toy session every evening. Scoop the litter morning and night.',
			vetName: 'Dr. Bacchus',
			vetPhone: '(555) 287-3300',
			vetClinic: 'Animal Treasure Veterinary',
			emergencyContactName: 'Annie',
			emergencyContactPhone: '(555) 010-1979'
		}
	},
	notes: {
		einSitter: {
			id: 'seed-note-ein-sitter',
			companionId: 'seed-comp-ein',
			title: 'Notes for sitter',
			body: 'Responds to hand signals better than words. Keep him away from unattended laptops; he will use them. Favorite treat is dried sardines.',
			sharedWithCaretakers: true,
			pinned: true,
			tags: ['sitter']
		},
		einCommands: {
			id: 'seed-note-ein-commands',
			companionId: 'seed-comp-ein',
			title: 'Commands he knows',
			body: '- Sit\n- Down\n- Paw\n- Spin (hand signal: circle one finger)\n- Leave it',
			sharedWithCaretakers: true,
			pinned: false,
			tags: ['training', 'tricks']
		},
		einPrivate: {
			id: 'seed-note-ein-private',
			companionId: 'seed-comp-ein',
			title: 'Questions for Dr. Bacchus',
			body: 'Ask whether the new kibble is behind the itchy ears.',
			sharedWithCaretakers: false,
			pinned: false,
			tags: ['vet']
		},
		edwardSitter: {
			id: 'seed-note-edward-sitter',
			companionId: 'seed-comp-edward',
			title: 'Notes for sitter',
			body: 'She will disappear and reappear at will; this is normal. No shoes needed indoors. Keep snacks up high and your passwords to yourself.',
			sharedWithCaretakers: true,
			pinned: false,
			tags: []
		},
		juliaSitter: {
			id: 'seed-note-julia-sitter',
			companionId: 'seed-comp-julia',
			title: 'Notes for sitter',
			body: 'Do not let her out the back door. She will pretend she has not been fed.',
			sharedWithCaretakers: true,
			pinned: false,
			tags: []
		}
	},
	// Demo-only incidents (#282). Not part of seedRows: an open incident would
	// put a banner on Ein in every e2e spec. Seeded by seedDemoIncidents.
	incidents: {
		einLimp: {
			id: 'seed-incident-ein-limp',
			title: 'Limping, left back leg',
			recheckId: 'seed-health-ein-recheck',
			recheckTitle: 'Recheck: left back leg',
			updateIds: [
				'seed-incident-ein-limp-u1',
				'seed-incident-ein-limp-u2',
				'seed-incident-ein-limp-u3'
			]
		},
		edwardStomach: {
			id: 'seed-incident-edward-stomach',
			title: 'Upset stomach',
			updateIds: ['seed-incident-edward-stomach-u1', 'seed-incident-edward-stomach-u2']
		}
	},
	// Note media (#321). Filenames follow the app's `{mediaId}.{ext}` shape;
	// `sourceAsset` names the bundled demo JPEG copied to the storage key.
	noteMedia: {
		einCommands: {
			id: 'seed-nmedia-ein-commands',
			noteId: 'seed-note-ein-commands',
			companionId: 'seed-comp-ein',
			filename: 'seed-nmedia-ein-commands.jpg',
			sourceAsset: 'ein-02.jpg',
			caption: 'Sit and stay, even at the shelter.'
		},
		einPrivate: {
			id: 'seed-nmedia-ein-private',
			noteId: 'seed-note-ein-private',
			companionId: 'seed-comp-ein',
			filename: 'seed-nmedia-ein-private.jpg',
			sourceAsset: 'ein-03.jpg',
			caption: null
		},
		edwardSitter: {
			id: 'seed-nmedia-edward-sitter',
			noteId: 'seed-note-edward-sitter',
			companionId: 'seed-comp-edward',
			filename: 'seed-nmedia-edward-sitter.jpg',
			sourceAsset: 'edward-01.jpg',
			caption: 'The leash she tolerates.'
		}
	}
} as const;

// The demo photo source files live in `static/demo-assets/`, which SvelteKit
// copies into `build/client/demo-assets/` at build time. Resolve at runtime
// from cwd-relative candidates so it works in every context: `npm run dev`
// (static/), a built server / `node serve.js` / Docker (build/client/, shipped
// because the whole build/ dir is copied), and the Playwright runner. Falls
// back to the path next to this module for safety. Resolved at call time so
// process.cwd() and existence reflect the running process.
function resolveAssetsDir(): string {
	const candidates = [
		resolve(process.cwd(), 'build/client/demo-assets'),
		resolve(process.cwd(), 'static/demo-assets'),
		join(dirname(fileURLToPath(import.meta.url)), 'demo-assets')
	];
	return candidates.find((d) => existsSync(d)) ?? candidates[1];
}

/**
 * Day-offset (relative to `now`) for each journal entry that has linked photos.
 * Kept here so `buildPhotoManifest` and `seedContent` share the same source of
 * truth — changing a journal entry's date in seedContent means updating it here
 * too, and the compiler will catch any ID typos.
 */
const JOURNAL_ENTRY_DAY_OFFSETS: Record<string, { companionId: string; dayOffset: number }> = {
	'seed-journal-ein-d2': { companionId: SEED.companions.ein.id, dayOffset: 3 },
	'seed-journal-ein-d7': { companionId: SEED.companions.ein.id, dayOffset: 17 },
	'seed-journal-edward-d4': { companionId: SEED.companions.edward.id, dayOffset: 8 },
	'seed-journal-edward-d10': { companionId: SEED.companions.edward.id, dayOffset: 36 }
} as const;

/**
 * Single source of truth for demo photo rows AND files.
 * `date` is derived from `now` via JOURNAL_ENTRY_DAY_OFFSETS so storageKeys
 * always match the journal entries they belong to.
 * companionId + date + filename → storageKey.
 */
export function buildPhotoManifest(now: number): Array<{
	id: string;
	entryId: string;
	filename: string;
	companionId: string;
	date: string;
	storageKey: string;
}> {
	const day = 24 * 60 * 60 * 1000;

	function toDateStr(entryId: string): string {
		const info = JOURNAL_ENTRY_DAY_OFFSETS[entryId];
		if (!info) throw new Error(`No day offset registered for journal entry: ${entryId}`);
		return new Date(now - info.dayOffset * day).toISOString().slice(0, 10);
	}

	function companionFor(entryId: string): string {
		const info = JOURNAL_ENTRY_DAY_OFFSETS[entryId];
		if (!info) throw new Error(`No companion registered for journal entry: ${entryId}`);
		return info.companionId;
	}

	const photos = [
		{ id: 'seed-photo-ein-01', entryId: 'seed-journal-ein-d2', filename: 'ein-01.jpg' },
		{ id: 'seed-photo-ein-02', entryId: 'seed-journal-ein-d2', filename: 'ein-02.jpg' },
		{ id: 'seed-photo-ein-03', entryId: 'seed-journal-ein-d7', filename: 'ein-03.jpg' },
		{ id: 'seed-photo-edward-01', entryId: 'seed-journal-edward-d4', filename: 'edward-01.jpg' },
		{ id: 'seed-photo-edward-02', entryId: 'seed-journal-edward-d4', filename: 'edward-02.jpg' },
		{ id: 'seed-photo-edward-03', entryId: 'seed-journal-edward-d10', filename: 'edward-03.jpg' }
	];

	return photos.map((p) => {
		const companionId = companionFor(p.entryId);
		const date = toDateStr(p.entryId);
		return {
			...p,
			companionId,
			date,
			storageKey: `journal/${companionId}/${date}/${p.filename}`
		};
	});
}

/**
 * Demo note media rows AND files (#321). The key mirrors noteMediaKey() in
 * #lib/server/note-media.ts, which this module can't import (it loads outside
 * Vite in the Playwright runner). Note keys don't depend on `now`.
 */
export function buildNoteMediaManifest(): Array<{
	id: string;
	noteId: string;
	companionId: string;
	filename: string;
	sourceAsset: string;
	caption: string | null;
	storageKey: string;
}> {
	return Object.values(SEED.noteMedia).map((m) => ({
		...m,
		storageKey: `notes/${m.companionId}/${m.noteId}/${m.filename}`
	}));
}

/** Byte size of a bundled demo asset, or a plausible placeholder if it's missing. */
function demoAssetSize(filename: string): number {
	try {
		const assetPath = join(resolveAssetsDir(), filename);
		if (existsSync(assetPath)) return statSync(assetPath).size;
	} catch {
		// fall back to placeholder
	}
	return 84000;
}

const localDate = (ms: number) => localDateISO(new Date(ms));

/** Inserts the 4 user rows. Date-independent; safe to call separately. */
export function seedUsers(db: BetterSQLite3Database<typeof schema>): void {
	const passwordHash = SEED_PASSWORD_HASH;

	db.insert(schema.users)
		.values([
			{
				...SEED.admin,
				passwordHash,
				role: 'admin',
				email: 'spike@swordfish2.ship',
				phone: '(555) 010-2071'
			},
			{
				...SEED.member,
				passwordHash,
				role: 'member',
				email: 'jet@hammerhead.ship',
				phone: '(555) 010-7402'
			},
			{
				...SEED.caretaker,
				passwordHash,
				role: 'caretaker',
				email: 'faye@redtail.ship',
				phone: '(555) 010-0613'
			},
			{
				...SEED.resetUser,
				passwordHash,
				role: 'member',
				email: 'vicious@reddragon.club',
				phone: '(555) 010-3417'
			}
		])
		.run();
}

/**
 * Inserts companions, shifts, journal entries, photos, health events,
 * weight entries, daily events, and reminders. All date-sensitive rows
 * are anchored to `now` so re-anchoring works cleanly.
 */
export function seedContent(
	db: BetterSQLite3Database<typeof schema>,
	opts: { now: number; shiftEndHours?: number }
): void {
	const now = opts.now;
	const day = 24 * 60 * 60 * 1000;
	const hour = 60 * 60 * 1000;
	// How far past `now` the active caretaker shift runs. Defaults to 8h: long
	// enough for the on-shift experience, short enough that it won't overlap a
	// shift a test adds for tomorrow. The demo refresh path passes a value that
	// covers its 24h reseed interval so visitors never land on the off-shift
	// experience between refreshes (issue #158).
	const shiftEndHours = opts.shiftEndHours ?? 8;

	const ein = SEED.companions.ein.id;
	const edward = SEED.companions.edward.id;
	const julia = SEED.companions.julia.id;
	const spike = SEED.admin.id;
	const jet = SEED.member.id;
	const faye = SEED.caretaker.id;

	db.insert(schema.companions)
		.values([
			{ ...SEED.companions.ein },
			{ ...SEED.companions.edward },
			{ ...SEED.companions.julia }
		])
		.run();

	db.insert(schema.companionCaretakers)
		.values([
			{ companionId: ein, userId: faye },
			{ companionId: julia, userId: faye }
		])
		.run();

	// ---- Notes (#310): explicit timestamps keep the list order deterministic ----
	const seedNotes = Object.values(SEED.notes);
	db.insert(schema.notes)
		.values(
			seedNotes.map(({ tags: _tags, ...n }, i) => ({
				...n,
				createdAt: new Date(now - (i + 1) * hour),
				updatedAt: new Date(now - (i + 1) * hour),
				loggedBy: jet,
				updatedBy: jet
			}))
		)
		.run();
	const seedNoteTags = seedNotes.flatMap((n) => n.tags.map((tag) => ({ noteId: n.id, tag })));
	if (seedNoteTags.length > 0) db.insert(schema.noteTags).values(seedNoteTags).run();

	// ---- Note media (#321): one photo each on a shared note, a private note,
	// and a shared note of a companion the caretaker isn't assigned to ----
	db.insert(schema.media)
		.values(
			buildNoteMediaManifest().map(
				({ id, noteId, filename, sourceAsset, caption, storageKey }, i) => ({
					id,
					noteId,
					filename,
					provider: 'local' as const,
					storageKey,
					originalName: sourceAsset,
					mediaType: 'photo' as const,
					mimeType: 'image/jpeg',
					sizeBytes: demoAssetSize(sourceAsset),
					caption,
					status: 'ready' as const,
					createdAt: new Date(now - (i + 1) * hour),
					loggedBy: jet
				})
			)
		)
		.run();

	// Active shift so the caretaker can see their companion.
	db.insert(schema.caretakerShifts)
		.values({
			id: 'seed-shift-active',
			userId: faye,
			startAt: new Date(now - 1 * hour),
			endAt: new Date(now + shiftEndHours * hour)
		})
		.run();

	// ---- Reminders: upcoming, overdue, completed, recurring ----
	db.insert(schema.reminders)
		.values([
			{
				id: 'seed-reminder-1',
				companionId: ein,
				title: 'Annual checkup',
				type: 'vet',
				dueAt: new Date(now + 30 * day)
			},
			{
				id: 'seed-reminder-2',
				companionId: ein,
				title: 'Grooming appointment',
				type: 'grooming',
				dueAt: new Date(now + 28 * day),
				loggedBy: jet
			},
			{
				id: 'seed-reminder-3',
				companionId: ein,
				title: 'Rabies booster',
				type: 'vaccination',
				dueAt: new Date(now + 60 * day),
				loggedBy: jet
			},
			{
				// Overdue: past due, not completed
				id: 'seed-reminder-overdue',
				companionId: ein,
				title: 'Dental check',
				type: 'vet',
				dueAt: new Date(now - 5 * day),
				loggedBy: jet
			},
			{
				// Completed
				id: 'seed-reminder-completed',
				companionId: ein,
				title: 'Flea treatment',
				type: 'medication',
				dueAt: new Date(now - 10 * day),
				completedAt: new Date(now - 10 * day + 2 * hour),
				completedBy: jet,
				outcome: 'completed',
				loggedBy: jet
			},
			{
				// Recurring: monthly heartworm chew
				id: 'seed-reminder-recurring',
				companionId: ein,
				title: 'Heartworm chew',
				type: 'medication',
				dueAt: new Date(now + 15 * day),
				isRecurring: true,
				recurrenceUnit: 'month',
				recurrenceInterval: 1,
				loggedBy: spike
			},
			{
				// Due during the active caretaker shift so the care dashboard surfaces it.
				id: 'seed-reminder-6',
				companionId: ein,
				title: 'Evening medication',
				type: 'medication',
				dueAt: new Date(now + 4 * hour),
				loggedBy: jet
			},
			{
				id: 'seed-reminder-4',
				companionId: edward,
				title: 'Flea and tick dose',
				type: 'medication',
				dueAt: new Date(now + 25 * day),
				loggedBy: jet
			},
			{
				id: 'seed-reminder-5',
				companionId: edward,
				title: 'Spay follow-up',
				type: 'vet',
				dueAt: new Date(now + 45 * day),
				loggedBy: jet
			},
			{
				// Edward overdue
				id: 'seed-reminder-edward-overdue',
				companionId: edward,
				title: 'Nail trim',
				type: 'grooming',
				dueAt: new Date(now - 3 * day),
				loggedBy: jet
			},
			{
				// Edward recurring
				id: 'seed-reminder-edward-recurring',
				companionId: edward,
				title: 'Flea and tick topical',
				type: 'medication',
				dueAt: new Date(now + 20 * day),
				isRecurring: true,
				recurrenceUnit: 'month',
				recurrenceInterval: 1,
				loggedBy: jet
			}
		])
		.run();

	// ---- Weight history ----
	db.insert(schema.weightEntries)
		.values([
			// Ein: gentle realistic trend for a Pembroke Welsh Corgi (~24-26 lbs)
			{
				id: 'seed-weight-1',
				companionId: ein,
				weight: 24.2,
				unit: 'lbs',
				recordedAt: new Date(now - 150 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-2',
				companionId: ein,
				weight: 24.8,
				unit: 'lbs',
				recordedAt: new Date(now - 110 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-3',
				companionId: ein,
				weight: 25.3,
				unit: 'lbs',
				recordedAt: new Date(now - 70 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-4',
				companionId: ein,
				weight: 25.1,
				unit: 'lbs',
				recordedAt: new Date(now - 35 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-5',
				companionId: ein,
				weight: 25.6,
				unit: 'lbs',
				recordedAt: new Date(now - 5 * day),
				loggedBy: jet
			},
			// Edward: young growing dog, trending up
			{
				id: 'seed-weight-e1',
				companionId: edward,
				weight: 17.8,
				unit: 'lbs',
				recordedAt: new Date(now - 120 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-e2',
				companionId: edward,
				weight: 18.6,
				unit: 'lbs',
				recordedAt: new Date(now - 80 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-e3',
				companionId: edward,
				weight: 19.2,
				unit: 'lbs',
				recordedAt: new Date(now - 40 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-e4',
				companionId: edward,
				weight: 19.0,
				unit: 'lbs',
				recordedAt: new Date(now - 8 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-julia-1',
				companionId: julia,
				weight: 9.1,
				unit: 'lbs',
				recordedAt: new Date(now - 90 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-julia-2',
				companionId: julia,
				weight: 9.3,
				unit: 'lbs',
				recordedAt: new Date(now - 45 * day),
				loggedBy: jet
			},
			{
				id: 'seed-weight-julia-3',
				companionId: julia,
				weight: 9.2,
				unit: 'lbs',
				recordedAt: new Date(now - 7 * day),
				loggedBy: jet
			}
		])
		.run();

	// ---- Health events ----
	db.insert(schema.healthEvents)
		.values([
			{
				id: 'seed-health-1',
				companionId: ein,
				type: 'vet_visit',
				title: 'Wellness checkup',
				occurredAt: new Date(now - 50 * day),
				loggedBy: jet
			},
			{
				id: 'seed-health-2',
				companionId: ein,
				type: 'vaccination',
				title: 'Rabies vaccination',
				occurredAt: new Date(now - 200 * day),
				vetName: 'Dr. Bacchus',
				vetClinic: 'Animal Treasure Veterinary',
				loggedBy: jet
			},
			{
				id: 'seed-health-3',
				companionId: ein,
				type: 'procedure',
				title: 'Dental cleaning',
				occurredAt: new Date(now - 130 * day),
				vetName: 'Dr. Bacchus',
				vetClinic: 'Animal Treasure Veterinary',
				loggedBy: jet
			},
			{
				id: 'seed-health-4',
				companionId: edward,
				type: 'procedure',
				title: 'Spay surgery',
				occurredAt: new Date(now - 250 * day),
				vetName: 'Dr. Bacchus',
				vetClinic: 'Animal Treasure Veterinary',
				loggedBy: jet
			},
			{
				id: 'seed-health-5',
				companionId: edward,
				type: 'medication',
				title: 'Ear infection treatment',
				notes: 'Two-week course of ear drops.',
				occurredAt: new Date(now - 75 * day),
				loggedBy: jet
			},
			{
				id: 'seed-health-6',
				companionId: edward,
				type: 'vet_visit',
				title: 'Puppy wellness visit',
				occurredAt: new Date(now - 100 * day),
				vetName: 'Dr. Bacchus',
				vetClinic: 'Animal Treasure Veterinary',
				loggedBy: jet
			}
		])
		.run();

	// ---- Daily events: walk/meal/bathroom/treat/play/grooming ----
	db.insert(schema.dailyEvents)
		.values([
			{
				id: 'seed-act-1',
				companionId: ein,
				type: 'walk',
				durationMinutes: 30,
				notes: 'Long loop around the block.',
				loggedAt: new Date(now - 2 * hour),
				loggedBy: faye
			},
			{
				id: 'seed-act-2',
				companionId: ein,
				type: 'meal',
				subtypes: ['breakfast'],
				loggedAt: new Date(now - 5 * hour),
				loggedBy: faye
			},
			{
				id: 'seed-act-3',
				companionId: ein,
				type: 'bathroom',
				subtypes: ['poop'],
				loggedAt: new Date(now - 6 * hour),
				loggedBy: faye
			},
			{
				id: 'seed-act-4',
				companionId: ein,
				type: 'play',
				durationMinutes: 15,
				notes: 'Tug of war. He won.',
				loggedAt: new Date(now - 1 * hour),
				loggedBy: jet
			},
			{
				id: 'seed-act-5',
				companionId: ein,
				type: 'walk',
				subtypes: ['leash'],
				durationMinutes: 25,
				loggedAt: new Date(now - 1 * day - 3 * hour),
				loggedBy: jet
			},
			{
				id: 'seed-act-6',
				companionId: ein,
				type: 'meal',
				loggedAt: new Date(now - 1 * day - 8 * hour),
				loggedBy: jet
			},
			{
				id: 'seed-act-7',
				companionId: ein,
				type: 'grooming',
				subtypes: ['bath', 'brush'],
				notes: 'Bath day, brushed after.',
				loggedAt: new Date(now - 2 * day),
				loggedBy: jet
			},
			{
				id: 'seed-act-8',
				companionId: edward,
				type: 'meal',
				loggedAt: new Date(now - 4 * hour),
				loggedBy: jet
			},
			{
				id: 'seed-act-9',
				companionId: edward,
				type: 'walk',
				subtypes: ['offleash'],
				durationMinutes: 20,
				notes: 'Off-leash, eventually.',
				loggedAt: new Date(now - 3 * hour),
				loggedBy: jet
			},
			{
				id: 'seed-act-10',
				companionId: edward,
				type: 'treat',
				loggedAt: new Date(now - 1 * day - 2 * hour),
				loggedBy: jet
			},
			{
				id: 'seed-act-11',
				companionId: edward,
				type: 'play',
				durationMinutes: 20,
				loggedAt: new Date(now - 1 * day - 5 * hour),
				loggedBy: jet
			},
			// Extra daily events for broader event-group variety
			{
				id: 'seed-act-12',
				companionId: ein,
				type: 'treat',
				subtypes: ['training'],
				notes: 'Dried sardine as reward.',
				loggedAt: new Date(now - 3 * day - 1 * hour),
				loggedBy: jet,
				eventGroupId: 'seed-group-morning-routine'
			},
			{
				id: 'seed-act-13',
				companionId: ein,
				type: 'walk',
				durationMinutes: 20,
				loggedAt: new Date(now - 3 * day),
				loggedBy: jet,
				eventGroupId: 'seed-group-morning-routine'
			},
			{
				id: 'seed-act-julia-1',
				companionId: julia,
				type: 'litter',
				subtypes: ['scoop'],
				notes: 'Scooped the box before breakfast.',
				loggedAt: new Date(now - 3 * hour),
				loggedBy: faye
			},
			{
				id: 'seed-act-julia-2',
				companionId: julia,
				type: 'meal',
				subtypes: ['breakfast'],
				loggedAt: new Date(now - 6 * hour),
				loggedBy: faye
			},
			{
				id: 'seed-act-julia-3',
				companionId: julia,
				type: 'play',
				subtypes: ['chase'],
				durationMinutes: 15,
				notes: 'Chased the feather wand across the hall.',
				loggedAt: new Date(now - 1 * day),
				loggedBy: jet
			}
		])
		.run();

	// ---- Custom activities ----
	// Events sit on days that already have a seeded journal entry (local noon of
	// the entry's date), so they add no days to the journal timeline and push
	// nothing off its first page.
	const onJournalDay = (daysAgo: number) => {
		const [y, m, d] = new Date(now - daysAgo * day)
			.toISOString()
			.slice(0, 10)
			.split('-')
			.map(Number);
		return new Date(y, m - 1, d, 12);
	};
	db.insert(schema.customActivities)
		.values([
			{
				id: 'ca-scent',
				name: 'Scent work',
				icon: '👃',
				instructions:
					'Hide treats around the room and let the nose lead. See [this beginner guide](https://example.com/scent-work) for set-up ideas.',
				hasDuration: true,
				createdBy: spike,
				createdAt: new Date(now - 30 * day),
				updatedAt: new Date(now - 30 * day)
			},
			{
				id: 'ca-brush',
				name: 'Tooth brushing',
				hasDuration: false,
				createdBy: spike,
				createdAt: new Date(now - 30 * day),
				updatedAt: new Date(now - 30 * day)
			},
			{
				id: 'ca-agility',
				name: 'Agility drills',
				icon: '🚧',
				hasDuration: true,
				createdBy: spike,
				createdAt: new Date(now - 60 * day),
				updatedAt: new Date(now - 20 * day),
				archivedAt: new Date(now - 20 * day)
			}
		])
		.run();
	db.insert(schema.dailyEvents)
		.values([
			...[1, 3, 5, 10, 17].map((d, i) => ({
				id: `seed-ca-scent-${i + 1}`,
				companionId: ein,
				type: 'other' as const,
				customActivityId: 'ca-scent',
				durationMinutes: 10 + 5 * i,
				loggedAt: onJournalDay(d),
				loggedBy: jet
			})),
			{
				id: 'seed-ca-brush-1',
				companionId: ein,
				type: 'other' as const,
				customActivityId: 'ca-brush',
				durationMinutes: 10,
				notes: 'before-switch',
				loggedAt: onJournalDay(7),
				loggedBy: jet
			},
			{
				id: 'seed-ca-agility-1',
				companionId: ein,
				type: 'other' as const,
				customActivityId: 'ca-agility',
				durationMinutes: 20,
				notes: 'agility-history',
				loggedAt: onJournalDay(40),
				loggedBy: jet
			},
			{
				id: 'seed-ca-agility-2a',
				companionId: ein,
				type: 'other' as const,
				customActivityId: 'ca-agility',
				durationMinutes: 25,
				notes: 'agility-history',
				eventGroupId: 'seed-ca-agility-group',
				loggedAt: onJournalDay(35),
				loggedBy: jet
			},
			{
				id: 'seed-ca-agility-2b',
				companionId: edward,
				type: 'other' as const,
				customActivityId: 'ca-agility',
				durationMinutes: 25,
				notes: 'agility-history',
				eventGroupId: 'seed-ca-agility-group',
				loggedAt: onJournalDay(35),
				loggedBy: jet
			}
		])
		.run();

	// ---- Journal entries: ~10-14 per companion, all moods, unique per date ----
	// Ein journal entries across the last ~6 weeks
	db.insert(schema.journalEntries)
		.values([
			{
				id: 'seed-journal-ein-d1',
				companionId: ein,
				date: new Date(now - 1 * day).toISOString().slice(0, 10),
				body: 'Spent most of the morning watching the courtyard with unusual focus. Something out there only he can see.',
				mood: 'good',
				loggedBy: spike
			},
			{
				id: 'seed-journal-ein-d2',
				companionId: ein,
				date: new Date(now - 3 * day).toISOString().slice(0, 10),
				body: 'He sat next to me while I worked, placing one paw on the keyboard at key moments. Good notes, honestly.',
				mood: 'great',
				loggedBy: faye
			},
			{
				id: 'seed-journal-ein-d3',
				companionId: ein,
				date: new Date(now - 5 * day).toISOString().slice(0, 10),
				body: 'Off his food this morning. Ate well in the evening. Keeping an eye on it.',
				mood: 'meh',
				loggedBy: jet
			},
			{
				id: 'seed-journal-ein-d4',
				companionId: ein,
				date: new Date(now - 7 * day).toISOString().slice(0, 10),
				body: 'Met a very serious cat on the morning walk. A long standoff was had. No clear winner.',
				mood: 'great',
				loggedBy: faye
			},
			{
				id: 'seed-journal-ein-d5',
				companionId: ein,
				date: new Date(now - 10 * day).toISOString().slice(0, 10),
				body: 'Limping slightly after the afternoon walk — checked paws, nothing obvious. Rested the rest of the day.',
				mood: 'off',
				loggedBy: jet
			},
			{
				id: 'seed-journal-ein-d6',
				companionId: ein,
				date: new Date(now - 14 * day).toISOString().slice(0, 10),
				body: 'Slept through the entire afternoon in a single sunbeam. Productivity zero, contentment maximal.',
				mood: 'good',
				loggedBy: jet
			},
			{
				id: 'seed-journal-ein-d7',
				companionId: ein,
				date: new Date(now - 17 * day).toISOString().slice(0, 10),
				body: 'Absolutely demolished his enrichment toy in record time. The kibble inside was recovered in under three minutes.',
				mood: 'great',
				loggedBy: spike
			},
			{
				id: 'seed-journal-ein-d8',
				companionId: ein,
				date: new Date(now - 21 * day).toISOString().slice(0, 10),
				body: 'Upset stomach — soft food only, small portions. Vet said to monitor for 48 hours.',
				mood: 'sick',
				loggedBy: jet
			},
			{
				id: 'seed-journal-ein-d9',
				companionId: ein,
				date: new Date(now - 28 * day).toISOString().slice(0, 10),
				body: 'Clean bill of health at his checkup. Treated him to a long walk afterward.',
				mood: 'good',
				loggedBy: jet
			},
			{
				id: 'seed-journal-ein-d10',
				companionId: ein,
				date: new Date(now - 35 * day).toISOString().slice(0, 10),
				body: 'Two new tricks mastered: high-five and spin. He performed them in sequence without being asked.',
				mood: 'great',
				loggedBy: spike
			},
			{
				id: 'seed-journal-ein-d11',
				companionId: ein,
				date: new Date(now - 40 * day).toISOString().slice(0, 10),
				body: 'Quiet day indoors. Rain kept walks short. He approved of the blanket arrangement.',
				mood: 'good',
				loggedBy: jet
			}
		])
		.run();

	// A follow-up entry pointing back at the vet visit (#291).
	db.insert(schema.journalEntryHealthEvents)
		.values({ entryId: 'seed-journal-ein-d1', healthEventId: 'seed-health-1' })
		.run();

	// Edward journal entries
	db.insert(schema.journalEntries)
		.values([
			{
				id: 'seed-journal-edward-d1',
				companionId: edward,
				date: new Date(now - 2 * day).toISOString().slice(0, 10),
				body: 'Rearranged the entire living room while everyone was asleep. Cause unknown. Motive unclear.',
				mood: 'great',
				loggedBy: jet
			},
			{
				id: 'seed-journal-edward-d2',
				companionId: edward,
				date: new Date(now - 4 * day).toISOString().slice(0, 10),
				body: 'Dismantled the couch cushions hunting for a toy that was in plain sight the whole time. Triumphant regardless.',
				mood: 'great',
				loggedBy: jet
			},
			{
				id: 'seed-journal-edward-d3',
				companionId: edward,
				date: new Date(now - 6 * day).toISOString().slice(0, 10),
				body: 'Refused the leash for twenty minutes, then walked perfectly. On her terms, as always.',
				mood: 'meh',
				loggedBy: jet
			},
			{
				id: 'seed-journal-edward-d4',
				companionId: edward,
				date: new Date(now - 8 * day).toISOString().slice(0, 10),
				body: 'Chased a leaf for a full ten minutes. Caught it. Deemed it unworthy. Released it. Standards are high.',
				mood: 'great',
				loggedBy: spike
			},
			{
				id: 'seed-journal-edward-d5',
				companionId: edward,
				date: new Date(now - 11 * day).toISOString().slice(0, 10),
				body: 'Picky about food today. Only ate after it was served on the good dish. We are being managed.',
				mood: 'off',
				loggedBy: jet
			},
			{
				id: 'seed-journal-edward-d6',
				companionId: edward,
				date: new Date(now - 15 * day).toISOString().slice(0, 10),
				body: 'Small cut on one pad from the park. Cleaned and wrapped. She cooperated surprisingly well.',
				mood: 'off',
				loggedBy: jet
			},
			{
				id: 'seed-journal-edward-d7',
				companionId: edward,
				date: new Date(now - 18 * day).toISOString().slice(0, 10),
				body: 'Ear infection flare — vet prescribed a second course of drops. She is not pleased about this.',
				mood: 'sick',
				loggedBy: jet
			},
			{
				id: 'seed-journal-edward-d8',
				companionId: edward,
				date: new Date(now - 22 * day).toISOString().slice(0, 10),
				body: 'Excellent run in the park. She outpaced every other dog there and seemed quietly smug about it.',
				mood: 'great',
				loggedBy: spike
			},
			{
				id: 'seed-journal-edward-d9',
				companionId: edward,
				date: new Date(now - 29 * day).toISOString().slice(0, 10),
				body: 'Good appetite, good energy. Learned sit-stay at last. The treat budget is suffering.',
				mood: 'good',
				loggedBy: jet
			},
			{
				id: 'seed-journal-edward-d10',
				companionId: edward,
				date: new Date(now - 36 * day).toISOString().slice(0, 10),
				body: 'Quiet day. Stayed close, which is unusual for her. Comfortable and warm on the couch all afternoon.',
				mood: 'good',
				loggedBy: jet
			},
			{
				id: 'seed-journal-edward-d11',
				companionId: edward,
				date: new Date(now - 42 * day).toISOString().slice(0, 10),
				body: 'First time on the agility set. She figured out the tunnel immediately and refused to leave it.',
				mood: 'great',
				loggedBy: spike
			}
		])
		.run();

	// ---- Journal photos ----
	const photoManifest = buildPhotoManifest(now);

	const photoRows = photoManifest.map(({ id, entryId, filename, storageKey }) => ({
		id,
		entryId,
		filename,
		provider: 'local' as const,
		storageKey,
		originalName: filename,
		mediaType: 'photo' as const,
		mimeType: 'image/jpeg',
		sizeBytes: demoAssetSize(filename),
		status: 'ready' as const,
		loggedBy: jet
	}));

	db.insert(schema.media).values(photoRows).run();

	// ---- Quick logs: one-tap buttons on the dashboard and log pages. The member
	// gets a few across both companions; the caretaker gets one for their
	// assigned companion so the care views show the feature too. ----
	const quickLogRows: (typeof schema.quickLogs.$inferInsert)[] = [
		{
			id: 'seed-ql-walk',
			userId: jet,
			name: 'Morning walk',
			type: 'walk',
			durationMinutes: 30,
			sortOrder: 0
		},
		{ id: 'seed-ql-dinner', userId: jet, name: 'Dinner', type: 'meal', sortOrder: 1 },
		{
			id: 'seed-ql-play',
			userId: jet,
			name: 'Play time',
			type: 'play',
			durationMinutes: 15,
			sortOrder: 2
		},
		{
			id: 'seed-ql-care',
			userId: faye,
			name: 'Potty break',
			type: 'bathroom',
			subtypes: ['pee'],
			sortOrder: 0
		}
	];
	db.insert(schema.quickLogs).values(quickLogRows).run();
	// One activity item per quick log, mirroring its legacy columns.
	db.insert(schema.quickLogItems)
		.values(
			quickLogRows.map((q) => ({
				id: `${q.id}-item`,
				quickLogId: q.id,
				position: 0,
				kind: 'activity' as const,
				type: q.type,
				subtypes: q.subtypes,
				durationMinutes: q.durationMinutes,
				note: q.note
			}))
		)
		.run();
	db.insert(schema.quickLogCompanions)
		.values([
			{ quickLogId: 'seed-ql-walk', companionId: ein },
			{ quickLogId: 'seed-ql-walk', companionId: edward },
			{ quickLogId: 'seed-ql-dinner', companionId: ein },
			{ quickLogId: 'seed-ql-dinner', companionId: edward },
			{ quickLogId: 'seed-ql-play', companionId: ein },
			{ quickLogId: 'seed-ql-care', companionId: ein }
		])
		.run();
}

/** Inserts all seed rows (users + content). Convenience wrapper for existing callers. */
export function seedRows(db: BetterSQLite3Database<typeof schema>, opts: { now: number }): void {
	seedUsers(db);
	seedContent(db, opts);
}

/**
 * Idempotent: inserts the four demo user rows if they don't already exist.
 * Safe to call multiple times; skips rows that are already present.
 * Returns the number of rows inserted (0 if already seeded).
 */
export async function ensureDemoUsers(db: SeedDb): Promise<number> {
	// Check if spike already exists
	const existing = await db.query.users.findFirst({
		where: (u, { eq }) => eq(u.id, SEED.admin.id)
	});
	if (existing) return 0;
	seedUsers(db);
	return 4;
}

/**
 * Demo-only heads-ups: one recurring and one one-off seeded reminder get lead
 * times, armed 30 days back so they behave like long-standing settings. Called
 * from refreshDemoContent only; never from seedRows, so e2e gets no extra pushes.
 */
export function seedDemoReminderHeadsUps(
	db: BetterSQLite3Database<typeof schema>,
	opts: { now: number }
): void {
	const armed = new Date(opts.now - 30 * 24 * 60 * 60 * 1000);
	db.update(schema.reminders)
		.set({ notifyLeadDays: '2', leadArmedAt: armed })
		.where(eq(schema.reminders.id, 'seed-reminder-recurring'))
		.run();
	db.update(schema.reminders)
		.set({ notifyLeadDays: '7,1', leadArmedAt: armed })
		.where(eq(schema.reminders.id, 'seed-reminder-1'))
		.run();
}

/**
 * Demo-only medications. Ein: Carprofen (1 tablet, with food; a course that
 * ends in 3 days, with a daily 8:00 reminder) and a Heartworm chew linked to
 * the seeded monthly reminder. Edward and Julia get one as-needed medication
 * each. A few past doses. Called from refreshDemoContent only; never from
 * seedRows, so e2e stays free of medications.
 */
export function seedDemoMedications(
	db: BetterSQLite3Database<typeof schema>,
	opts: { now: number }
): void {
	const now = opts.now;
	const day = 24 * 60 * 60 * 1000;
	const ein = SEED.companions.ein.id;
	const edward = SEED.companions.edward.id;
	const julia = SEED.companions.julia.id;
	const spike = SEED.admin.id;
	const jet = SEED.member.id;
	const faye = SEED.caretaker.id;
	// Local 8:00 on the day `offset` days from now.
	const at8 = (offset: number, minutes = 0) => {
		const d = new Date(now + offset * day);
		d.setHours(8, minutes, 0, 0);
		return d;
	};
	const nextEight = at8(0).getTime() > now ? at8(0) : at8(1);

	const carprofen = 'seed-med-ein-carprofen';
	const heartworm = 'seed-med-ein-heartworm';
	const edwardMed = 'seed-med-edward-eye-drops';
	const juliaMed = 'seed-med-julia-hairball';
	db.insert(schema.medications)
		.values([
			{
				id: carprofen,
				companionId: ein,
				name: 'Carprofen',
				dose: '1 tablet',
				instructions: 'With food.',
				startedOn: localDate(now - 7 * day),
				endedOn: localDate(now + 3 * day),
				loggedBy: spike
			},
			{
				id: heartworm,
				companionId: ein,
				name: 'Heartworm chew',
				dose: '1 chew',
				instructions: null,
				startedOn: localDate(now - 120 * day),
				loggedBy: spike
			},
			{
				id: edwardMed,
				companionId: edward,
				name: 'Eye drops',
				dose: '1 drop per eye',
				instructions: 'As needed when the eyes look irritated.',
				startedOn: localDate(now - 60 * day),
				loggedBy: jet
			},
			{
				id: juliaMed,
				companionId: julia,
				name: 'Hairball paste',
				dose: '1 inch',
				instructions: 'As needed, on a paw or a finger.',
				startedOn: localDate(now - 90 * day),
				loggedBy: jet
			}
		])
		.run();

	// Daily 8:00 series for the Carprofen course, plus yesterday's completed
	// occurrence so a reminder-sourced dose shows in its history.
	const series = 'seed-reminder-carprofen';
	db.insert(schema.reminders)
		.values([
			{
				id: series,
				companionId: ein,
				title: 'Carprofen',
				type: 'medication',
				dueAt: nextEight,
				isRecurring: true,
				recurrenceUnit: 'day',
				recurrenceInterval: 1,
				recurrenceAnchor: 'interval',
				seriesId: series,
				medicationId: carprofen,
				loggedBy: spike
			},
			{
				id: 'seed-reminder-carprofen-done',
				companionId: ein,
				title: 'Carprofen',
				type: 'medication',
				dueAt: at8(-1),
				isRecurring: true,
				recurrenceUnit: 'day',
				recurrenceInterval: 1,
				recurrenceAnchor: 'interval',
				seriesId: series,
				completedAt: at8(-1, 6),
				completedBy: jet,
				outcome: 'completed',
				medicationId: carprofen,
				loggedBy: spike
			}
		])
		.run();
	db.update(schema.reminders)
		.set({ medicationId: heartworm })
		.where(eq(schema.reminders.id, 'seed-reminder-recurring'))
		.run();

	db.insert(schema.medicationDoses)
		.values([
			{
				id: 'seed-dose-carprofen-1',
				medicationId: carprofen,
				givenAt: at8(-1, 6),
				givenBy: jet,
				reminderId: 'seed-reminder-carprofen-done',
				source: 'reminder'
			},
			{
				id: 'seed-dose-carprofen-2',
				medicationId: carprofen,
				givenAt: at8(-2, 12),
				givenBy: faye,
				source: 'manual',
				note: 'Ate it hidden in a bit of cheese.'
			},
			{
				id: 'seed-dose-heartworm-1',
				medicationId: heartworm,
				givenAt: new Date(now - 15 * day),
				givenBy: spike,
				source: 'manual'
			},
			{
				id: 'seed-dose-edward-1',
				medicationId: edwardMed,
				givenAt: new Date(now - 5 * day),
				givenBy: jet,
				source: 'manual'
			},
			{
				id: 'seed-dose-julia-1',
				medicationId: juliaMed,
				givenAt: new Date(now - 3 * day),
				givenBy: jet,
				source: 'manual'
			}
		])
		.run();
}

/**
 * Demo-only incidents: one open (Ein) and one resolved (Edward). Called from
 * refreshDemoContent after seedContent; never from seedRows, so e2e stays free
 * of incident banners. Anchored to `now` like the rest of the seed.
 */
export function seedDemoIncidents(
	db: BetterSQLite3Database<typeof schema>,
	opts: { now: number }
): void {
	const now = opts.now;
	const day = 24 * 60 * 60 * 1000;
	const hour = 60 * 60 * 1000;
	const { einLimp, edwardStomach } = SEED.incidents;
	const ein = SEED.companions.ein.id;
	const edward = SEED.companions.edward.id;
	const spike = SEED.admin.id;
	const jet = SEED.member.id;
	const faye = SEED.caretaker.id;

	db.insert(schema.healthEvents)
		.values([
			{
				id: einLimp.id,
				companionId: ein,
				type: 'incident',
				title: einLimp.title,
				notes:
					'Started limping after a long hike. No swelling or heat that we can find, and he is still eating normally. Keeping him off the stairs and on short leash walks for now.',
				severity: 'moderate',
				occurredAt: new Date(now - 4 * day),
				loggedBy: jet
			},
			{
				id: einLimp.recheckId,
				companionId: ein,
				type: 'vet_visit',
				title: einLimp.recheckTitle,
				notes: 'Mild strain. Rest and short walks for a week.',
				occurredAt: new Date(now - 2 * day - 3 * hour),
				vetName: 'Dr. Bacchus',
				vetClinic: 'Animal Treasure Veterinary',
				loggedBy: spike
			},
			{
				id: edwardStomach.id,
				companionId: edward,
				type: 'incident',
				title: edwardStomach.title,
				notes: 'Got into the trash and ate something she should not have. Vomited twice overnight.',
				severity: 'severe',
				occurredAt: new Date(now - 24 * day),
				resolvedAt: new Date(now - 21 * day),
				loggedBy: spike
			}
		])
		.run();

	db.insert(schema.healthEventUpdates)
		.values([
			{
				id: einLimp.updateIds[0],
				healthEventId: einLimp.id,
				body: 'Still favoring the leg this morning, but putting weight on it. Vet recheck booked.',
				severity: 'moderate',
				occurredAt: new Date(now - 3 * day + 2 * hour),
				loggedBy: spike
			},
			{
				id: einLimp.updateIds[1],
				healthEventId: einLimp.id,
				body: 'Vet thinks it is a mild strain. Walking better on the evening loop.',
				severity: 'mild',
				occurredAt: new Date(now - 2 * day),
				loggedBy: faye
			},
			{
				id: einLimp.updateIds[2],
				healthEventId: einLimp.id,
				body: 'Barely a limp today. Staying on short walks and no stairs until the weekend.',
				severity: 'mild',
				occurredAt: new Date(now - 1 * day),
				loggedBy: jet
			},
			{
				id: edwardStomach.updateIds[0],
				healthEventId: edwardStomach.id,
				body: 'No more vomiting. Small bland meals, drinking water on her own.',
				severity: 'moderate',
				occurredAt: new Date(now - 23 * day),
				loggedBy: jet
			},
			{
				id: edwardStomach.updateIds[1],
				healthEventId: edwardStomach.id,
				body: 'Back to normal: eating, playing, and plotting against the trash can. Closing this out.',
				severity: null,
				occurredAt: new Date(now - 21 * day),
				loggedBy: spike
			}
		])
		.run();

	db.insert(schema.healthEventLinks)
		.values({ incidentId: einLimp.id, healthEventId: einLimp.recheckId })
		.run();
}

/** Where the demo buys food and other everyday things, for supplies and expenses alike. */
const shop = 'Ganymede Pet Supply';
/** The vet clinic, as the seller of medical supplies and on vet bills. */
const clinic = 'Animal Treasure Veterinary';

/**
 * Demo-only supplies. Ein's Carprofen (counted, linked to the medication,
 * running low) and heartworm chews (counted), dog food (duration, warnings
 * off), poop bags (duration, shared by Ein and Edward), and flea drops
 * (counted, expiring soon). Seeded doses bypass the stock hooks, so
 * quantities are set directly with matching purchase events, each recording the
 * pets it was bought for. Called from
 * refreshDemoContent after seedDemoMedications; never from seedRows.
 */
export function seedDemoSupplies(
	db: BetterSQLite3Database<typeof schema>,
	opts: { now: number }
): void {
	const now = opts.now;
	const day = 24 * 60 * 60 * 1000;
	const ein = SEED.companions.ein.id;
	const edward = SEED.companions.edward.id;
	const spike = SEED.admin.id;
	const carprofen = 'seed-supply-ein-carprofen';
	const heartworm = 'seed-supply-ein-heartworm';
	const dogFood = 'seed-supply-dog-food';
	const poopBags = 'seed-supply-poop-bags';
	const flea = 'seed-supply-flea-drops';

	db.insert(schema.supplies)
		.values([
			{
				id: carprofen,
				name: 'Carprofen tablets',
				category: 'medical',
				kind: 'counted',
				unit: 'tablets',
				quantity: 4,
				lowStockAt: 5,
				expiresOn: localDate(now + 120 * day)
			},
			{
				id: heartworm,
				name: 'Heartworm chews',
				category: 'medical',
				kind: 'counted',
				unit: 'chews',
				quantity: 5,
				lowStockAt: 1,
				expiresOn: localDate(now + 300 * day)
			},
			{
				id: dogFood,
				name: 'Dog food',
				category: 'food',
				kind: 'duration',
				lastsDays: 30,
				stockedOn: localDate(now - 12 * day),
				alertsEnabled: false
			},
			{
				id: poopBags,
				name: 'Poop bags',
				category: 'supplies',
				kind: 'duration',
				lastsDays: 60,
				stockedOn: localDate(now - 20 * day)
			},
			{
				id: flea,
				name: 'Flea and tick drops',
				category: 'medical',
				kind: 'counted',
				unit: 'doses',
				quantity: 3,
				lowStockAt: 1,
				expiresOn: localDate(now + 8 * day)
			}
		])
		.run();
	const supplyPets = [
		{ supplyId: carprofen, companionId: ein },
		{ supplyId: heartworm, companionId: ein },
		{ supplyId: dogFood, companionId: ein },
		{ supplyId: poopBags, companionId: ein },
		{ supplyId: poopBags, companionId: edward },
		{ supplyId: flea, companionId: ein }
	];
	db.insert(schema.supplyCompanions).values(supplyPets).run();
	db.insert(schema.supplyEvents)
		.values([
			{
				id: 'seed-supply-event-carprofen',
				supplyId: carprofen,
				type: 'purchase',
				at: new Date(now - 7 * day),
				quantityDelta: 14,
				costMinor: 2400,
				currency: 'USD',
				createdBy: spike,
				merchant: clinic,
				productRef: 'ATV-2038'
			},
			{
				id: 'seed-supply-event-heartworm',
				supplyId: heartworm,
				type: 'purchase',
				at: new Date(now - 120 * day),
				quantityDelta: 6,
				createdBy: spike,
				merchant: clinic,
				productRef: 'ATV-1187'
			},
			{
				id: 'seed-supply-event-dog-food',
				supplyId: dogFood,
				type: 'purchase',
				at: new Date(now - 12 * day),
				createdBy: spike,
				merchant: shop,
				productRef: 'GPS-4471'
			},
			{
				id: 'seed-supply-event-poop-bags',
				supplyId: poopBags,
				type: 'purchase',
				at: new Date(now - 20 * day),
				createdBy: spike,
				merchant: shop
			},
			{
				id: 'seed-supply-event-flea',
				supplyId: flea,
				type: 'purchase',
				at: new Date(now - 90 * day),
				quantityDelta: 3,
				createdBy: spike,
				merchant: clinic
			}
		])
		.run();
	// The seed's supply events are all purchases.
	const purchases = db.select().from(schema.supplyEvents).all();
	db.insert(schema.supplyPurchaseCompanions)
		.values(
			purchases.flatMap((p) =>
				supplyPets
					.filter((link) => link.supplyId === p.supplyId)
					.map(({ companionId }) => ({ eventId: p.id, companionId }))
			)
		)
		.run();
	db.update(schema.medications)
		.set({ supplyId: carprofen })
		.where(eq(schema.medications.id, 'seed-med-ein-carprofen'))
		.run();
	db.update(schema.medications)
		.set({ supplyId: heartworm })
		.where(eq(schema.medications.id, 'seed-med-ein-heartworm'))
		.run();
}

type DemoExpense = {
	id: string;
	title: string;
	merchant: string;
	pets: string[];
	lines: [ExpenseCategory, number][];
	healthEventId?: string;
} & ({ daysAgo: number } | { at: number });

/**
 * Demo-only expenses: about a year of costs for the three pets, in the demo's
 * default currency. Nothing here repeats a supply purchase, which Spending
 * already counts. Vet bills take their day from the health event they link to,
 * so call this after seedContent and seedDemoIncidents. Called from
 * refreshDemoContent only; never from seedRows.
 */
export function seedDemoSpending(
	db: BetterSQLite3Database<typeof schema>,
	opts: { now: number }
): void {
	const now = opts.now;
	const day = 24 * 60 * 60 * 1000;
	const ein = SEED.companions.ein.id;
	const edward = SEED.companions.edward.id;
	const julia = SEED.companions.julia.id;
	const spike = SEED.admin.id;
	const jet = SEED.member.id;

	const eventTimes = new Map(
		db
			.select({ id: schema.healthEvents.id, at: schema.healthEvents.occurredAt })
			.from(schema.healthEvents)
			.all()
			.map((h) => [h.id, h.at.getTime()])
	);
	const vetBill = (
		id: string,
		title: string,
		pet: string,
		amountMinor: number,
		healthEventId: string
	): DemoExpense => {
		const at = eventTimes.get(healthEventId);
		if (at === undefined) throw new Error(`Demo expense ${id}: no health event ${healthEventId}`);
		return {
			id,
			title,
			merchant: clinic,
			pets: [pet],
			lines: [['medical', amountMinor]],
			healthEventId,
			at
		};
	};

	// The 1st of this month and of the 11 before it, so none is in the future and
	// the current month has an entry on the day it is seeded.
	const today = new Date(now);
	const insurance: DemoExpense[] = Array.from({ length: 12 }, (_, i) => ({
		id: `seed-expense-insurance-${i + 1}`,
		title: 'Pet insurance',
		merchant: 'Asteroid Belt Pet Mutual',
		pets: [ein, edward, julia],
		lines: [['insurance', 6800]],
		at: new Date(today.getFullYear(), today.getMonth() - i, 1).getTime()
	}));

	const bought = (
		id: string,
		daysAgo: number,
		title: string,
		pets: string[],
		lines: DemoExpense['lines']
	): DemoExpense => ({
		id: `seed-expense-${id}`,
		daysAgo,
		title,
		merchant: shop,
		pets,
		lines
	});

	const expenses: DemoExpense[] = [
		...insurance,
		bought('sardines', 0, 'Dried sardines', [ein], [['treats', 899]]),
		bought('cat-food-1', 5, 'Wet and dry cat food', [julia], [['food', 3850]]),
		bought('kibble-1', 27, 'Puppy kibble', [edward], [['food', 3299]]),
		bought(
			'toys-treats',
			34,
			'Toys and training treats',
			[ein, edward],
			[
				['toys', 2449],
				['treats', 1250]
			]
		),
		bought('dog-food-1', 42, 'Dog food', [ein], [['food', 4699]]),
		bought(
			'cat-run-1',
			55,
			'Cat food and litter',
			[julia],
			[
				['food', 3600],
				['supplies', 1875]
			]
		),
		bought('dog-food-2', 103, 'Dog food', [ein], [['food', 4699]]),
		bought('catnip', 152, 'Feather wand and catnip', [julia], [['toys', 1425]]),
		bought('kibble-2', 158, 'Puppy kibble', [edward], [['food', 3199]]),
		bought(
			'cat-run-2',
			190,
			'Cat food and litter',
			[julia],
			[
				['food', 3600],
				['supplies', 1795]
			]
		),
		bought('cat-food-2', 262, 'Wet and dry cat food', [julia], [['food', 3725]]),
		bought('dog-food-3', 79, 'Dog food', [ein], [['food', 4699]]),
		bought('kibble-3', 130, 'Puppy kibble', [edward], [['food', 3199]]),
		bought('dog-food-4', 226, 'Dog food', [ein], [['food', 4499]]),
		bought('dog-food-5', 296, 'Dog food', [ein], [['food', 4499]]),
		bought('cat-food-3', 330, 'Wet and dry cat food', [julia], [['food', 3725]]),
		vetBill('seed-expense-recheck', 'Leg recheck', ein, 8500, SEED.incidents.einLimp.recheckId),
		vetBill('seed-expense-checkup', 'Wellness checkup', ein, 12400, 'seed-health-1'),
		vetBill('seed-expense-ear', 'Ear drops and exam', edward, 9650, 'seed-health-5'),
		vetBill('seed-expense-dental', 'Dental cleaning', ein, 68500, 'seed-health-3'),
		vetBill('seed-expense-rabies', 'Rabies vaccination', ein, 4500, 'seed-health-2'),
		vetBill('seed-expense-spay', 'Spay surgery', edward, 42000, 'seed-health-4'),
		{
			id: 'seed-expense-bath-1',
			daysAgo: 64,
			title: 'Bath and trim',
			merchant: 'Mars Gate Grooming',
			pets: [ein],
			lines: [['grooming', 5500]]
		},
		{
			id: 'seed-expense-nails',
			daysAgo: 345,
			title: 'Nail trim',
			merchant: 'Mars Gate Grooming',
			pets: [edward],
			lines: [['grooming', 1800]]
		},
		{
			id: 'seed-expense-boarding-1',
			daysAgo: 68,
			title: 'Weekend boarding',
			merchant: 'Alba City Kennels',
			pets: [ein, edward],
			lines: [['boarding', 19500]]
		},
		{
			id: 'seed-expense-boarding-2',
			daysAgo: 214,
			title: 'Five nights boarding',
			merchant: 'Alba City Kennels',
			pets: [ein, edward],
			lines: [['boarding', 46000]]
		},
		{
			id: 'seed-expense-daycare-1',
			daysAgo: 16,
			title: 'Daycare day',
			merchant: 'Tharsis Dog Daycare',
			pets: [edward],
			lines: [['daycare', 3800]]
		},
		{
			id: 'seed-expense-daycare-2',
			daysAgo: 117,
			title: 'Daycare, three days',
			merchant: 'Tharsis Dog Daycare',
			pets: [edward],
			lines: [['daycare', 10500]]
		}
	];

	const dated = expenses.map((e) => ({ ...e, ms: 'at' in e ? e.at : now - e.daysAgo * day }));
	db.insert(schema.expenses)
		.values(
			dated.map((e, i) => ({
				id: e.id,
				title: e.title,
				merchant: e.merchant,
				spentOn: localDate(e.ms),
				currency: 'USD',
				healthEventId: e.healthEventId,
				createdAt: new Date(e.ms),
				createdBy: i % 2 ? jet : spike
			}))
		)
		.run();
	db.insert(schema.expenseLines)
		.values(
			expenses.flatMap((e) =>
				e.lines.map(([category, amountMinor], position) => ({
					id: `${e.id}-line-${position}`,
					expenseId: e.id,
					category,
					amountMinor,
					position
				}))
			)
		)
		.run();
	db.insert(schema.expenseCompanions)
		.values(
			expenses.flatMap((e) => e.pets.map((companionId) => ({ expenseId: e.id, companionId })))
		)
		.run();
}

/**
 * Wipes all demo content rows (companions + their cascade children,
 * plus explicit deletes for tables with user FK), then re-seeds
 * anchored to `now`. Also copies photo files.
 *
 * Called at boot and every 24h by startDemoRefreshScheduler.
 */
export function refreshDemoContent(db: SeedDb, demoMode: boolean, dataDir: string): void {
	// Fail closed: this is destructive (wipes every companion + rmSync of the
	// journal uploads dir). It must never run against a real instance. The caller
	// passes the live db, the RESOLVED DEMO_MODE flag, and DATA_DIR — this module
	// must not import the db/$env itself, because the Playwright test runner loads
	// it (via tests/lib/seed.ts) outside Vite, where those do not resolve. The flag
	// is resolved the same way the rest of the app resolves it, so it is correct
	// under both `vite dev` (.env) and production (process.env).
	if (!demoMode) {
		throw new Error('refreshDemoContent must only run with DEMO_MODE enabled');
	}
	const now = Date.now();
	db.transaction((tx) => {
		// Explicit deletes for tables that reference both users and companions
		// (cascade from companions alone would leave orphan rows if user deleted first)
		tx.delete(schema.caretakerShifts).run();
		tx.delete(schema.companionCaretakers).run();
		// quick_logs hangs off users, so the companion cascade below doesn't reach
		// it; delete explicitly (this cascades to quick_log_companions).
		tx.delete(schema.quickLogs).run();
		// Supplies don't hang off companions; deleting them cascades their links
		// and events. medications.supply_id is cleared by the companion cascade.
		tx.delete(schema.supplies).run();
		// Expenses don't hang off companions either; deleting them cascades their
		// lines and pet links.
		tx.delete(schema.expenses).run();
		// companions cascade to: journalEntries -> media, healthEvents -> media,
		// healthEventUpdates (-> media) and healthEventLinks,
		// weightEntries, dailyEvents, reminders, notes -> noteTags, media
		tx.delete(schema.companions).run();
		// custom_activities is restricted by daily_events/quick_log_items, so it
		// can only go once the companion cascade and quick_logs delete are done.
		tx.delete(schema.customActivities).run();
		// Shift runs past the 24h reseed interval so the caretaker stays on-shift
		// for the whole window between refreshes (issue #158).
		seedContent(tx as never, { now, shiftEndHours: 25 });
		seedDemoIncidents(tx as never, { now });
		seedDemoReminderHeadsUps(tx as never, { now });
		seedDemoMedications(tx as never, { now });
		seedDemoSupplies(tx as never, { now });
		seedDemoSpending(tx as never, { now });
	});
	copyDemoPhotoFiles(join(dataDir, 'uploads'), now);
}

let demoRefreshTimer: ReturnType<typeof setInterval> | null = null;

const DEMO_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Starts the 24-hour demo content refresh timer. Idempotent — calling twice
 * is a no-op. The timer is unref'd so it never keeps the process alive.
 */
export function startDemoRefreshScheduler(db: SeedDb, demoMode: boolean, dataDir: string): void {
	if (demoRefreshTimer) return;
	demoRefreshTimer = setInterval(() => {
		try {
			refreshDemoContent(db, demoMode, dataDir);
		} catch (err) {
			console.error('[demo] refresh failed:', err);
		}
	}, DEMO_REFRESH_INTERVAL_MS);
	demoRefreshTimer.unref();
	console.info('[demo] demo refresh scheduler started (24h interval)');
}

/**
 * Copies bundled demo asset JPEGs to the uploads directory, keyed by storageKey
 * derived from `now`. Clears stale dated journal dirs first so re-anchoring is
 * clean. Note media keys don't depend on the date, so they are overwritten in
 * place.
 */
export function copyDemoPhotoFiles(uploadsRoot: string, now: number): void {
	const assetsDir = resolveAssetsDir();
	const journalRoot = join(uploadsRoot, 'journal');
	rmSync(journalRoot, { recursive: true, force: true });
	const copies = [
		...buildPhotoManifest(now).map(({ filename, storageKey }) => ({ src: filename, storageKey })),
		...buildNoteMediaManifest().map(({ sourceAsset, storageKey }) => ({
			src: sourceAsset,
			storageKey
		}))
	];
	for (const { src: name, storageKey } of copies) {
		const src = join(assetsDir, name);
		const dest = join(uploadsRoot, storageKey);
		if (!existsSync(src)) continue;
		mkdirSync(dirname(dest), { recursive: true });
		copyFileSync(src, dest);
	}
}
