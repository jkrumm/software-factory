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
    // The colors of the limits, for the band under the clock and the limit's room only (DESIGN.md "The Overview and its
    // rooms"): the kind that holds the factory now is strong, the others quiet.
    limit: {
      mini: { light: '#b4561f', dark: '#c9713f' },
      memory: { light: '#a83f68', dark: '#c4648a' },
      accounts: { light: '#2f68ad', dark: '#5b8ccc' },
      places: { light: '#6a54b8', dark: '#9280cf' },
      merge: { light: '#16766c', dark: '#3f9d92' },
      ci: { light: '#6f6f1c', dark: '#9a9a45' },
      pace: { light: '#546070', dark: '#808b9b' },
      rest: { light: '#6c6b66', dark: '#8b8a85' },
    },
    limitQuiet: {
      mini: { light: '#daab8f', dark: '#784c32' },
      memory: { light: '#d49fb4', dark: '#754557' },
      accounts: { light: '#97b4d6', dark: '#415978' },
      places: { light: '#b5aadc', dark: '#5c537a' },
      merge: { light: '#8bbbb6', dark: '#33625b' },
      ci: { light: '#b7b78e', dark: '#606035' },
      pace: { light: '#aab0b8', dark: '#535960' },
      rest: { light: '#b6b5b3', dark: '#595855' },
    },
  },
} as const
