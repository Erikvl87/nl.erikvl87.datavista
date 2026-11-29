import Homey from 'homey/lib/Homey';
import { FlowCardAction } from 'homey';
import { BaseDataAction } from './BaseActionData.mjs';
import DataVistaLogger from '../DataVistaLogger.mjs';
import { TimelineSettings } from '../datavistasettings/TimelineSettings.mjs';
import { MAX_TIMELINE_BLOCKS, parseTimelineBlock, sortTimelineBlocks } from '../common/TimelineUtils.mjs';

/**
 * Replaces a whole timeline with blocks given as JSON. Meant for scripts (HomeyScript) and advanced flows.
 * The JSON is either an array of blocks, or an object `{ blocks, valueName, valueUnit, value2Name, value2Unit }`.
 */
export default class ActionSetTimeline extends BaseDataAction {
	private static instance: ActionSetTimeline | null = null;

	private actionCard: FlowCardAction;

	private constructor(
		homey: Homey,
		logger: DataVistaLogger
	) {
		super(homey, logger);
		this.actionCard = this.homey.flow.getActionCard('set-timeline');
	}

	public static async initialize(
		homey: Homey,
		logger: DataVistaLogger
	): Promise<ActionSetTimeline> {
		if (this.instance === null) {
			this.instance = new this(homey, logger);
			await this.instance.setup();
		}
		return this.instance;
	}

	private async setup(): Promise<void> {
		this.actionCard.registerRunListener(async (args, _state) => {
			let input: unknown;
			try {
				input = JSON.parse(args.blocks as string);
			} catch (e) {
				throw new Error(`The blocks are not valid JSON: ${(e as Error).message}`);
			}

			const container = Array.isArray(input) ? { blocks: input } : input as Record<string, unknown> | null;
			if (container == null || typeof container !== 'object' || !Array.isArray(container.blocks))
				throw new Error('Expected a JSON array of blocks, or an object with a "blocks" array.');
			if (container.blocks.length > MAX_TIMELINE_BLOCKS)
				throw new Error(`Too many blocks (${container.blocks.length}); the maximum is ${MAX_TIMELINE_BLOCKS}.`);

			const timezone = await this.homey.clock.getTimezone();
			const blocks = sortTimelineBlocks(container.blocks.map((raw: unknown, i: number) => parseTimelineBlock(raw, timezone, i)));
			const text = (raw: unknown): string | null => raw == null || String(raw).trim() === '' ? null : String(raw).trim();

			this.writeData(new TimelineSettings(args.identifier, {
				blocks,
				valueName: text(container.valueName),
				valueUnit: text(container.valueUnit),
				value2Name: text(container.value2Name),
				value2Unit: text(container.value2Unit),
			}));
		});
	}
}
