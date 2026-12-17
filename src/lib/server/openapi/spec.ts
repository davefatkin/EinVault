import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { z } from './z';
import { NOTE_FILTER_MAX_TAGS } from '#lib/notes.js';
import {
	LogRequest,
	LogResponse,
	LogListResponse,
	LogUpdate,
	LoggedEvent,
	ApiError,
	JournalRequest,
	JournalReadResponse,
	JournalWriteResponse,
	JournalPhotoResponse,
	QuickLogList,
	CustomActivityList,
	ExecuteResponse,
	CompanionList,
	Companion,
	HealthRequest,
	HealthList,
	HealthWriteResponse,
	WeightRequest,
	WeightList,
	WeightWriteResponse,
	ReminderList,
	CompleteResponse,
	SkipResponse,
	ShiftList,
	UserList,
	Note,
	NoteList,
	NoteWriteResponse,
	NoteCreate,
	NoteUpdate,
	IncidentUpdate,
	IncidentUpdateRequest,
	IncidentUpdatePatch,
	IncidentUpdateList,
	IncidentLinkList,
	IncidentLinkRequest,
	IncidentLinkResponse,
	IncidentResolveRequest,
	HealthEvent,
	MedicationList,
	MedicationDoseRequest,
	MedicationDoseResponse
} from './schemas';

// Builds the OpenAPI 3.1 document from the shared zod schemas. Paths are
// registered here (central assembly) rather than as side effects in each
// +server.ts, since SvelteKit only imports a route module when it is hit.
export function buildOpenApiDocument() {
	const registry = new OpenAPIRegistry();

	registry.registerComponent('securitySchemes', 'bearerAuth', {
		type: 'http',
		scheme: 'bearer',
		description: 'An API token from Settings → API tokens.'
	});
	const secured = [{ bearerAuth: [] as string[] }];

	const errorResponse = (description: string) => ({
		description,
		content: { 'application/json': { schema: ApiError } }
	});

	const paginationQuery = {
		limit: z.number().int().optional().openapi({ description: '1-200, default 50.' }),
		offset: z.number().int().optional().openapi({ description: 'Default 0, max 100000.' })
	};

	registry.registerPath({
		method: 'post',
		path: '/api/logs',
		tags: ['logs'],
		summary: 'Log a daily event',
		description:
			'Creates one daily event per target companion. The token acts as its user, so caretaker shift/assignment rules still apply. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			body: { content: { 'application/json': { schema: LogRequest } }, required: true }
		},
		responses: {
			201: {
				description: 'Created',
				content: { 'application/json': { schema: LogResponse } }
			},
			400: errorResponse(
				"Invalid body (invalidType, noCompanions, noteTooLong, …); typeNotAllowedForSpecies when a target companion's species can't have the activity."
			),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('noActiveShift / notAssigned'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/logs',
		tags: ['logs'],
		summary: 'Read back logged daily events',
		description:
			'Newest first. Paginated with limit/offset; see hasMore. Requires a full-scope token.',
		security: secured,
		request: {
			query: z.object({
				companionId: z.string().openapi({ description: 'Required target companion.' }),
				date: z.string().optional().openapi({ description: 'YYYY-MM-DD; omit for all.' }),
				...paginationQuery
			})
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: LogListResponse } } },
			400: errorResponse('noCompanions / invalidDate / invalidPagination'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / notAssigned'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	const logIdParam = z.object({ id: z.string().openapi({ description: 'Daily event id.' }) });

	registry.registerPath({
		method: 'patch',
		path: '/api/logs/{id}',
		tags: ['logs'],
		summary: 'Update a logged daily event',
		description:
			'Partial update of notes, durationMinutes and loggedAt; fields left out are unchanged, null clears notes or durationMinutes. A durationMinutes value on an activity that takes no duration (a meal, or a custom activity with hasDuration false) is rejected with invalidDuration. Type and subtypes cannot be changed here. Full-scope member or admin tokens only; caretaker tokens get 403. Safe to retry: the same body gives the same result.',
		security: secured,
		request: {
			params: logIdParam,
			body: { content: { 'application/json': { schema: LogUpdate } }, required: true }
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: LoggedEvent } } },
			400: errorResponse('noteTooLong / invalidDuration / invalidLoggedAt / invalidBody'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / forbidden'),
			404: errorResponse('notFound (also for events on companions the token cannot access)'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'delete',
		path: '/api/logs/{id}',
		tags: ['logs'],
		summary: 'Delete a logged daily event',
		description:
			'Full-scope member or admin tokens only; caretaker tokens get 403. Not idempotent: retrying after a lost response returns 404.',
		security: secured,
		request: { params: logIdParam },
		responses: {
			204: { description: 'Deleted' },
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / forbidden'),
			404: errorResponse('notFound (also for events on companions the token cannot access)'),
			429: errorResponse('Rate limited')
		}
	});

	const binaryFile = z.string().openapi({ format: 'binary' });
	registry.registerPath({
		method: 'post',
		path: '/api/journal/photos',
		tags: ['journal'],
		summary: "Add a photo or video to a companion's journal day",
		description:
			"The raw file is the request body and its Content-Type the media type; this is not a multipart upload. Images are resized and re-encoded as JPEG (GIFs are kept). Creates the day's journal entry if there is none. Counts toward the daily media cap. Caretaker tokens may only add to today's entry of an assigned companion while on shift. Not idempotent: a retry adds a second copy.",
		security: secured,
		request: {
			query: z.object({
				companionId: z.string().openapi({ description: 'Required target companion.' }),
				date: z.string().optional().openapi({ description: 'YYYY-MM-DD; defaults to today.' }),
				caption: z.string().optional().openapi({ description: 'Optional caption.' }),
				filename: z.string().optional().openapi({
					description: 'Optional original file name, kept for display; cut to 255 characters.'
				})
			}),
			body: {
				content: {
					'image/jpeg': { schema: binaryFile },
					'image/png': { schema: binaryFile },
					'image/webp': { schema: binaryFile },
					'image/gif': { schema: binaryFile },
					'video/mp4': { schema: binaryFile },
					'video/webm': { schema: binaryFile },
					'video/quicktime': { schema: binaryFile }
				},
				required: true
			}
		},
		responses: {
			201: {
				description: 'Created',
				content: { 'application/json': { schema: JournalPhotoResponse } }
			},
			400: errorResponse(
				'noCompanions / noTargets (unknown or archived companion) / invalidDate / captionTooLong / noFileProvided / invalidFileType / fileTooLarge / maxMediaExceeded'
			),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('noActiveShift / notAssigned / forbidden (caretaker, not today)'),
			404: errorResponse('API disabled'),
			413: { description: 'Body larger than the server’s BODY_SIZE_LIMIT; no stable code' },
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/journal',
		tags: ['journal'],
		summary: "Read back a companion's journal entry for a day",
		description: 'Returns the entry or { entry: null }. Requires a full-scope token.',
		security: secured,
		request: {
			query: z.object({
				companionId: z.string().openapi({ description: 'Required target companion.' }),
				date: z.string().optional().openapi({ description: 'YYYY-MM-DD; defaults to today.' })
			})
		},
		responses: {
			200: {
				description: 'OK',
				content: { 'application/json': { schema: JournalReadResponse } }
			},
			400: errorResponse('noCompanions / invalidDate'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / notAssigned'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/journal',
		tags: ['journal'],
		summary: 'Upsert a journal entry',
		description:
			'Replaces the day’s body/mood (partial: absent keys are preserved). Caretakers may only write today. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			body: { content: { 'application/json': { schema: JournalRequest } }, required: true }
		},
		responses: {
			201: {
				description: 'Created',
				content: { 'application/json': { schema: JournalWriteResponse } }
			},
			400: errorResponse('invalidDate / journalTooLong / invalidBody / invalidMood'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('forbidden (caretaker non-today) / notAssigned'),
			404: errorResponse('API disabled'),
			409: errorResponse('idempotencyKeyReused'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/custom-activities',
		tags: ['logs'],
		summary: 'List custom activities',
		description:
			'Ids for the customActivityId field of POST /api/logs (type "other"). Includes archived activities, which still accept new logs.',
		security: secured,
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: CustomActivityList } } },
			401: errorResponse('Missing or invalid token'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/quick-logs',
		tags: ['quick-logs'],
		summary: "List the token user's enabled quick logs",
		description: 'Discovery for ids used by POST /api/quick-logs/{id}/execute.',
		security: secured,
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: QuickLogList } } },
			401: errorResponse('Missing or invalid token'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/quick-logs/{id}/execute',
		tags: ['quick-logs'],
		summary: 'Run a configured quick log',
		description:
			'Body optional: { companionIds?, loggedAt? }. loggedAt applies to activity items only; doses are always recorded at the current time. With no body, the remembered/assigned target set is used. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			params: z.object({ id: z.string() })
		},
		responses: {
			201: {
				description: 'Created',
				content: { 'application/json': { schema: ExecuteResponse } }
			},
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('noActiveShift / notAssigned'),
			404: errorResponse('Not found (also returned when the id is not owned by the token user)'),
			409: errorResponse('idempotencyKeyReused'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/companions',
		tags: ['companions'],
		summary: 'List companions the token user may target',
		description:
			'Full-scope tokens get the full companion shape; write-scope tokens get a minimal projection without PII.',
		security: secured,
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: CompanionList } } },
			401: errorResponse('Missing or invalid token'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/companions/{companionId}',
		tags: ['companions'],
		summary: 'Get one companion the token user may target',
		description:
			'Full-scope tokens get the full companion shape; write-scope tokens get a minimal projection without PII. An id the token cannot access reads as 404 (no enumeration); an archived companion also reads as 404, not as a distinguishable "deleted" state.',
		security: secured,
		request: {
			params: z.object({ companionId: z.string() })
		},
		responses: {
			200: {
				description: 'OK',
				content: { 'application/json': { schema: z.object({ companion: Companion }) } }
			},
			401: errorResponse('Missing or invalid token'),
			404: errorResponse('Not found (also returned when the id is not owned by the token user)'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/health-events',
		tags: ['health'],
		summary: 'Log a health event',
		description:
			'Creates one health event for a companion (vet visit, vaccination, medication, procedure, other, or incident). The token acts as its user, so caretaker shift/assignment rules still apply. Type "incident" opens an ongoing incident (optional severity; no vetName/vetClinic) and is for owner tokens only. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			body: { content: { 'application/json': { schema: HealthRequest } }, required: true }
		},
		responses: {
			201: {
				description: 'Created',
				content: { 'application/json': { schema: HealthWriteResponse } }
			},
			400: errorResponse(
				'invalidType / titleRequired / noteTooLong / invalidOccurredAt / invalidSeverity / invalidField'
			),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse(
				'notAssigned / noActiveShift / forbidden (caretaker creating an incident)'
			),
			404: errorResponse('API disabled'),
			409: errorResponse('idempotencyKeyReused'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/health-events',
		tags: ['health'],
		summary: "Read back a companion's health events",
		description:
			'Newest first by occurredAt. Paginated with limit/offset; see hasMore. Requires a full-scope token.',
		security: secured,
		request: {
			query: z.object({
				companionId: z.string().openapi({ description: 'Required target companion.' }),
				date: z.string().optional().openapi({ description: 'YYYY-MM-DD; omit for all.' }),
				...paginationQuery
			})
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: HealthList } } },
			400: errorResponse('noCompanions / invalidDate / invalidPagination'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / notAssigned'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/weight',
		tags: ['weight'],
		summary: 'Log a weight entry',
		description:
			'Creates one weight entry for a companion. The token acts as its user, so caretaker shift/assignment rules still apply. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			body: { content: { 'application/json': { schema: WeightRequest } }, required: true }
		},
		responses: {
			201: {
				description: 'Created',
				content: { 'application/json': { schema: WeightWriteResponse } }
			},
			400: errorResponse('invalidWeight / invalidUnit / noteTooLong / invalidRecordedAt'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('notAssigned / noActiveShift'),
			404: errorResponse('API disabled'),
			409: errorResponse('idempotencyKeyReused'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/weight',
		tags: ['weight'],
		summary: "Read back a companion's weight entries",
		description:
			'Newest first by recordedAt. Paginated with limit/offset; see hasMore. Requires a full-scope token.',
		security: secured,
		request: {
			query: z.object({
				companionId: z.string().openapi({ description: 'Required target companion.' }),
				...paginationQuery
			})
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: WeightList } } },
			400: errorResponse('noCompanions / invalidPagination'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / notAssigned'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'delete',
		path: '/api/weight/{id}',
		tags: ['weight'],
		summary: 'Delete a weight entry',
		description:
			'Full-scope member or admin tokens only; caretaker tokens get 403. Not idempotent: retrying after a lost response returns 404.',
		security: secured,
		request: { params: z.object({ id: z.string().openapi({ description: 'Weight entry id.' }) }) },
		responses: {
			204: { description: 'Deleted' },
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / forbidden'),
			404: errorResponse('notFound (also for entries on companions the token cannot access)'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/reminders',
		tags: ['reminders'],
		summary: "List the token user's reminders",
		description:
			'Paginated with limit/offset; see hasMore. Without companionId, lists across every companion the token user may access. Requires a full-scope token.',
		security: secured,
		request: {
			query: z.object({
				companionId: z
					.string()
					.optional()
					.openapi({ description: 'Omit to list across all allowed companions.' }),
				status: z
					.enum(['due', 'all'])
					.optional()
					.openapi({ description: 'Defaults to due (not yet completed).' }),
				...paginationQuery
			})
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: ReminderList } } },
			400: errorResponse('invalidStatus / invalidPagination'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / notAssigned'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/reminders/{id}/complete',
		tags: ['reminders'],
		summary: 'Mark a reminder done',
		description:
			'Completing a recurring reminder spawns its next occurrence (nextReminderId); a one-off reminder returns nextReminderId: null. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			params: z.object({ id: z.string() })
		},
		responses: {
			200: {
				description: 'OK',
				content: { 'application/json': { schema: CompleteResponse } }
			},
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('noActiveShift / notAssigned'),
			404: errorResponse('Not found (unknown id or a companion this token cannot access)'),
			409: errorResponse('alreadyCompleted / idempotencyKeyReused'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/medications',
		tags: ['medications'],
		summary: 'List medications',
		description:
			'Medications for one companion (companionId) or every companion the token may access. status=active (default) or all; caretakers only ever get active ones. Works with full- and write-scope tokens so a log-only device can find ids for POST /api/medications/{id}/doses. Write-scope tokens get active medications only, with just id, companionId, name, active and nextDueAt.',
		security: secured,
		request: {
			query: z.object({
				companionId: z.string().optional(),
				status: z.enum(['active', 'all']).optional()
			})
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: MedicationList } } },
			400: errorResponse('invalidStatus'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('notAssigned'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/medications/{id}/doses',
		tags: ['medications'],
		summary: 'Record a medication dose',
		description:
			'Body optional: { givenAt?, note? }. The dose completes a linked reminder occurrence (completedReminderId) when one matches: the latest missed occurrence from an earlier day (older missed ones are skipped), else the earliest open one due no more than 3 hours after givenAt on the same day. Otherwise a standalone dose is written and no reminder changes. The token acts as its user, so a caretaker must be on shift and assigned. A givenAt before the start date is a 400 (givenBeforeStart), and so is one more than 5 minutes ahead of the server clock (givenInFuture; up to 5 minutes ahead counts as now); an ended medication is a 409. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			params: z.object({ id: z.string() }),
			body: { content: { 'application/json': { schema: MedicationDoseRequest } }, required: false }
		},
		responses: {
			201: {
				description: 'Created',
				content: { 'application/json': { schema: MedicationDoseResponse } }
			},
			400: errorResponse(
				'invalidGivenAt / givenBeforeStart / givenInFuture / noteTooLong / invalidBody'
			),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('noActiveShift'),
			404: errorResponse('Not found (unknown id or a companion this token cannot access)'),
			409: errorResponse('medicationEnded / idempotencyKeyReused'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/reminders/{id}/skip',
		tags: ['reminders'],
		summary: 'Skip a recurring reminder occurrence',
		description:
			'Resolves the current occurrence without a done record and spawns the next occurrence (nextReminderId). Only recurring reminders can be skipped. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			params: z.object({ id: z.string() })
		},
		responses: {
			200: {
				description: 'OK',
				content: { 'application/json': { schema: SkipResponse } }
			},
			400: errorResponse('notRecurring'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('noActiveShift / notAssigned'),
			404: errorResponse('Not found (unknown id or a companion this token cannot access)'),
			409: errorResponse('alreadyCompleted / idempotencyKeyReused'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/shifts',
		tags: ['shifts'],
		summary: 'List the caretaker shift schedule',
		description:
			'Most recent shifts first; use from/to to window further back. Paginated with limit/offset; see hasMore. admin/member see every shift; a caretaker sees only their own. Requires a full-scope token.',
		security: secured,
		request: {
			query: z.object({
				from: z.string().optional().openapi({ description: 'YYYY-MM-DD; filters by shift end.' }),
				to: z.string().optional().openapi({ description: 'YYYY-MM-DD; filters by shift start.' }),
				...paginationQuery
			})
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: ShiftList } } },
			400: errorResponse('invalidDate / invalidPagination'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/users',
		tags: ['users'],
		summary: 'List the user roster, scoped to what the token user may see',
		description:
			'Role-scoped visibility: an admin token sees every user; a member token sees everyone except admins; a caretaker token sees only themselves. Paginated with limit/offset; see hasMore. Requires a full-scope token.',
		security: secured,
		request: {
			query: z.object({
				...paginationQuery
			})
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: UserList } } },
			400: errorResponse('invalidPagination'),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	const noteIdParam = z.object({ id: z.string() });

	registry.registerPath({
		method: 'get',
		path: '/api/notes',
		tags: ['notes'],
		summary: "List a companion's notes",
		description:
			'Pinned first, then most recently updated. Paginated with limit/offset; see hasMore. Requires a full-scope token; caretaker tokens get 403.',
		security: secured,
		request: {
			query: z.object({
				companionId: z.string().openapi({ description: 'Required target companion.' }),
				tag: z.array(z.string()).max(NOTE_FILTER_MAX_TAGS).optional().openapi({
					description: 'Filter by tag. Repeat for several tags (up to 20); see `match`.'
				}),
				match: z.enum(['any', 'all']).optional().openapi({
					description:
						'How several tags combine: `any` (default) returns notes with at least one, `all` only notes with every tag.'
				}),
				pinned: z.enum(['true', 'false']).optional(),
				...paginationQuery
			})
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: NoteList } } },
			400: errorResponse(
				'noCompanions / invalidPinned / invalidMatch / tooManyFilterTags / invalidPagination'
			),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / forbidden / notAssigned'),
			404: errorResponse('API disabled'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/notes',
		tags: ['notes'],
		summary: 'Create a note',
		description:
			'Creates one note for a companion. Requires a full-scope token; caretaker tokens get 403. Send an Idempotency-Key header to make a retry a no-op.',
		security: secured,
		request: {
			body: { content: { 'application/json': { schema: NoteCreate } }, required: true }
		},
		responses: {
			201: {
				description: 'Created',
				content: { 'application/json': { schema: NoteWriteResponse } }
			},
			400: errorResponse(
				'titleRequired / titleTooLong / invalidTitle / bodyTooLong / tooManyTags / invalidTag / noTargets / invalidBody'
			),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / forbidden'),
			404: errorResponse('API disabled'),
			409: errorResponse('idempotencyKeyReused'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'get',
		path: '/api/notes/{id}',
		tags: ['notes'],
		summary: 'Read one note',
		security: secured,
		request: { params: noteIdParam },
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: Note } } },
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / forbidden'),
			404: errorResponse('notFound (also for notes on companions the token cannot access)'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'patch',
		path: '/api/notes/{id}',
		tags: ['notes'],
		summary: 'Update a note',
		description:
			'Partial update; fields left out are unchanged. `tags` replaces the whole set. Safe to retry: the same body gives the same result.',
		security: secured,
		request: {
			params: noteIdParam,
			body: { content: { 'application/json': { schema: NoteUpdate } }, required: true }
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: Note } } },
			400: errorResponse(
				'titleRequired / titleTooLong / invalidTitle / bodyTooLong / tooManyTags / invalidTag / invalidBody'
			),
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / forbidden'),
			404: errorResponse('notFound'),
			429: errorResponse('Rate limited')
		}
	});

	registry.registerPath({
		method: 'delete',
		path: '/api/notes/{id}',
		tags: ['notes'],
		summary: 'Delete a note',
		description: 'Not idempotent: retrying after a lost response returns 404.',
		security: secured,
		request: { params: noteIdParam },
		responses: {
			204: { description: 'Deleted' },
			401: errorResponse('Missing or invalid token'),
			403: errorResponse('writeScopeReadOnly / forbidden'),
			404: errorResponse('notFound'),
			429: errorResponse('Rate limited')
		}
	});

	const incidentParam = z.object({ id: z.string().openapi({ description: 'Incident id.' }) });
	const incidentUpdateParam = z.object({
		id: z.string().openapi({ description: 'Incident id.' }),
		updateId: z.string()
	});
	const ownerErrors = {
		401: errorResponse('Missing or invalid token'),
		403: errorResponse('writeScopeReadOnly / forbidden (caretaker tokens)'),
		404: errorResponse('notFound (also for incidents on companions the token cannot access)'),
		429: errorResponse('Rate limited')
	};
	const ownerOnly = 'Full-scope member or admin tokens only; caretaker tokens get 403.';

	registry.registerPath({
		method: 'get',
		path: '/api/health-events/{id}/updates',
		tags: ['health'],
		summary: "List an incident's updates",
		description: `Oldest first. ${ownerOnly}`,
		security: secured,
		request: { params: incidentParam },
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: IncidentUpdateList } } },
			...ownerErrors
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/health-events/{id}/updates',
		tags: ['health'],
		summary: 'Add an update to an incident',
		description: `${ownerOnly} No media upload over the API. Send an Idempotency-Key header to make a retry a no-op.`,
		security: secured,
		request: {
			params: incidentParam,
			body: { content: { 'application/json': { schema: IncidentUpdateRequest } }, required: true }
		},
		responses: {
			201: { description: 'Created', content: { 'application/json': { schema: IncidentUpdate } } },
			400: errorResponse('bodyRequired / bodyTooLong / invalidSeverity / invalidOccurredAt'),
			409: errorResponse('idempotencyKeyReused'),
			...ownerErrors
		}
	});

	registry.registerPath({
		method: 'patch',
		path: '/api/health-events/{id}/updates/{updateId}',
		tags: ['health'],
		summary: 'Edit an incident update',
		description: 'Partial update; fields left out are unchanged, severity null clears it.',
		security: secured,
		request: {
			params: incidentUpdateParam,
			body: { content: { 'application/json': { schema: IncidentUpdatePatch } }, required: true }
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: IncidentUpdate } } },
			400: errorResponse('bodyRequired / bodyTooLong / invalidSeverity / invalidOccurredAt'),
			...ownerErrors
		}
	});

	registry.registerPath({
		method: 'delete',
		path: '/api/health-events/{id}/updates/{updateId}',
		tags: ['health'],
		summary: 'Delete an incident update',
		description: 'Not idempotent: retrying after a lost response returns 404.',
		security: secured,
		request: { params: incidentUpdateParam },
		responses: { 204: { description: 'Deleted' }, ...ownerErrors }
	});

	registry.registerPath({
		method: 'get',
		path: '/api/health-events/{id}/links',
		tags: ['health'],
		summary: 'List health events linked to an incident',
		description: ownerOnly,
		security: secured,
		request: { params: incidentParam },
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: IncidentLinkList } } },
			...ownerErrors
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/health-events/{id}/links',
		tags: ['health'],
		summary: 'Link a health event to an incident',
		description: `The event must be a non-incident of the same companion. Linking twice is a no-op. ${ownerOnly}`,
		security: secured,
		request: {
			params: incidentParam,
			body: { content: { 'application/json': { schema: IncidentLinkRequest } }, required: true }
		},
		responses: {
			201: {
				description: 'Linked',
				content: { 'application/json': { schema: IncidentLinkResponse } }
			},
			400: errorResponse('invalidLink'),
			409: errorResponse('idempotencyKeyReused'),
			...ownerErrors
		}
	});

	registry.registerPath({
		method: 'delete',
		path: '/api/health-events/{id}/links',
		tags: ['health'],
		summary: 'Unlink a health event from an incident',
		security: secured,
		request: {
			params: incidentParam,
			query: z.object({ healthEventId: z.string() })
		},
		responses: {
			204: { description: 'Unlinked' },
			400: errorResponse('invalidBody (missing healthEventId)'),
			...ownerErrors
		}
	});

	registry.registerPath({
		method: 'post',
		path: '/api/health-events/{id}/resolve',
		tags: ['health'],
		summary: 'Resolve or reopen an incident',
		description: `Omit resolvedAt to resolve now, send an ISO time to resolve then, send null to reopen. ${ownerOnly}`,
		security: secured,
		request: {
			params: incidentParam,
			body: { content: { 'application/json': { schema: IncidentResolveRequest } }, required: true }
		},
		responses: {
			200: { description: 'OK', content: { 'application/json': { schema: HealthEvent } } },
			400: errorResponse('invalidOccurredAt / resolvedBeforeStart'),
			409: errorResponse('idempotencyKeyReused'),
			...ownerErrors
		}
	});

	const generator = new OpenApiGeneratorV31(registry.definitions);
	return generator.generateDocument({
		openapi: '3.1.0',
		info: {
			// API contract version, versioned independently of the app's release
			// number: bump minor for additive changes, major for breaking ones.
			title: 'EinVault API',
			version: '1.5.0',
			description:
				'Headless HTTP API for smart buttons, scripts, and devices: log events and journal entries, record health and weight, list and complete reminders, manage notes, and read companions, shifts, and the user roster.'
		},
		servers: [{ url: '/' }]
	});
}
