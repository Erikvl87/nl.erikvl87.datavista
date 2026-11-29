---
title: Timeline
---

# Timeline

The **Timeline** widget shows what happens when: periods with a label on a time axis, and up to two lines for numbers that belong to each period, such as a battery level and a price. A line marks the current time, dashed lines mark the start of each day, and the part that is already over is dimmed.

With one timeline that has values, the periods are colored bands behind the lines, each with its label at the top. With more timelines, or without values, each timeline gets its own row of colored blocks under the line.

Use it for anything that has a "from, to, state" shape: a home battery plan, charging an electric car in the cheapest hours, heating schedules per room, when the washing machine runs, cheap and expensive price periods, or a log of when a device was on.

## Add the widget to your dashboard

1. Open the Homey app and go to **Dashboards**.
2. Enter **Edit Mode** and select **Add Widget**.
3. Choose **Apps** and select **DataVista**.
4. Pick the **Timeline** widget.
5. Click the preview to add it to your dashboard.

## Configure the widget

| Setting | Description |
| --- | --- |
| **Timeline 1 to 4** | Select a DataVista timeline set by one of the flow cards below. Each timeline gets its own row, so one widget can show the schedules of several devices. |
| **Name 1 to 4** | Name shown in front of the row. Without a name, the identifier is used. Names are only shown when there is more than one row or a name is set. |
| **Time window** | **Everything ahead** shows all blocks up to the last one. The other options show the next 6, 12, 24 or 48 hours, or the next 7 days. |
| **Show the past** | How much of the past to show before the current time: none, or 1 to 24 hours. |
| **Show value line** | Show the line for `value`, when the timeline has values. |
| **Value line** | **Steps**: a block's value applies to the whole block, like a price or a setpoint. **Line**: the value is reached at the end of the block, with a straight line from the previous value, like a battery or tank level. |
| **Value minimum / maximum** | Fixed range for the value line. Leave empty to follow the data. Values in `%` use 0 to 100 by default. |
| **Show value line 2** | Show the second line, for `value2`. It has its own axis on the right, so a price and a percentage can share the chart. |
| **Value line 2** | **Steps** or **Line**, like the first line. |
| **Value 2 minimum / maximum** | Fixed range for the second line. Leave empty to follow the data. |
| **Show labels in blocks** | Show the label inside each block when it fits. Neighboring blocks with the same label and color share one label. |
| **Show legend** | Show the labels and their colors under the timeline. |

Tap or hover over the timeline to see the time, label, value and note of the blocks at that moment.

:::warning
A timeline only becomes selectable in the widget settings after one of the timeline flow cards has run at least once. See [Flow Cards](../flow-cards.mdx#timeline).
:::

## Blocks

Each block has these fields. Only `start` and `label` are required.

| Field | Description |
| --- | --- |
| `start` | When the block starts. |
| `end` | When the block ends. Without an end, the block lasts until the next block starts. The last block without an end gets the usual block length of that timeline (or one hour). |
| `label` | The state of the block, for example `Charging`. |
| `color` | Hex color like `#1e90ff`. Without a color, the widget picks a fixed color per label, so the same label always looks the same. |
| `value` | A number for the first line, for example the expected battery level. |
| `value2` | A number for the second line, for example the price. |
| `note` | Free text shown in the tooltip, for example a price. |

The name and unit of each line are set for the whole timeline with `valueName`, `valueUnit`, `value2Name` and `value2Unit`. A currency symbol like `€` is shown before the number, other units after it.

Times use ISO 8601. A time without `Z` or an offset, like `2026-12-01T14:00`, is read in Homey's timezone. `2026-12-01T13:00Z` and `2026-12-01T14:00+01:00` are the same moment.

## Example: a home battery plan from HomeyScript

A script that plans a home battery per hour can send the whole plan at once with the **Set timeline** card:

```js
const blocks = plan.map(hour => ({
	start: hour.start,          // e.g. '2026-12-01T01:00'
	end: hour.end,
	label: hour.label,          // 'Solar', 'Charging' or 'Hold'
	color: hour.color,
	value: hour.expectedBatteryPercent,
	value2: hour.price,
}));

await Homey.flow.runFlowCardAction({
	id: 'homey:app:nl.erikvl87.datavista:set-timeline',
	args: {
		identifier: 'battery-plan',
		blocks: JSON.stringify({ blocks, valueName: 'Battery', valueUnit: '%', value2Name: 'Price', value2Unit: '€' }),
	},
});
```

## FAQ

### Why does the widget say it needs to be configured?

No timeline is selected, or the selected timeline does not exist anymore. Run one of the [timeline flow cards](../flow-cards.mdx#timeline) once, then select the identifier in the widget settings.

### How do I clear a timeline?

Run **Set timeline** with an empty list: `[]`. To remove it completely, use the DataVista app settings.

### What happens with old blocks?

**Set timeline** stores exactly what you send. **Add timeline block** removes blocks that ended more than 7 days ago, so a timeline that only gets blocks added does not keep growing.
