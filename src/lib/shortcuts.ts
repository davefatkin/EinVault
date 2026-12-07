// Ctrl/Cmd keyboard shortcuts shared across the app. Alt is excluded so
// AltGr combinations (Ctrl+Alt on Windows) still type their character.

export function isModShortcut(e: KeyboardEvent, key: string): boolean {
	return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === key;
}

/** Write/Preview toggle in markdown editors. */
export function isPreviewToggle(e: KeyboardEvent): boolean {
	return isModShortcut(e, 'p');
}

const APPLE_PLATFORM = /mac|iphone|ipad|ipod/i;

/** Shortcut label for the current platform. Call after mount; SSR has no navigator. */
export function modKeyLabel(platform: string, key: string): string {
	return APPLE_PLATFORM.test(platform) ? `⌘${key}` : `Ctrl+${key}`;
}

/** The same shortcut as separate keys, for keycaps. Call after mount. */
export function modKeys(platform: string, key: string): string[] {
	return [APPLE_PLATFORM.test(platform) ? '⌘' : 'Ctrl', key];
}

/** Stands for the space bar in emojiPickerKeys; callers show it translated. */
export const SPACE_KEY = 'Space';

/** Mac symbol keys read aloud as their symbol name; callers give a spoken one. */
export const SPOKEN_KEY_MESSAGES = {
	'⌃': 'common.keyControl',
	'⌘': 'common.keyCommand',
	[SPACE_KEY]: 'common.keySpace'
} as const;

/**
 * Keys that open the system emoji picker, or null where there is no standard
 * one (Linux) or a touch keyboard has its own (phones, tablets). Call after
 * mount; SSR has no navigator. iPadOS Safari reports itself as a Mac, so
 * touch points tell it apart from a real one.
 */
export function emojiPickerKeys(platform: string, maxTouchPoints = 0): string[] | null {
	if (/^mac/i.test(platform)) return maxTouchPoints > 1 ? null : ['⌃', '⌘', SPACE_KEY];
	if (/^win/i.test(platform)) return ['Win', '.'];
	return null;
}
