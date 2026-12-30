# Design: Course map

Teseo is drawn like an orienteering map. Calm paper, faint contours only in the header band, and one magenta course line (Ariadne's thread) for the route through the work. Navigation and controls stay standard: Material 3 on Android, ordinary web components on the web.

Mockups and the full token sheet: https://claude.ai/artifact/E9Wn2qkraeU4cpLg8CB7es (private to Steven; a local copy is in the git-ignored `.impeccable/mocks/`). Product truth: `PRODUCT.md`. Tokens live in `src/theme/`; screens never hardcode colours, sizes or spacing.

## Rules

1. **Magenta means your route.** `course` is used only for the course line, the main action (New idea, Save), selection, and a feature whose agent is waiting on you. Never decorative.
2. **Contours stay in the band.** The map texture (`contour` on `band`) appears only in a screen's header band. Content sits on plain `paper`.
3. **States read without colour.** Each time state has a line form as well as a colour (`stateLine` in `src/theme/states.ts`): Discovery thick solid, Testing thick dashed, Steering medium solid, Waiting thin.
4. **A waiting agent stays lit.** A feature whose agent stopped and needs input keeps its `courseTint` row and "Needs you" pill until opened.
5. **Calm and roomy.** One lead number per screen (`type.display`), 16 px screen edges, grouped lists rather than a card per row. No weekly verdict until a level has 10 hours of data.

## Colour

Fixed light and dark pairs, following the system appearance (no Material You dynamic colour). Read them with `useColors()`.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| paper | #FBFAF5 | #10140F | Screen background |
| surface | #FFFFFF | #171C16 | Lists, sheets |
| surface2 | #F3EEDF | #1C2219 | Navigation bar, side rail |
| band | #FFF6DE | #18201A | Header band |
| ink / ink2 / ink3 | #1D1B16 / #6B6350 / #9A917B | #EEEBE0 / #A9A792 / #77776A | Text levels |
| line | #E7E0CC | #2A3226 | Hairlines |
| course | #A1246F | #F07BC0 | Route, main action, needs you |
| courseTint | #F7D8E8 | #3A1A2D | Selected nav item, highlighted row |
| discovery | #2F7D4A | #5DBB7E | Discovery (focus) |
| testing | #6FAE5C | #A8D795 | Testing (focus) |
| steering | #2B7BB9 | #5AA9E6 | Steering |
| waiting | #E9B336 | #F2C04E | Waiting on agents |
| danger | #B3261E | #F2B8B5 | Errors, delete |

## Type

Archivo for text, Archivo Narrow for numbers and titles, loaded with expo-font in the root layout. Tabular numerals for every figure.

| Role | Size / line | Face |
| --- | --- | --- |
| display | 56 / 56 | Narrow Bold |
| headline | 28 / 32 | Narrow Bold |
| title | 20 / 26 | Narrow SemiBold |
| body | 16 / 22 | Regular |
| label | 14 / 20 | SemiBold |
| section | 13 / 16 | Narrow Bold |
| caption | 12 / 16 | Regular |

## Space, shape, motion

- Spacing: 4, 8, 12, 16, 24, 32, 48.
- Radius: 8 chips, 12 inputs and buttons, 16 lists, sheets and FAB, full for pills.
- Motion: 150 ms feedback, 250 ms transitions. The course line draws once when Week opens (600 ms), skipped when the system removes animations.

## Signature: the course

- **Board:** the five stages are controls on one course, from a start triangle (Idea) to a finish double circle (Done), with counts in the circles. On the web the course runs above the stage columns.
- **Today:** the day is a vertical route. Each stretch is drawn in its state's line form, with a control circle at every switch. Unassigned sessions sit in the route with an Assign button.
- **Day map (Today):** above the route, one lane per feature on a shared clock. The course line is Steven's attention crossing between lanes; it thins where he was away or only waiting on agents. Agents working are grey bars (`ink3`), agents waiting on him are bars outlined in `course` on `courseTint`, so the three read by form as well as colour. Tapping a lane opens the feature.
- **Week:** features-in-flight levels (1, 2, 3, 4+) are controls on a course labelled with finished features per focus hour, tracked hours and waiting share. A level under 10 hours is a dashed circle.

## Navigation

- Android: bottom navigation (Board, Today, Week) and one extended FAB, New idea, on every tab. Capture is a bottom sheet with the idea field focused and the last project preselected.
- Web: a side rail with New idea at the top, then Board, Today, Week and the project list.
