import { ExtendedHomeyAPIV3Local } from 'homey-api';
import Homey from 'homey/lib/Homey';
import { Widget } from 'homey';
import { BaseWidget } from '../BaseWidget.mjs';
import DataVistaLogger from '../../DataVistaLogger.mjs';

export default class TimelineWidget extends BaseWidget {
	private static instance: TimelineWidget | null = null;
	private widget: Widget;

	private constructor(
		homey: Homey,
		homeyApi: ExtendedHomeyAPIV3Local,
		logger: DataVistaLogger
	) {
		super(homey, homeyApi, logger);
		this.widget = this.homey.dashboards.getWidget('timeline');
	}

	public static async initialize(
		homey: Homey,
		homeyApi: ExtendedHomeyAPIV3Local,
		logger: DataVistaLogger
	): Promise<TimelineWidget> {
		if (this.instance === null) {
			this.instance = new this(homey, homeyApi, logger);
			await this.instance.setup();
		}
		return this.instance;
	}

	private async setup(): Promise<void> {
		for (const [settingId, optional] of [['datasource1', false], ['datasource2', true], ['datasource3', true], ['datasource4', true]] as const) {
			this.widget.registerSettingAutocompleteListener(settingId, async (query: string) =>
				this.autocompleteQuery({
					query,
					optional,
					includeTimelines: true,
					fromSettings: true,
				}));
		}
	}
}
