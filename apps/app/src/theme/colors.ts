import { useColorScheme } from 'react-native';

/**
 * Course map palette: orienteering-map paper and state colours, with one magenta
 * course colour reserved for the route, the main action, selection and "needs you".
 * Fixed light/dark pairs on purpose (no Material You dynamic colour): the palette is the identity.
 */
const palette = {
  light: {
    paper: '#FBFAF5',
    surface: '#FFFFFF',
    surface2: '#F3EEDF',
    band: '#FFF6DE',
    contour: 'rgba(199, 154, 107, 0.45)',
    ink: '#1D1B16',
    ink2: '#6B6350',
    ink3: '#9A917B',
    line: '#E7E0CC',
    course: '#A1246F',
    onCourse: '#FFFFFF',
    courseTint: '#F7D8E8',
    discovery: '#2F7D4A',
    testing: '#6FAE5C',
    reviewing: '#2E8B7A',
    steering: '#2B7BB9',
    waiting: '#E9B336',
    onWaiting: '#3A2C05',
    danger: '#B3261E',
    scrim: 'rgba(29, 27, 22, 0.42)',
    shadow: 'rgba(29, 27, 22, 0.22)',
  },
  dark: {
    paper: '#10140F',
    surface: '#171C16',
    surface2: '#1C2219',
    band: '#18201A',
    contour: 'rgba(124, 144, 98, 0.38)',
    ink: '#EEEBE0',
    ink2: '#A9A792',
    ink3: '#77776A',
    line: '#2A3226',
    course: '#F07BC0',
    onCourse: '#2A0A1C',
    courseTint: '#3A1A2D',
    discovery: '#5DBB7E',
    testing: '#A8D795',
    reviewing: '#6CC7B5',
    steering: '#5AA9E6',
    waiting: '#F2C04E',
    onWaiting: '#2A2005',
    danger: '#F2B8B5',
    scrim: 'rgba(0, 0, 0, 0.55)',
    shadow: 'rgba(0, 0, 0, 0.6)',
  },
} as const;

export type ColorScheme = keyof typeof palette;
export type Palette = { [K in keyof (typeof palette)['light']]: string };

export function colorsFor(scheme: ColorScheme): Palette {
  return palette[scheme];
}

/** Theme colours for the current system appearance. Hook-only: call inside components. */
export function useColors(): Palette {
  return palette[useColorScheme() === 'dark' ? 'dark' : 'light'];
}
