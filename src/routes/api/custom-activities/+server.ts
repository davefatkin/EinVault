import { apiRoute } from '#lib/server/auth/api-request.js';
import { listCustomActivitiesForApi } from '#lib/server/custom-activities.js';

// Bearer-token endpoint: list custom activities (archived included) so device
// setup can discover ids for POST /api/logs. Open to log-only tokens, like
// /api/quick-logs: it exposes names and flags, no care data.
export const GET = apiRoute(async () => {
	return Response.json({ customActivities: await listCustomActivitiesForApi() });
});
