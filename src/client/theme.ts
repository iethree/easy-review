import { createTheme, type MantineColorsTuple, Loader, rem, virtualColor } from "@mantine/core";
import { EqLoader } from "./components/Loading.tsx";

/**
 * Neutral greys from light grey to near-black, with no blue in them, spread
 * wider than Mantine's so text, borders and panels sit apart in the dark. The
 * ends are pulled in a little from white and black so the contrast is firm
 * but not glaring. Mantine reads dark.0 as text, dark.2 as dimmed text, dark.4
 * as borders and dark.7 as the panels.
 */
const dark: MantineColorsTuple = [
  "#dedee2",
  "#c2c2c8",
  "#a5a5ad",
  "#7a7a82",
  "#3e3e45",
  "#323238",
  "#1f1f23",
  "#161619",
  "#0f0f11",
  "#08080a",
];

/** The accent: an electric cyan, like a lit instrument panel. */
const signalShades: MantineColorsTuple = [
  "#e0fbff",
  "#b8f3fd",
  "#8aeafb",
  "#5ce0f8",
  "#3ad7f5",
  "#22cdee",
  "#0fb3d4",
  "#008ba6",
  "#006b80",
  "#004b5a",
];

/**
 * A dense, console-like theme: square corners, hairline borders and small
 * text, because this screen is meant to be scanned, not read. It is firm in
 * contrast and plain, with colour kept for what matters.
 */
export const theme = createTheme({
  primaryColor: "signal",
  primaryShade: { light: 7, dark: 5 },
  // Filled controls in a bright colour take dark text, not white.
  autoContrast: true,
  luminanceThreshold: 0.4,
  colors: {
    dark,
    signalShades,
    // Virtual, so a filled control's text is worked out for each scheme's
    // shade: white on the deep cyan in light, black on the bright one in dark.
    signal: virtualColor({ name: "signal", light: "signalShades", dark: "signalShades" }),
  },
  black: "#1c1c20",
  defaultRadius: "sm",
  radius: { xs: rem(1), sm: rem(2), md: rem(3), lg: rem(4), xl: rem(5) },
  fontFamily:
    'InterVariable, Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  fontFamilyMonospace:
    'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  headings: {
    fontWeight: "600",
    sizes: {
      h1: { fontSize: rem(20), lineHeight: "1.3" },
      h2: { fontSize: rem(17), lineHeight: "1.3" },
      h3: { fontSize: rem(14), lineHeight: "1.35" },
    },
  },
  components: {
    // Every <Loader> is the app's own: a dot-matrix visualizer, bouncing.
    Loader: Loader.extend({
      defaultProps: { loaders: { ...Loader.defaultLoaders, eq: EqLoader }, type: "eq" },
    }),
    Badge: { defaultProps: { radius: "sm" } },
    Tooltip: {
      defaultProps: { openDelay: 350, transitionProps: { duration: 100 } },
    },
  },
});

