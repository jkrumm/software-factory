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
      // grey is normal: the bars of a chart
      bar: { light: '#909096', dark: '#828287' },
      // the green dot of something at work, the amber of what is stuck
      lamp: { light: '#2f9e5f', dark: '#65d38d' },
      amber: { light: '#b97405', dark: '#f3b148' },
      // the outline of "cannot yet", and the grey of checks
      cannot: { light: '#7d7d83', dark: '#8c8c91' },
      press: { light: '#8a8a90', dark: '#8a8a90' },
      // a chart's own reference rule (now, a reset): ink, not a series
      rule: { light: '#c3c2bd', dark: '#4a4a46' },
    },
    // What held an hour back: one color per limit, the same in light and dark and on every page; the words in a stretch
    // are dark (DESIGN.md "Series")
    limit: {
      mini: { light: '#b9744a', dark: '#b9744a' },
      memory: { light: '#b8607e', dark: '#b8607e' },
      accounts: { light: '#a06ca8', dark: '#a06ca8' },
      places: { light: '#8b7bcb', dark: '#8b7bcb' },
      merge: { light: '#46938a', dark: '#46938a' },
      ci: { light: '#878239', dark: '#878239' },
      pace: { light: '#5b86c4', dark: '#5b86c4' },
      rest: { light: '#8a8a90', dark: '#8a8a90' },
    },
    // "What takes longest": the light grey waited, the dark grey was worked
    way: {
      waits: { light: '#b6b5b0', dark: '#55555a' },
      works: { light: '#4a4a4f', dark: '#b4b4ba' },
    },
  },
} as const
