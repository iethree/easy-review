import { createTheme, type MantineColorsTuple, Loader, rem, virtualColor } from "@mantine/core";
import { EqLoader } from "./components/Loading.tsx";

/**
 * Neutral greys from near-white to black, with no blue in them, spread wider
 * than Mantine's so text, borders and panels sit further apart in the dark.
 * Mantine reads dark.0 as text, dark.2 as dimmed text, dark.4 as borders and
 * dark.7 as the panels.
 */
const dark: MantineColorsTuple = [
  "#f2f2f3",
  "#c8c8cc",
  "#9c9ca3",
  "#6c6c73",
  "#34343a",
  "#26262b",
  "#18181b",
  "#0e0e10",
  "#070708",
  "#000000",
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
 * text, because this screen is meant to be scanned, not read. It is high in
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
  black: "#0a0a0b",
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

