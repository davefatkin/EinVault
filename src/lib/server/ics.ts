import { getVtimezoneComponent } from '@touch4it/ical-timezones';

export function icsDate(d: Date): string {
	return d
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d{3}/, '');
}

export function icsEscape(s: string): string {
	return s
		.replace(/\r\n|\r/g, '\n')
		.replace(/\\/g, '\\\\')
		.replace(/;/g, '\\;')
		.replace(/,/g, '\\,')
		.replace(/\n/g, '\\n');
}

// RFC 5545 line folding: max 75 octets per line, continuations begin with a
// single space. Counts UTF-8 bytes and never splits a multi-byte sequence.
export function foldLine(line: string): string {
	const bytes = new TextEncoder().encode(line);
	if (bytes.length <= 75) return line;
	const dec = new TextDecoder();
	const out: string[] = [];
	let start = 0;
	let limit = 75; // continuations get 74 (leading space makes 75)
	while (start < bytes.length) {
		let end = Math.min(start + limit, bytes.length);
		while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--; // back off a continuation byte
		out.push(dec.decode(bytes.subarray(start, end)));
		start = end;
		limit = 74;
	}
	return out.join('\r\n ');
}

function partsInZone(d: Date, tz: string, withTime: boolean): Record<string, string> {
	const fmt = new Intl.DateTimeFormat('en-CA', {
		timeZone: tz,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		...(withTime ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : {})
	});
	const acc: Record<string, string> = {};
	for (const p of fmt.formatToParts(d)) if (p.type !== 'literal') acc[p.type] = p.value;
	return acc;
}

// YYYYMMDDTHHMMSS wall-clock in `tz` (for DTSTART;TZID=...).
export function icsLocal(d: Date, tz: string): string {
	const p = partsInZone(d, tz, true);
	return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}`;
}

// YYYYMMDD calendar day in `tz` (for all-day VALUE=DATE).
export function icsDateOnly(d: Date, tz: string): string {
	const p = partsInZone(d, tz, false);
	return `${p.year}${p.month}${p.day}`;
}

// True when the wall clock in `tz` is exactly 00:00:00.
export function isMidnightInZone(d: Date, tz: string): boolean {
	const p = partsInZone(d, tz, true);
	return p.hour === '00' && p.minute === '00' && p.second === '00';
}

// The calendar day after a YYYYMMDD string (pure calendar arithmetic).
export function nextIcsDay(day: string): string {
	const t = new Date(
		Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)) + 1)
	);
	const mm = String(t.getUTCMonth() + 1).padStart(2, '0');
	const dd = String(t.getUTCDate()).padStart(2, '0');
	return `${t.getUTCFullYear()}${mm}${dd}`;
}

export type TimezoneProblem = 'unset' | 'invalid' | null;

// Why a configured TZ value cannot be used, or null when it is fine.
export function timezoneProblem(raw: string | undefined): TimezoneProblem {
	const trimmed = raw?.trim();
	if (!trimmed) return 'unset';
	try {
		new Intl.DateTimeFormat('en', { timeZone: trimmed });
		return null;
	} catch {
		return 'invalid';
	}
}

// A complete VTIMEZONE component for an IANA zone, or null if unknown.
export function vtimezoneBlock(tz: string): string | null {
	try {
		const block = getVtimezoneComponent(tz);
		return block ? block.trim() : null;
	} catch {
		return null;
	}
}
