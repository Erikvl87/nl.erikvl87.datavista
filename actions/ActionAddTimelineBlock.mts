import Homey from 'homey/lib/Homey';
import { FlowCardAction } from 'homey';
import { BaseDataAction } from './BaseActionData.mjs';
import DataVistaLogger from '../DataVistaLogger.mjs';
import { TimelineData, TimelineSettings } from '../datavistasettings/TimelineSettings.mjs';
import { BaseSettings } from '../datavistasettings/BaseSettings.mjs';
import { addTimelineBlock, parseTimelineBlock } from '../common/TimelineUtils.mjs';
import * as crypto from 'crypto';
import { DATA_TYPE_IDS } from '../constants.mjs';

/**
 * Adds one block to a timeline, for flows without scripts. Where the block overlaps existing blocks it replaces them,
 * so running the card again for the same period simply updates that period.
 */
export default class ActionAddTimelineBlock extends BaseDataAction {
	private static instance: ActionAddTimelineBlock | null = null;

	private actionCard: FlowCardAction;

	private constructor(
		homey: Homey,
		logger: DataVistaLogger
	) {
		super(homey, logger);
		this.actionCard = this.homey.flow.getActionCard('add-timeline-block');
	}

	public static async initialize(
		homey: Homey,
		logger: DataVistaLogger
	): Promise<ActionAddTimelineBlock> {
		if (this.instance === null) {
			this.instance = new this(homey, logger);
			await this.instance.setup();
		}
		return this.instance;
	}

	private async setup(): Promise<void> {
		this.actionCard.registerRunListener(async (args, _state) => {
			const timezone = await this.homey.clock.getTimezone();
			const block = parseTimelineBlock({
				start: args.start,
				end: args.end,
				label: args.label,
				color: args.color,
				value: args.value,
				value2: args.value2,
				note: args.note,
			}, timezone);

			const hash = crypto.createHash('md5').update(args.identifier as string).digest('hex');
			const existing = this.homey.settings.get(`${DATA_TYPE_IDS.TIMELINE}-${hash}`) as BaseSettings<TimelineData> | null;

			this.writeData(new TimelineSettings(args.identifier, {
				blocks: addTimelineBlock(existing?.settings.blocks ?? [], block),
				valueName: existing?.settings.valueName ?? null,
				valueUnit: existing?.settings.valueUnit ?? null,
				value2Name: existing?.settings.value2Name ?? null,
				value2Unit: existing?.settings.value2Unit ?? null,
			}));
		});
	}
}
