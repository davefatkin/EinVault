import type { UserRole } from '#lib/server/validation.js';

// Role enforcement for the owner and caretaker UIs, keyed on the route group
// and run in hooks.server.ts for every request.
//
// The (app), (admin) and (caretaker) layouts check roles in load(), but neither
// kind of request can rely on that:
// - SvelteKit runs a form action before any load, so a layout check never
//   protects a POST.
// - A client-side data request (__data.json) names which loads to rerun, so it
//   can skip the layouts and run only the page's load. A page load that neither
//   awaits parent() nor checks the role itself would then run for anyone.
//
// Keying on the group means a new page or action under a guarded group is
// covered without remembering a per-route check. Routes outside these groups
// (api, auth, setup, 2fa-setup) enforce their own rules.

export type RouteGuardDecision = 'allow' | 'unauthenticated' | 'forbidden';

export type RouteReadAction =
	{ type: 'allow' } | { type: 'redirect'; location: string } | { type: 'forbidden' };

const OWNER_GROUP = '/(app)';
const ADMIN_GROUP = '/(app)/(admin)';
const CARETAKER_GROUP = '/(caretaker)';

function inGroup(routeId: string, group: string): boolean {
	return routeId === group || routeId.startsWith(group + '/');
}

/** Who may use a route at all, by its group. */
export function routeGroupDecision(
	routeId: string | null,
	user: { role: UserRole } | null
): RouteGuardDecision {
	if (!routeId) return 'allow';
	if (inGroup(routeId, OWNER_GROUP)) {
		if (!user) return 'unauthenticated';
		if (user.role === 'caretaker') return 'forbidden';
		if (inGroup(routeId, ADMIN_GROUP) && user.role !== 'admin') return 'forbidden';
		return 'allow';
	}
	if (inGroup(routeId, CARETAKER_GROUP)) {
		if (!user) return 'unauthenticated';
		if (user.role !== 'caretaker') return 'forbidden';
		return 'allow';
	}
	return 'allow';
}

/**
 * What a read (GET/HEAD) of a guarded route gets. Mirrors the layouts: signed-out
 * users go to the login page, caretakers to /care, owners out of the caretaker
 * UI to /, and members reading an admin page get a 403.
 */
export function routeGroupReadAction(
	routeId: string | null,
	user: { role: UserRole } | null
): RouteReadAction {
	const decision = routeGroupDecision(routeId, user);
	if (decision === 'allow') return { type: 'allow' };
	if (decision === 'unauthenticated' || !user) return { type: 'redirect', location: '/auth/login' };
	if (user.role === 'caretaker') return { type: 'redirect', location: '/care' };
	if (routeId && inGroup(routeId, CARETAKER_GROUP)) return { type: 'redirect', location: '/' };
	return { type: 'forbidden' };
}
