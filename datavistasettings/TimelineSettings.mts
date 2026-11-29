import { DATA_TYPE_IDS } from "../constants.mjs";
import { BaseSettingsRecord } from "./BaseSettings.mjs";

/**
 * One block on a timeline: a label that applies from `start` until `end`.
 * Times are stored as UTC ISO strings (`2026-11-30T00:00:00.000Z`), so a widget can show them in Homey's timezone.
 */
export interface TimelineBlock {
	start: string;
	/** null: the block lasts until the next block starts (the last block then gets a default length). */
	end: string | null;
	label: string;
	/** `#rrggbb`, or null to let the widget pick a fixed color for this label. */
	color: string | null;
	/** Optional number for the first value line. */
	value: number | null;
	/** Optional number for the second value line, e.g. a price next to a battery level. */
	value2?: number | null;
	/** Optional free text, shown in the tooltip. */
	note: string | null;
}

export interface TimelineData {
	blocks: TimelineBlock[];
	/** Name of the first value line, e.g. "Battery". */
	valueName: string | null;
	/** Unit of the first value line, e.g. "%". */
	valueUnit: string | null;
	/** Name of the second value line, e.g. "Price". */
	value2Name?: string | null;
	/** Unit of the second value line, e.g. "€". */
	value2Unit?: string | null;
}

export class TimelineSettings extends BaseSettingsRecord<TimelineData> {
	public override type = DATA_TYPE_IDS.TIMELINE;

	constructor(identifier: string, data: TimelineData) {
		super(identifier, data);
	}
}
