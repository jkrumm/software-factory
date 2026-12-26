// The app's series colors, authored once. Import-free: `basalt-ui tokens:css --extra` reads this file
// and writes `--basalt-<group>-<key>` for each pair. This is the one file that writes raw color; a pair is
// `{ light, dark }`. Chart color follows the entity, never its rank: slot 1 is blue wherever it appears. Slot 9, the quiet
// "Other", is `--basalt-ink-muted`, never a ninth hue (kit/series.ts). Validated with the dataviz skill's
// validate_palette.js: light slots 2 to 5 sit under 3:1 on the page, so every chart that uses them carries a legend with totals and a table.
export default {
  fonts: {
    sans: "'Nunito Sans Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    head: "'Nunito Sans Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    mono: "'JetBrains Mono Variable', ui-monospace, 'SF Mono', Menlo, monospace",
  },
  series: {
    console: {
      s1: { light: '#2a78d6', dark: '#3987e5' },
      s2: { light: '#eb6834', dark: '#d95926' },
      s3: { light: '#1baf7a', dark: '#199e70' },
      s4: { light: '#eda100', dark: '#c98500' },
      s5: { light: '#e87ba4', dark: '#d55181' },
      s6: { light: '#008300', dark: '#008300' },
      s7: { light: '#6250d6', dark: '#9085e9' },
      s8: { light: '#e34948', dark: '#e66767' },
      // a chart's own reference rule (now, a reset): ink, not a series
      rule: { light: '#c3c2bd', dark: '#4a4a46' },
    },
  },
} as const
