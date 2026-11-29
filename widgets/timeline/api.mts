import type { ApiRequest } from '../../@types/api-types.js';
import { BaseWidgetApi, WidgetDataPayload } from '../BaseWidgetApi.mjs';
import { BaseSettings } from '../../datavistasettings/BaseSettings.mjs';
import { TimelineBlock, TimelineData } from '../../datavistasettings/TimelineSettings.mjs';

export type TimelinePayload = {
	identifier: string;
	blocks: TimelineBlock[];
	valueName: string | null;
	valueUnit: string | null;
	value2Name: string | null;
	value2Unit: string | null;
};

class TimelineWidgetApi extends BaseWidgetApi {
	public async datasource({ homey, body }: ApiRequest): Promise<TimelinePayload | null> {
		const data: WidgetDataPayload | null = await this.getDatasource(homey.app, body.datasource);
		if (data == null) return null;

		if (!BaseWidgetApi.isDataType(homey.app, data, { timeline: true })) {
			void homey.app.logger.logMessage(
				`[${this.constructor.name}]: Unsupported data type for widget: ${(data.data as BaseSettings<unknown>)?.type ?? data.type}`,
				true,
				data,
			);
			return null;
		}

		const stored = data.data as BaseSettings<TimelineData>;
		return {
			identifier: stored.identifier,
			blocks: stored.settings.blocks ?? [],
			valueName: stored.settings.valueName ?? null,
			valueUnit: stored.settings.valueUnit ?? null,
			value2Name: stored.settings.value2Name ?? null,
			value2Unit: stored.settings.value2Unit ?? null,
		};
	}
}

export default new TimelineWidgetApi();
