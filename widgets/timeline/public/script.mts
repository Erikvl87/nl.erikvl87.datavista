import type HomeyWidget from 'homey/lib/HomeyWidget';
import type * as echarts from 'echarts';
import type { DataSource } from '../../BaseWidget.mjs';
import type { TimelinePayload } from '../api.mjs';

type WindowSetting = 'auto' | '6h' | '12h' | '24h' | '48h' | '7d';

type Settings = {
	datasource1?: DataSource;
	overwriteName1?: string;
	datasource2?: DataSource;
	overwriteName2?: string;
	datasource3?: DataSource;
	overwriteName3?: string;
	datasource4?: DataSource;
	overwriteName4?: string;
	window: WindowSetting;
	pastHours: string;
	showValue: boolean;
	valueStyle?: 'step' | 'line';
	showValue2?: boolean;
	value2Style?: 'step' | 'line';
	y2Min?: string | null;
	y2Max?: string | null;
	yMin?: string | null;
	yMax?: string | null;
	showLabels: boolean;
	showLegend: boolean;
};

/** A block with its times resolved: where it starts and ends on the axis. */
type Segment = {
	start: number;
	end: number;
	label: string;
	color: string;
	/** True when the block had no color and the widget picks one. */
	autoColor: boolean;
	value: number | null;
	value2: number | null;
	note: string | null;
};

type Lane = {
	name: string;
	segments: Segment[];
	valueName: string | null;
	valueUnit: string | null;
	value2Name: string | null;
	value2Unit: string | null;
};

/** Touching blocks with the same label and color, drawn as one band with one label. */
type Run = { start: number; end: number; label: string; color: string };

type Theme = { text: string; textLight: string; background: string; mono100: string; mono200: string; mono300: string; font: string };

const HOUR = 3600 * 1000;
const WINDOWS: Record<WindowSetting, number | null> = { auto: null, '6h': 6 * HOUR, '12h': 12 * HOUR, '24h': 24 * HOUR, '48h': 48 * HOUR, '7d': 7 * 24 * HOUR };

/** Colors for blocks without a color, chosen per label so the same label always gets the same color. */
const PALETTE = ['#1e90ff', '#32cd32', '#ffa500', '#ff1493', '#48d1cc', '#daa520', '#9370db', '#ff4500', '#8b4513', '#808080'];

const STRINGS: Record<string, Record<string, string>> = {
	en: { now: 'now', noData: 'Nothing planned in this time window', configure: 'Configure me: choose a timeline in the widget settings' },
	nl: { now: 'nu', noData: 'Niets gepland in dit tijdvenster', configure: 'Stel me in: kies een tijdlijn in de widgetinstellingen' },
};

const TOP = 18; // room for the "now" label above the chart
const VALUE_HEIGHT = 90;
const GRID_GAP = 8;
const LANE_HEIGHT = 26;
const AXIS_HEIGHT = 22;
const RIGHT = 10;

class TimelineWidgetScript {
	private homey: HomeyWidget;
	private settings: Settings;
	private timezone = 'UTC';
	private language = 'en';
	private lanes: Lane[] = [];
	private chart!: echarts.ECharts;
	private chartEl!: HTMLElement;
	private legendEl!: HTMLElement;
	private messageEl!: HTMLElement;
	private lastHeight = 0;
	private partsFormatter: Intl.DateTimeFormat | null = null;
	private measureContext: CanvasRenderingContext2D | null = null;

	constructor(homey: HomeyWidget) {
		this.homey = homey;
		this.settings = homey.getSettings() as Settings;
	}

	private get strings(): Record<string, string> {
		return STRINGS[this.language] ?? STRINGS.en;
	}

	private async logMessage(message: string, logToSentry: boolean, ...optionalParams: unknown[]): Promise<void> {
		await this.homey.api('POST', '/logMessage', { message, logToSentry, optionalParams });
	}

	private async logError(message: string, error: Error): Promise<void> {
		const serializedError = JSON.stringify(error, Object.getOwnPropertyNames(error));
		await this.homey.api('POST', '/logError', { message, error: serializedError });
	}

	private datasources(): { datasource: DataSource; name: string | undefined }[] {
		const s = this.settings;
		const all: { datasource: DataSource | undefined; name: string | undefined }[] = [
			{ datasource: s.datasource1, name: s.overwriteName1 },
			{ datasource: s.datasource2, name: s.overwriteName2 },
			{ datasource: s.datasource3, name: s.overwriteName3 },
			{ datasource: s.datasource4, name: s.overwriteName4 },
		];
		return all.filter((d): d is { datasource: DataSource; name: string | undefined } => d.datasource?.id != null && d.datasource.id !== '');
	}

	/** Fetch all configured timelines. */
	private async getData(): Promise<void> {
		const lanes: Lane[] = [];
		for (const { datasource, name } of this.datasources()) {
			const payload = (await this.homey.api('POST', '/datasource', { datasource })) as TimelinePayload | null;
			if (payload == null) continue;
			lanes.push({
				name: name != null && name.trim() !== '' ? name.trim() : payload.identifier,
				segments: TimelineWidgetScript.toSegments(payload),
				valueName: payload.valueName,
				valueUnit: payload.valueUnit,
				value2Name: payload.value2Name ?? null,
				value2Unit: payload.value2Unit ?? null,
			});
		}
		TimelineWidgetScript.assignColors(lanes);
		this.lanes = lanes;
	}

	/**
	 * Give labels without a color a palette color. Each label prefers the color its name hashes to, so it looks the
	 * same on every dashboard, but two labels in one widget never share a color while the palette has free ones.
	 */
	private static assignColors(lanes: Lane[]): void {
		const segments = lanes.flatMap(l => l.segments);
		const taken = new Set(segments.filter(s => !s.autoColor).map(s => s.color.toLowerCase()));
		const byLabel = new Map<string, string>();
		for (const s of segments.filter(seg => seg.autoColor)) {
			if (!byLabel.has(s.label)) {
				const preferred = TimelineWidgetScript.paletteIndex(s.label);
				const free = PALETTE.map((_, i) => PALETTE[(preferred + i) % PALETTE.length]).find(c => !taken.has(c));
				const color = free ?? PALETTE[preferred];
				taken.add(color);
				byLabel.set(s.label, color);
			}
			s.color = byLabel.get(s.label)!;
		}
	}

	/**
	 * Resolve block times: a block without an end lasts until the next one starts, and no block runs past the next
	 * one. The last open block gets the typical block length (or one hour).
	 */
	private static toSegments(payload: TimelinePayload): Segment[] {
		const blocks = [...payload.blocks]
			.map(b => ({ ...b, startMs: new Date(b.start).getTime(), endMs: b.end != null ? new Date(b.end).getTime() : null }))
			.filter(b => !isNaN(b.startMs))
			.sort((a, b) => a.startMs - b.startMs);

		const durations = blocks
			.map((b, i) => (b.endMs ?? blocks[i + 1]?.startMs ?? NaN) - b.startMs)
			.filter(d => d > 0)
			.sort((a, b) => a - b);
		const typical = durations.length > 0 ? durations[Math.floor(durations.length / 2)] : HOUR;

		return blocks
			.map((b, i) => {
				const next = blocks[i + 1]?.startMs ?? Infinity;
				const end = Math.min(b.endMs ?? (Number.isFinite(next) ? next : b.startMs + typical), next);
				return {
					start: b.startMs,
					end,
					label: b.label,
					color: b.color ?? PALETTE[0],
					autoColor: b.color == null,
					value: b.value,
					value2: b.value2 ?? null,
					note: b.note,
				};
			})
			.filter(s => s.end > s.start);
	}

	private static runs(segments: Segment[]): Run[] {
		const runs: Run[] = [];
		for (const s of segments) {
			const last = runs[runs.length - 1];
			if (last != null && last.label === s.label && last.color === s.color && Math.abs(last.end - s.start) < 1000) last.end = s.end;
			else runs.push({ start: s.start, end: s.end, label: s.label, color: s.color });
		}
		return runs;
	}

	private static paletteIndex(label: string): number {
		let hash = 0;
		for (const char of label.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
		return hash % PALETTE.length;
	}

	private static textColorFor(hex: string): string {
		const r = parseInt(hex.slice(1, 3), 16);
		const g = parseInt(hex.slice(3, 5), 16);
		const b = parseInt(hex.slice(5, 7), 16);
		return (r * 299 + g * 587 + b * 114) / 1000 >= 150 ? '#1a1a1a' : '#ffffff';
	}

	private static escape(text: string): string {
		return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
	}

	private theme(): Theme {
		const css = getComputedStyle(document.documentElement);
		const get = (name: string, fallback: string): string => css.getPropertyValue(name).trim() || fallback;
		return {
			text: get('--homey-text-color', '#1a1a1a'),
			textLight: get('--homey-text-color-light', '#6e6e73'),
			background: get('--homey-background-color', '#ffffff'),
			mono100: get('--homey-color-mono-100', '#f0f0f2'),
			mono200: get('--homey-color-mono-200', '#e2e2e6'),
			mono300: get('--homey-color-mono-300', '#c7c7cc'),
			font: getComputedStyle(document.body).fontFamily || 'sans-serif',
		};
	}

	private textWidth(text: string, size: number, font: string, weight = 'normal'): number {
		this.measureContext ??= document.createElement('canvas').getContext('2d');
		if (this.measureContext == null) return text.length * size * 0.6;
		this.measureContext.font = `${weight} ${size}px ${font}`;
		return this.measureContext.measureText(text).width;
	}

	/** Local date parts in Homey's timezone. */
	private parts(ms: number): { weekday: string; day: number; hour: number; minute: number } {
		this.partsFormatter ??= new Intl.DateTimeFormat(this.language, {
			timeZone: this.timezone, hourCycle: 'h23', weekday: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric',
		});
		const parts = this.partsFormatter.formatToParts(new Date(ms));
		const get = (type: string): string => parts.find(p => p.type === type)?.value ?? '0';
		return { weekday: get('weekday').replace('.', ''), day: Number(get('day')), hour: Number(get('hour')) % 24, minute: Number(get('minute')) };
	}

	private formatTime(ms: number): string {
		const p = this.parts(ms);
		return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
	}

	private formatWithUnit(value: number, unit: string | null | undefined): string {
		const number = this.formatNumber(value);
		if (unit == null || unit === '') return number;
		if (/^[€$£¥]$/.test(unit)) return `${unit}${new Intl.NumberFormat(this.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}`;
		return unit === '%' ? `${number}%` : `${number} ${unit}`;
	}

	private formatNumber(value: number): string {
		return new Intl.NumberFormat(this.language, { maximumFractionDigits: 2 }).format(value);
	}

	/** Local midnights between two moments, in Homey's timezone (15 minute steps, so half-hour offsets work too). */
	private midnights(t0: number, t1: number): number[] {
		const quarter = 15 * 60 * 1000;
		const result: number[] = [];
		for (let t = Math.ceil(t0 / quarter) * quarter; t <= t1; t += quarter) {
			const p = this.parts(t);
			if (p.hour === 0 && p.minute === 0) result.push(t);
		}
		return result;
	}

	/** Draw everything. Called on data changes, on resize and every minute (the "now" line moves). */
	private render(): void {
		if (this.datasources().length === 0) {
			this.showMessage(this.strings.configure);
			return;
		}

		const now = Date.now();
		const pastMs = Math.max(0, Number(this.settings.pastHours ?? '1') || 0) * HOUR;
		const t0 = now - pastMs;
		const windowMs = WINDOWS[this.settings.window ?? 'auto'];
		const lastEnd = Math.max(...this.lanes.flatMap(l => l.segments.map(s => s.end)), now);
		const t1 = windowMs != null ? now + windowMs : Math.max(lastEnd, now + HOUR);

		const visible = (s: { start: number; end: number }): boolean => s.end > t0 && s.start < t1;
		if (!this.lanes.some(l => l.segments.some(visible))) {
			this.showMessage(this.strings.noData);
			return;
		}
		this.messageEl.style.display = 'none';
		this.chartEl.style.display = 'block';

		const theme = this.theme();
		const valueLanes = this.settings.showValue !== false
			? this.lanes.filter(l => l.segments.some(s => visible(s) && s.value != null))
			: [];
		const values = valueLanes.flatMap(l => l.segments.filter(visible).map(s => s.value).filter((v): v is number => v != null));
		// The second line comes from the first timeline that has second values
		const value2Lane = this.settings.showValue2 !== false
			? this.lanes.find(l => l.segments.some(s => visible(s) && s.value2 != null)) ?? null
			: null;
		const values2 = value2Lane != null ? value2Lane.segments.filter(visible).map(s => s.value2).filter((v): v is number => v != null) : [];
		const showValueGrid = values.length > 0 || values2.length > 0;
		// With one timeline and a value line, the blocks are bands behind the line; otherwise each timeline gets a row
		const showRows = this.lanes.length > 1 || !showValueGrid;
		const showNames = showRows && (this.lanes.length > 1 || this.datasources().some(d => d.name != null && d.name.trim() !== ''));

		// Value ranges: a percentage reads best on its full scale; anything else follows the data
		// Without a fixed bound, ECharts picks a round one around the data (the bound is undefined then)
		const range = (data: number[], unitOf: string, minSetting?: string | null, maxSetting?: string | null): { min?: number; max?: number; low: number; high: number } => {
			if (data.length === 0) return { min: 0, max: 1, low: 0, high: 1 };
			const parse = (v: string | null | undefined): number => v != null && v !== '' ? Number(String(v).replace(',', '.')) : NaN;
			const isPercentage = unitOf === '%' && data.every(v => v >= 0 && v <= 100);
			const userMin = parse(minSetting);
			const userMax = parse(maxSetting);
			const min = Number.isFinite(userMin) ? userMin : isPercentage ? 0 : undefined;
			const max = Number.isFinite(userMax) ? userMax : isPercentage ? 100 : undefined;
			return { min, max, low: min ?? Math.min(...data), high: max ?? Math.max(...data) };
		};
		const unit = valueLanes[0]?.valueUnit ?? '';
		const y1 = range(values, unit, this.settings.yMin, this.settings.yMax);
		const unit2 = value2Lane?.value2Unit ?? '';
		const y2 = range(values2, unit2, this.settings.y2Min, this.settings.y2Max);

		// Horizontal layout
		const width = this.chartEl.clientWidth || document.body.clientWidth;
		let left = 8;
		if (values.length > 0) left = Math.max(left, ...[y1.low, y1.high, (y1.low + y1.high) / 2].map(v => this.textWidth(this.formatWithUnit(v, unit), 10, theme.font) + 14));
		if (showNames) left = Math.max(left, ...this.lanes.map(l => this.textWidth(l.name, 11, theme.font) + 12));
		left = Math.min(Math.ceil(left), Math.floor(width * 0.35));
		const right = values2.length > 0
			? Math.min(Math.ceil(Math.max(...[y2.low, y2.high, (y2.low + y2.high) / 2].map(v => this.textWidth(this.formatWithUnit(v, unit2), 10, theme.font) + 14))), Math.floor(width * 0.25))
			: RIGHT;
		const plotWidth = Math.max(10, width - left - right);
		const pxPerMs = plotWidth / (t1 - t0);
		const onePixel = 1 / pxPerMs;

		// Vertical layout
		const valueTop = TOP;
		const rowsTop = showValueGrid ? valueTop + VALUE_HEIGHT + GRID_GAP : TOP;
		const rowsHeight = showRows ? this.lanes.length * LANE_HEIGHT : 0;
		const height = (showRows ? rowsTop + rowsHeight : valueTop + VALUE_HEIGHT) + AXIS_HEIGHT;

		const timeLabel = (value: number): string => {
			const p = this.parts(value);
			if (p.hour === 0 && p.minute === 0) return `{day|${p.weekday} ${p.day}}`;
			return p.minute === 0 ? String(p.hour).padStart(2, '0') : this.formatTime(value);
		};
		const xAxis = (gridIndex: number, showLabels: boolean): Record<string, unknown> => ({
			type: 'time',
			gridIndex,
			min: t0,
			max: t1,
			splitLine: { show: false },
			axisLine: { show: true, lineStyle: { color: theme.mono300 } },
			axisTick: { show: showLabels, lineStyle: { color: theme.mono300 } },
			axisLabel: {
				show: showLabels,
				color: theme.textLight,
				fontSize: 10,
				hideOverlap: true,
				showMinLabel: false,
				showMaxLabel: false,
				formatter: timeLabel,
				rich: { day: { fontWeight: 'bold', color: theme.text, fontSize: 10 } },
			},
		});

		// "Now" and day changes, drawn as lines over the full height of a grid
		const markLine = (withNowLabel: boolean, inverse = false): Record<string, unknown> => ({
			silent: true,
			symbol: ['none', 'none'],
			animation: false,
			data: [
				// A day line on the edge of the window adds nothing (and its label would be hidden there)
				...this.midnights(t0, t1).filter(t => t - t0 > 60 * 1000 && t1 - t > 60 * 1000).map(t => ({
					xAxis: t,
					lineStyle: { color: theme.mono300, type: 'dashed', width: 1 },
					label: { show: false },
				})),
				...(now >= t0 && now <= t1 ? [{
					xAxis: now,
					lineStyle: { color: theme.text, type: 'solid', width: 1.5 },
					label: { show: withNowLabel, formatter: this.strings.now, position: inverse ? 'start' : 'end', color: theme.text, fontWeight: 'bold', fontSize: 10, distance: 3 },
				}] : []),
			],
		});

		// Band annotations for a timeline; the part before "now" is dimmed
		const bands = (runs: Run[], top: number | null, bottom: number | null, strong: boolean): unknown[] => {
			const items: unknown[] = [];
			for (const run of runs.filter(visible)) {
				const runStart = Math.max(run.start, t0);
				const runEnd = Math.min(run.end, t1);
				const parts = [
					{ from: runStart, to: Math.min(runEnd, now), past: true },
					{ from: Math.max(runStart, now), to: runEnd, past: false },
				].filter(p => p.to > p.from);
				// The label goes on the larger part, when it fits
				const labelPart = parts.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a), parts[0]);
				const labelFits = (labelPart.to - labelPart.from) * pxPerMs - 8 >= this.textWidth(run.label, strong ? 11 : 10, theme.font, strong ? '600' : 'normal');
				for (const part of parts) {
					const isRunEnd = part.to === runEnd;
					// A one pixel seam between neighboring bands, but not at the edge of the window
					const end = isRunEnd && run.end < t1 && (run.end - run.start) * pxPerMs > 4 ? part.to - onePixel : part.to;
					const showLabel = this.settings.showLabels !== false && part === labelPart && labelFits;
					items.push([
						{
							xAxis: part.from,
							...(top != null ? { yAxis: top } : {}),
							itemStyle: { color: run.color, opacity: strong ? (part.past ? 0.4 : 1) : (part.past ? 0.1 : 0.22) },
							label: {
								show: showLabel,
								formatter: run.label,
								position: strong ? 'inside' : 'insideTop',
								color: strong && !part.past ? TimelineWidgetScript.textColorFor(run.color) : theme.text,
								fontSize: strong ? 11 : 10,
								fontWeight: strong ? 600 : 'normal',
								distance: 3,
							},
						},
						{ xAxis: end, ...(bottom != null ? { yAxis: bottom } : {}) },
					]);
				}
			}
			return items;
		};

		const grids: unknown[] = [];
		const xAxes: unknown[] = [];
		const yAxes: unknown[] = [];
		const series: unknown[] = [];

		if (showValueGrid) {
			grids.push({ left, right, top: valueTop, height: VALUE_HEIGHT });
			xAxes.push(xAxis(0, !showRows));
			yAxes.push({
				type: 'value',
				gridIndex: 0,
				min: y1.min,
				max: y1.max,
				scale: true,
				splitNumber: 2,
				axisLabel: { show: values.length > 0, color: theme.textLight, fontSize: 10, formatter: (v: number): string => this.formatWithUnit(v, unit) },
				splitLine: { show: values.length > 0, lineStyle: { color: theme.mono200 } },
			});
			const y2Index = yAxes.length;
			if (values2.length > 0) {
				yAxes.push({
					type: 'value',
					gridIndex: 0,
					position: 'right',
					min: y2.min,
					max: y2.max,
					scale: true,
					splitNumber: 2,
					axisLabel: { color: theme.textLight, fontSize: 10, formatter: (v: number): string => this.formatWithUnit(v, unit2) },
					splitLine: { show: values.length === 0, lineStyle: { color: theme.mono200 } },
				});
			}

			// Steps: each block's value holds from its start to its end. Line: each block's value is reached at its end,
			// with a straight line from the previous value. Gaps between blocks stay empty in both.
			const lineData = (segments: Segment[], pick: (s: Segment) => number | null, asLine: boolean): [number, number | null][] => {
				const data: [number, number | null][] = [];
				let previous: Segment | null = null;
				for (const seg of segments.filter(x => visible(x) && pick(x) != null)) {
					const gap = previous != null && Math.abs(previous.end - seg.start) >= 1000;
					if (asLine) {
						if (gap) data.push([previous!.end, null]);
						// The first block after a gap has no previous value: draw it flat
						if (previous == null || gap) data.push([seg.start, pick(seg)]);
						data.push([seg.end, pick(seg)]);
					} else {
						if (gap) data.push([previous!.end, pick(previous!)], [previous!.end, null]);
						data.push([seg.start, pick(seg)]);
					}
					previous = seg;
				}
				if (!asLine && previous != null) data.push([previous.end, pick(previous)]);
				return data;
			};

			// The bands and the "now" and day lines go on the first series of the value grid
			const annotations = (): Record<string, unknown> => ({
				...(!showRows ? { markArea: { silent: true, data: bands(TimelineWidgetScript.runs(this.lanes[0].segments), null, null, false) } } : {}),
				markLine: markLine(true),
			});

			valueLanes.forEach((lane, index) => {
				const asLine = this.settings.valueStyle === 'line';
				series.push({
					type: 'line',
					name: lane.valueName ?? lane.name,
					xAxisIndex: 0,
					yAxisIndex: 0,
					step: asLine ? false : 'end',
					symbol: 'none',
					connectNulls: false,
					data: lineData(lane.segments, x => x.value, asLine),
					z: 3,
					lineStyle: { width: 2, color: theme.text, opacity: 0.9, type: ['solid', 'dashed', 'dotted', 'dashed'][index] ?? 'solid' },
					...(index === 0 ? { areaStyle: { color: theme.text, opacity: 0.06 }, ...annotations() } : {}),
				});
			});

			if (value2Lane != null && values2.length > 0) {
				const asLine = this.settings.value2Style === 'line';
				series.push({
					type: 'line',
					name: value2Lane.value2Name ?? value2Lane.name,
					xAxisIndex: 0,
					yAxisIndex: y2Index,
					step: asLine ? false : 'end',
					symbol: 'none',
					connectNulls: false,
					data: lineData(value2Lane.segments, x => x.value2, asLine),
					z: 4,
					lineStyle: { width: 1.5, color: theme.textLight, type: [5, 3] },
					...(valueLanes.length === 0 ? annotations() : {}),
				});
			}
		}

		if (showRows) {
			const g = grids.length;
			grids.push({ left, right, top: rowsTop, height: rowsHeight });
			xAxes.push(xAxis(g, true));
			const rowsYIndex = yAxes.length;
			yAxes.push({
				type: 'value',
				gridIndex: g,
				min: 0,
				max: this.lanes.length,
				inverse: true,
				interval: 0.5,
				axisLine: { show: false },
				axisTick: { show: false },
				splitLine: { show: false },
				axisLabel: {
					show: showNames,
					color: theme.text,
					fontSize: 11,
					formatter: (v: number): string => (Math.abs(v % 1 - 0.5) < 1e-6 ? this.lanes[Math.floor(v)]?.name ?? '' : ''),
				},
			});
			// An invisible line gives the rows grid data for the tooltip and carries the block annotations
			const points: [number, number][] = this.lanes.flatMap((lane, i) => lane.segments.filter(visible).flatMap(s => [[s.start, i + 0.5], [s.end, i + 0.5]] as [number, number][]));
			points.sort((a, b) => a[0] - b[0]);
			series.push({
				type: 'line',
				name: 'rows',
				xAxisIndex: g,
				yAxisIndex: rowsYIndex,
				data: points,
				symbol: 'none',
				lineStyle: { opacity: 0 },
				silent: true,
				z: 1,
				markArea: {
					silent: true,
					data: this.lanes.flatMap((lane, i) => bands(TimelineWidgetScript.runs(lane.segments), i + 0.1, i + 0.9, true)),
				},
				markLine: markLine(!showValueGrid, true),
			});
		}

		const option = {
			animation: false,
			grid: grids,
			xAxis: xAxes,
			yAxis: yAxes,
			series,
			axisPointer: { link: [{ xAxisIndex: 'all' }] },
			tooltip: {
				trigger: 'axis',
				confine: true,
				backgroundColor: theme.background,
				borderWidth: 0,
				textStyle: { color: theme.text, fontSize: 11 },
				extraCssText: 'box-shadow: 0 2px 10px rgba(0,0,0,0.25); border-radius: 8px;',
				axisPointer: { type: 'line', lineStyle: { color: theme.textLight, type: 'solid' } },
				formatter: (params: { axisValue: number }[]): string => this.tooltipHtml(params[0]?.axisValue),
			},
		};

		this.chartEl.style.height = `${height}px`;
		this.chart.resize({ height, width });
		this.chart.setOption(option as unknown as echarts.EChartsOption, true);

		this.renderLegend(visible, valueLanes, values2.length > 0 ? value2Lane : null);
		void this.fitHeight();
	}

	/** What is planned at a moment: one row per timeline. */
	private tooltipHtml(t: number | undefined): string {
		if (t == null) return '';
		const rows = this.lanes
			.map(lane => ({ lane, segment: lane.segments.find(s => s.start <= t && s.end > t) }))
			.filter((r): r is { lane: Lane; segment: Segment } => r.segment != null);
		if (rows.length === 0) return '';

		const first = rows[0].segment;
		const sameBlock = rows.every(r => r.segment.start === first.start && r.segment.end === first.end);
		const time = sameBlock ? `${this.formatTime(first.start)} – ${this.formatTime(first.end)}` : this.formatTime(t);
		const e = TimelineWidgetScript.escape;

		const lines = rows.map(({ lane, segment }) => {
			const details = [
				segment.value != null ? `${lane.valueName ? `${lane.valueName} ` : ''}${this.formatWithUnit(segment.value, lane.valueUnit)}` : null,
				segment.value2 != null ? `${lane.value2Name ? `${lane.value2Name} ` : ''}${this.formatWithUnit(segment.value2, lane.value2Unit)}` : null,
				segment.note,
			].filter((d): d is string => d != null && d !== '');
			const name = this.lanes.length > 1 ? `${e(lane.name)}: ` : '';
			return `<div><span class="tooltip-swatch" style="background:${e(segment.color)}"></span>${name}<strong>${e(segment.label)}</strong>${details.length > 0 ? `<span class="tooltip-detail">${e(details.join(' · '))}</span>` : ''}</div>`;
		});
		return `<div class="tooltip"><div class="tooltip-time">${time}</div>${lines.join('')}</div>`;
	}

	private renderLegend(visible: (s: Segment) => boolean, valueLanes: Lane[], value2Lane: Lane | null): void {
		this.legendEl.innerHTML = '';
		if (this.settings.showLegend === false) return;

		const seen = new Map<string, { label: string; color: string }>();
		for (const lane of this.lanes)
			for (const s of lane.segments.filter(visible))
				if (!seen.has(`${s.label}\u0000${s.color}`)) seen.set(`${s.label}\u0000${s.color}`, { label: s.label, color: s.color });

		for (const { label, color } of seen.values()) {
			const item = document.createElement('span');
			item.className = 'legend-item';
			const swatch = document.createElement('span');
			swatch.className = 'legend-swatch';
			swatch.style.background = color;
			item.append(swatch, label);
			this.legendEl.appendChild(item);
		}

		valueLanes.forEach((lane, index) => {
			const name = lane.valueName ?? (this.lanes.length > 1 ? lane.name : null);
			if (name == null) return;
			const item = document.createElement('span');
			item.className = 'legend-item';
			const line = document.createElement('span');
			line.className = 'legend-line';
			if (index > 0) line.style.borderTopStyle = index === 2 ? 'dotted' : 'dashed';
			item.append(line, lane.valueUnit ? `${name} (${lane.valueUnit})` : name);
			this.legendEl.appendChild(item);
		});

		if (value2Lane != null) {
			const name = value2Lane.value2Name ?? (this.lanes.length > 1 ? value2Lane.name : null);
			if (name != null) {
				const item = document.createElement('span');
				item.className = 'legend-item';
				const line = document.createElement('span');
				line.className = 'legend-line';
				line.style.borderTopStyle = 'dashed';
				line.style.borderTopColor = 'var(--homey-text-color-light)';
				item.append(line, value2Lane.value2Unit ? `${name} (${value2Lane.value2Unit})` : name);
				this.legendEl.appendChild(item);
			}
		}
	}

	private showMessage(text: string): void {
		this.chartEl.style.display = 'none';
		this.legendEl.innerHTML = '';
		this.messageEl.textContent = text;
		this.messageEl.style.display = 'flex';
		void this.fitHeight();
	}

	/** Grow or shrink the widget to its content. */
	private async fitHeight(): Promise<void> {
		const height = Math.ceil(document.body.scrollHeight);
		if (Math.abs(height - this.lastHeight) < 2) return;
		this.lastHeight = height;
		await this.homey.setHeight(height);
	}

	private async refresh(): Promise<void> {
		try {
			await this.getData();
			this.render();
		} catch (error) {
			if (error instanceof Error) await this.logError('Refreshing the timeline failed', error);
			else await this.logMessage('Refreshing the timeline failed', true, error);
		}
	}

	public async onHomeyReady(): Promise<void> {
		this.chartEl = document.getElementById('chart')!;
		this.legendEl = document.getElementById('legend')!;
		this.messageEl = document.getElementById('message')!;

		try {
			const result = (await this.homey.api('GET', '/getTimeAndLanguage')) as { timezone: string; language: string };
			this.timezone = result.timezone;
			this.language = result.language;

			this.chart = window.echarts.init(this.chartEl, null, { renderer: 'svg' });
			await this.getData();
			this.render();
			this.homey.ready({ height: Math.ceil(document.body.scrollHeight) });

			for (const { datasource } of this.datasources())
				this.homey.on(`settings/${datasource.id}`, async () => await this.refresh());

			// The "now" line moves, and blocks slide into the past
			setInterval(() => this.render(), 60 * 1000);

			// Only a width change needs a new layout; height changes come from fitHeight itself
			let resizeFrame = 0;
			let lastWidth = document.body.clientWidth;
			new ResizeObserver(() => {
				if (document.body.clientWidth === lastWidth) return;
				lastWidth = document.body.clientWidth;
				cancelAnimationFrame(resizeFrame);
				resizeFrame = requestAnimationFrame(() => this.render());
			}).observe(document.body);
		} catch (error) {
			if (error instanceof Error) await this.logError('An error occured while initializing the widget', error);
			else await this.logMessage('An error occured while initializing the widget', true, error);
			this.showMessage(this.strings.configure);
			this.homey.ready();
		}
	}
}

interface ModuleWindow extends Window {
	onHomeyReady: (homey: HomeyWidget) => Promise<void>;
	echarts: typeof echarts;
}

declare const window: ModuleWindow;

window.onHomeyReady = async (homey: HomeyWidget): Promise<void> =>
	await new TimelineWidgetScript(homey).onHomeyReady();
