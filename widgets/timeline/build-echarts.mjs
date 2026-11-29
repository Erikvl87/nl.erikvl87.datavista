// Builds the ECharts bundle for the Timeline widget: only what it uses (line series with steps, grid, tooltip,
// markArea, markLine and the SVG renderer), exposed as the global `echarts` like the full build.
// Run from the repo root after changing the parts below: node widgets/timeline/build-echarts.mjs
import * as esbuild from 'esbuild';

const entry = `
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, AxisPointerComponent, MarkAreaComponent, MarkLineComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
echarts.use([LineChart, GridComponent, TooltipComponent, AxisPointerComponent, MarkAreaComponent, MarkLineComponent, SVGRenderer]);
export const { init, version, graphic } = echarts;
`;

const result = await esbuild.build({
	stdin: { contents: entry, resolveDir: process.cwd(), loader: 'js' },
	bundle: true,
	minify: true,
	format: 'iife',
	globalName: 'echarts',
	target: 'es2020',
	legalComments: 'inline',
	banner: { js: '/*! Apache ECharts (https://echarts.apache.org), Apache License 2.0. Custom build for the DataVista Timeline widget: widgets/timeline/build-echarts.mjs */' },
	outfile: 'widgets/timeline/public/echarts.min.js',
	metafile: true,
});

const bytes = Object.values(result.metafile.outputs)[0].bytes;
console.log(`widgets/timeline/public/echarts.min.js: ${(bytes / 1024).toFixed(0)} KB`);
