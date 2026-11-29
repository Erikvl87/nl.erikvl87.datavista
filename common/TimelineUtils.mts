import { TimelineBlock } from '../datavistasettings/TimelineSettings.mjs';

/** At most this many blocks are kept per timeline, so the stored settings stay small. */
export const MAX_TIMELINE_BLOCKS = 1000;

/** Blocks that ended longer ago than this are dropped when a block is added. */
export const TIMELINE_RETENTION_MS = 7 * 24 * 3600 * 1000;

const HAS_TIMEZONE = /(Z|[+-]\d{2}:?\d{2})$/i;
const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;

/**
 * Offset of a timezone from UTC at a moment, in milliseconds (local time minus UTC).
 */
function timezoneOffsetMs(utcMs: number, timeZone: string): number {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric', month: '2-digit', day: '2-digit',
		hour: '2-digit', minute: '2-digit', second: '2-digit',
	}).formatToParts(new Date(utcMs));
	const get = (type: string): number => Number(parts.find(p => p.type === type)!.value);
	const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
	return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/**
 * Parse a time given to a flow card. Accepts ISO 8601 with `Z` or an offset, a local `YYYY-MM-DDTHH:MM[:SS]`
 * (read in Homey's timezone, like the countdown card), or a number of milliseconds since 1970.
 * @throws When the value can't be read as a time.
 */
export function parseTimelineTime(raw: unknown, timeZone: string): Date {
	if (typeof raw === 'number' && Number.isFinite(raw)) return new Date(raw);
	if (typeof raw !== 'string' || raw.trim() === '') throw new Error(`Missing time`);

	const value = raw.trim();
	if (HAS_TIMEZONE.test(value)) {
		const date = new Date(value);
		if (isNaN(date.getTime())) throw new Error(`Invalid time: "${value}"`);
		return date;
	}

	const m = LOCAL_DATETIME.exec(value);
	if (m == null) throw new Error(`Invalid time: "${value}". Use YYYY-MM-DDTHH:MM, optionally with Z or an offset like +01:00.`);
	const [, y, mo, d, h, mi, s] = m;
	const asUtc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0));
	// Two passes, so a time right after a daylight saving switch gets the offset that applies then
	const first = asUtc - timezoneOffsetMs(asUtc, timeZone);
	const second = asUtc - timezoneOffsetMs(first, timeZone);
	return new Date(second);
}

/**
 * Read a color: `#rrggbb` or `#rgb`. Empty means "pick one automatically".
 * @throws When the value is not a hex color.
 */
export function parseTimelineColor(raw: unknown): string | null {
	if (raw == null || raw === '') return null;
	if (typeof raw !== 'string') throw new Error(`Invalid color: ${JSON.stringify(raw)}`);
	const value = raw.trim().toLowerCase();
	if (/^#[0-9a-f]{6}$/.test(value)) return value;
	if (/^#[0-9a-f]{3}$/.test(value)) return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
	throw new Error(`Invalid color: "${raw}". Use a hex color like #1e90ff.`);
}

/**
 * Read an optional number. Accepts numbers and numeric strings (also with a decimal comma).
 * @throws When the value is not a number.
 */
export function parseTimelineValue(raw: unknown): number | null {
	if (raw == null || raw === '') return null;
	const value = typeof raw === 'string' ? Number(raw.trim().replace(',', '.')) : raw;
	if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid value: ${JSON.stringify(raw)}`);
	return value;
}

/**
 * Read one block as given to a flow card (from JSON or from the card's arguments).
 * @throws With a message that names the block, when a field is invalid.
 */
export function parseTimelineBlock(raw: unknown, timeZone: string, index?: number): TimelineBlock {
	const where = index != null ? `Block ${index + 1}: ` : '';
	try {
		if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected an object');
		const input = raw as Record<string, unknown>;

		if (input.label == null || String(input.label).trim() === '') throw new Error('label is missing');
		const start = parseTimelineTime(input.start, timeZone);
		const end = input.end == null || input.end === '' ? null : parseTimelineTime(input.end, timeZone);
		if (end != null && end.getTime() <= start.getTime()) throw new Error('end must be after start');

		return {
			start: start.toISOString(),
			end: end?.toISOString() ?? null,
			label: String(input.label).trim(),
			color: parseTimelineColor(input.color),
			value: parseTimelineValue(input.value),
			value2: parseTimelineValue(input.value2),
			note: input.note == null || String(input.note).trim() === '' ? null : String(input.note).trim(),
		};
	} catch (e) {
		throw new Error(`${where}${(e as Error).message}`);
	}
}

const ms = (iso: string): number => new Date(iso).getTime();

/** Sort blocks by start time (stable). */
export function sortTimelineBlocks(blocks: TimelineBlock[]): TimelineBlock[] {
	return blocks
		.map((block, i) => ({ block, i }))
		.sort((a, b) => ms(a.block.start) - ms(b.block.start) || a.i - b.i)
		.map(({ block }) => block);
}

/**
 * Add a block to a timeline. Where it overlaps existing blocks, the new block wins: those blocks are cut or removed.
 * A new block without an end lasts until the next existing block starts. Blocks that ended more than
 * {@link TIMELINE_RETENTION_MS} ago are dropped.
 */
export function addTimelineBlock(existing: TimelineBlock[], block: TimelineBlock, now: number = Date.now()): TimelineBlock[] {
	// Give every existing block an explicit end (the next start), except the last open one
	const sorted = sortTimelineBlocks(existing).map((b, i, all) => ({
		...b,
		end: b.end ?? (all[i + 1] != null ? all[i + 1].start : null),
	}));

	const newStart = ms(block.start);
	const next = sorted.find(b => ms(b.start) > newStart);
	const newEndIso = block.end ?? next?.start ?? null;
	const newEnd = newEndIso != null ? ms(newEndIso) : Infinity;

	const result: TimelineBlock[] = [];
	for (const b of sorted) {
		const start = ms(b.start);
		const end = b.end != null ? ms(b.end) : Infinity;
		const overlaps = start < newEnd && end > newStart;
		if (!overlaps) {
			result.push(b);
			continue;
		}
		if (start < newStart) result.push({ ...b, end: block.start });
		if (end > newEnd) result.push({ ...b, start: newEndIso!, end: b.end });
	}
	result.push({ ...block, end: block.end ?? (newEndIso != null && next != null ? newEndIso : null) });

	return pruneTimelineBlocks(sortTimelineBlocks(result), now);
}

/** Drop blocks that ended long ago, and keep at most {@link MAX_TIMELINE_BLOCKS} (the most recent ones). */
export function pruneTimelineBlocks(blocks: TimelineBlock[], now: number = Date.now()): TimelineBlock[] {
	const cutoff = now - TIMELINE_RETENTION_MS;
	const kept = blocks.filter((b, i) => {
		const end = b.end != null ? ms(b.end) : blocks[i + 1] != null ? ms(blocks[i + 1].start) : ms(b.start);
		return end >= cutoff;
	});
	return kept.slice(-MAX_TIMELINE_BLOCKS);
}
