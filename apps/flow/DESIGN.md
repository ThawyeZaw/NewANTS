---
name: Flow by The ANTs
description: Dual-theme academic productivity studio pairing Oxford Cobalt Academic Light and Midnight Cobalt Studio Dark tokens across Timetable, Tasks, Pomodoro, and Account views.
colors:
  light-background: "#f7f8fa"
  light-surface-card: "#ffffff"
  light-surface-inset: "#e8edf4"
  light-foreground: "#111827"
  light-foreground-muted: "#4b5563"
  light-border: "#d0d8e5"
  light-primary: "#1d4ed8"
  light-primary-solid: "#1d4ed8"
  light-primary-tint: "#eff6ff"
  light-on-primary-tint: "#1e40af"
  light-secondary: "#f4d35e"
  light-secondary-tint: "#fdf8e1"
  light-on-secondary-tint: "#714b06"
  light-success: "#047857"
  light-success-tint: "#ecfdf5"
  light-on-success-tint: "#065f46"
  light-destructive: "#be123c"
  dark-background: "#111827"
  dark-surface-card: "#1a2234"
  dark-surface-inset: "#0d1320"
  dark-foreground: "#f7f8fa"
  dark-foreground-muted: "#cbd5e1"
  dark-primary: "#60a5fa"
  dark-primary-hover: "#93c5fd"
  dark-on-primary: "#111827"
  dark-on-primary-tint: "#dbeafe"
  dark-secondary: "#f4d35e"
  dark-on-secondary-tint: "#fdf3c7"
  dark-success: "#34d399"
  dark-on-success-tint: "#a7f3d0"
  dark-destructive: "#fb7185"
typography:
  display:
    fontFamily: "Plus Jakarta Sans, -apple-system, BlinkMacSystemFont, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Plus Jakarta Sans, -apple-system, BlinkMacSystemFont, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Plus Jakarta Sans, -apple-system, BlinkMacSystemFont, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Plus Jakarta Sans, -apple-system, BlinkMacSystemFont, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.6
  label-mono:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, monospace"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.33
    fontFeature: "\"tnum\""
rounded:
  control: "4px"
  md: "8px"
  lg: "12px"
  xl: "16px"
  pill: "9999px"
spacing:
  2xs: "4px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.light-primary-solid}"
    textColor: "{colors.light-surface-card}"
    rounded: "{rounded.md}"
    height: "40px"
    padding: "0 16px"
  button-secondary:
    backgroundColor: "{colors.light-surface-card}"
    textColor: "{colors.light-foreground}"
    rounded: "{rounded.md}"
    height: "40px"
    padding: "0 16px"
  card-default:
    backgroundColor: "{colors.light-surface-card}"
    textColor: "{colors.light-foreground}"
    rounded: "{rounded.lg}"
    padding: "20px"
  input-field:
    backgroundColor: "{colors.light-surface-card}"
    textColor: "{colors.light-foreground}"
    rounded: "{rounded.md}"
    height: "40px"
    padding: "0 12px"
---

# Design System: Flow by The ANTs

## Overview

**Creative North Star: "Oxford Cobalt & Honey Gold Sanctuary"**

Flow translates The ANTs' paired Stitch aesthetic (**Oxford Cobalt Academic** in Light mode and **Midnight Cobalt Studio** in Dark mode) into an `Operate` workspace built for high-frequency planning, deep Pomodoro execution, weekly tutoring availability painting, and public member portfolios. Surfaces prioritize calm scannability and **Crisp Hairline Minimalism**: clean cool-paper sheets (`#f7f8fa` / `#ffffff`) hold daytime clarity, while midnight slate surfaces (`#111827` / `#1a2234`) pair with luminous cobalt (`#60a5fa`) and honey gold (`#f4d35e`) for late-night revision sessions without glare.

User-selectable accent presets (`ocean` default, `amber`, `forest`, `rose`, `violet`) override `--primary`, `--primary-hover`, `--primary-solid`, `--primary-tint`, `--on-primary-tint`, and `--ring` via `[data-accent]` attributes while preserving WCAG AA (`>= 4.5:1`) contrast against the Light `#f7f8fa` and Dark `#111827` canvases.

**Key Characteristics:**
- Paired semantic CSS custom properties toggled explicitly via `data-theme="light" | "dark"` (plus `@custom-variant dark` in `tokens.css` so Tailwind `dark:` utilities follow manual theme toggles deterministically).
- Tactile, direct-manipulation surfaces (15-minute Timetable dragging, `P1`–`P4` completion rings, `Sun–Sat` availability brush painting) built with standard accessible HTML/ARIA controls.
- Strict flat hierarchy: outer section cards own `1px` hairline structural borders, while internal lists, telemetry strips, and switch tables use hairline horizontal/vertical dividers (`border-subtle`) or flat inset wells rather than nested card boxes.

## Colors

Semantic palette split across Light (**Oxford Cobalt Academic**) and Dark (**Midnight Cobalt Studio**) surfaces, pairing deep scholarly cobalt with optimistic honey gold.

### Primary
- **Oxford Cobalt Fill (`--primary-solid` / `--primary`)**: `#1d4ed8` in Light (with `#ffffff` ink, `6.70:1`) and `#60a5fa` in Dark (with `#111827` ink, `6.98:1`). Hover `#1e40af` Light / `#93c5fd` Dark. Used for active section tabs, primary CTAs, avatar badges, focus rings (`rgba(29, 78, 216, 0.20)` Light / `rgba(96, 165, 250, 0.42)` Dark), and checked switches.
- **Cobalt Tint Well (`--primary-tint` / `--on-primary-tint`)**: Light `#eff6ff` with `#1e40af` ink (`8.01:1`); Dark `rgba(96, 165, 250, 0.14)` with `#dbeafe` ink. Used for `Flexible` tutor slots, category badges, and non-competing secondary inquiry actions.

### Secondary
- **Honey Gold (`--secondary` / `--secondary-tint` / `--on-secondary-tint`)**: Unified `#f4d35e` across Light (with `#111827` ink, `12.10:1`; tint `#fdf8e1` with `#714b06` ink, `7.26:1`) and Dark (with `#111827` ink, `12.10:1`; tint `rgba(244, 211, 94, 0.14)` with `#fdf3c7` ink). Pairs harmoniously with Milo and streak/achievement highlights.
- **Verified Emerald (`--success` / `--success-tint` / `--on-success-tint`)**: Light `#047857` / `#ecfdf5` / `#065f46`; Dark `#34d399` / `rgba(52, 211, 153, 0.14)` / `#a7f3d0`. Reserved for `Available` tutoring cells, linked Telegram channels, and verified academic credentials.

### Tertiary
- **Urgency Rose (`--destructive` / `--destructive-tint` / `--on-destructive-tint`)**: Light `#be123c` / `#fff1f2` / `#9f1239`; Dark `#fb7185` (with `#111827` ink, `6.59:1`) / `rgba(251, 113, 133, 0.14)` / `#fecdd3`. Reserved for `P1` urgency markers, exam countdown deadlines, and destructive remove actions.

### Neutral
- **Ground & Card Surfaces**: Light `#f7f8fa` ground / `#ffffff` card / `#e8edf4` inset; Dark `#111827` midnight slate ground / `#1a2234` card / `#222c42` elevated / `#0d1320` inset.
- **Ink & Structural Rules**: Light `#111827` ink / `#4b5563` muted / `#5b6472` subtle / `#d0d8e5` hairline borders (`#9fb0c7` hover); Dark `#f7f8fa` ink / `#cbd5e1` muted / `#94a3b8` subtle / `rgba(247, 248, 250, 0.11)` borders.

### Named Rules
- **The Solid-Fill Contrast Rule.** Never fade disabled primary buttons with raw opacity; use `--primary-solid` (`#1d4ed8` Light / `#60a5fa` Dark) when enabled and neutral inset surface (`--surface-inset` + `--foreground-muted`) when disabled.
- **The One Primary Action Rule.** Limit each route viewport to a single solid `--primary-solid` CTA for a given intent so companion links or grid actions degrade cleanly to `--primary-tint` chips or outlined controls.

## Typography

**Display & Body Font:** `Plus Jakarta Sans` (with system `-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif` fallback; user-selectable to `Inter` or `Lora` via `[data-font]` in Flow Appearance Settings)
**Label / Data Font:** `JetBrains Mono` (`font-mono tabular-nums`, reserved strictly for clock hours, countdowns, syllabus/voucher codes, handles, XP/streak metrics, and day/date stamps)

**Character:** Crisp geometric sans-serif headings with balanced line-wrapping paired with tabular monospace instrumentation for scannable academic metrics.

### Hierarchy
- **Display / Page Header** (`700`, `20px–24px`, `line-height: 1.2`, `-0.02em`): Workspace headings (`Account & Profile Settings`, `/@[username]` member name).
- **Card Title** (`600`, `16px`, `line-height: 1.35`, `-0.01em`): Card section headings across settings editors, slot grids, and portfolio blocks.
- **Body & Form Labels** (`400–600`, `12px–14px`, `line-height: 1.5–1.6`): Prose descriptions (capped at readable width), bio text, switch explanations, and form inputs.
- **Monospace Instrumentation** (`500–700`, `10px–18px`, `tabular-nums`): Slot timestamps (`08:00`, `12:00 PM`), `/start ANT-XXXX` tokens, `@username` handles, XP counters, and countdowns.

### Named Rules
- **The Prose-Never-Mono Rule.** Apply `JetBrains Mono` strictly to clock times, codes, handles, and numeric measurements—never to UI tips, role labels, relative update prose (`Updated 3d ago`), or input placeholders.

## Layout

Split workspace shell (`FlowShellView`) anchored by a sticky 56px top navigation bar (`Timetable`, `Tasks`, `Pomodoro`, ThemeToggle, `/settings` shortcut, 9-dot `AppSwitcher`, `UserMenuView`), collapsing workspace links into a secondary row under `<768px`.

- **Split Desk Composition (`/tasks`, `/timetable`, `/settings`, `/@[username]`):** Main column (`minmax(0, 1fr)`) paired with a sticky right rail (`320px` on profiles, `340px` on tasks/settings at `>=1280px` `xl:`), collapsing cleanly to a single full-width stack below `1280px` with zero horizontal page overflow at `390px`.
- **Responsive Grids:** Interactive `Sun–Sat × 08:00–21:00` availability grid fits all 7 weekdays side-by-side even on `390px` viewports using a `54px` (`68px` `>=640px`) single-line hour gutter and `32px` (`36px` `>=640px`) cells.

## Elevation & Depth

Surfaces rely primarily on sharp `1px` contrast borders (`--border`) and subtle ground-to-card luminance separation (`#f7f8fa` -> `#ffffff` Light, `#111827` -> `#1a2234` Dark) with restrained shadow tiers:

- **Tier 1 (`--shadow-tier-1`):** `0 1px 2px rgba(17, 24, 39, 0.05), 0 1px 1px rgba(17, 24, 39, 0.03)` (Light) / `0 1px 3px rgba(3, 7, 18, 0.35), inset 0 1px 0 rgba(247, 248, 250, 0.03)` (Dark) — standard cards, active segmented buttons.
- **Tier 2 (`--shadow-tier-2`):** Interactive/elevated hover lift and Midnight Cobalt subtle edge illumination (`rgba(96, 165, 250, 0.10)`).
- **Tier 3 (`--shadow-tier-3`):** Modals and dropdown menus (`UserMenuView`, `AppSwitcher`, `BlockEditorModalView`).

## Shapes

Controlled geometric corners scaling consistently with hierarchy:
- **Pills (`9999px`):** Status badges, role tags, `UserMenuView` trigger pill, switch tracks.
- **Containers (`12px`):** Outer `Card` containers, telemetry ledger strips, grouped segmented bars.
- **Controls (`8px` / `6px`):** Primary/Secondary buttons (`8px`), compact small buttons and painted availability slots (`6px`), standard text inputs and selects (`8px`).

## Components

### Buttons
- **Primary:** `--primary-solid` fill (`#1d4ed8` Light, `#60a5fa` Dark), `#ffffff` / `#111827` label, `8px` (`md`) or `6px` (`sm`) radius, active press scale (`0.98`), subtle shadow.
- **Disabled State:** Neutral `--surface-inset` background, `--border` outline, and `--foreground-muted` text (`opacity: 1`) for unambiguous disabled clarity.
- **Outline / Secondary / Ghost:** Semantic `--border` outlines or subtle inset hover fills without heavy tint glare.

### Cards & Lists
- Outer `Card` encloses `--surface-card` with `1px solid var(--border)` and `12px` radius; `CardHeader` stacks `action` badges below descriptions on `<640px` so mobile descriptions keep full width.
- Internal item lists (portfolio rows, certifications, preference toggles, visibility rows, persona switchers) divide with `1px solid var(--border-subtle)` horizontal rules—never bordered sub-cards inside a card.

### Inputs & Switches
- Inputs sit cleanly on `--surface-card` with `1px` `--border`, crisp placeholder contrast (`--foreground-subtle` / `--foreground-muted`, `>=4.5:1`), and Oxford Cobalt focus outline (`--primary`) + translucent halo (`--ring`).
- Toggle switches expose `role="switch"` with accessible keyboard focus ring and distinct `--primary` checked state.

### Tutor Slot-Painter & Telegram Handshake
- `TutorSlotPainterView` uses `pointerdown` baseline snapshotting + `pointermove` `document.elementFromPoint` hit-testing + `touch-none` inside a flat inset well (`--surface-inset`) for `Sun–Sat × 08:00–21:00` drag painting, paired with preset pills and `24H`/`12H` toggle.
- `TelegramConnectCardView` presents three progressive flat inset states (`unlinked` -> `pending` `/start ANT-XXXX` -> `connected` test-ping preview) above divided notification switches and lead-time selectors (`5m`–`30m`).

## Do's and Don'ts

### Do:
- **Do** validate button and placeholder contrast independently under both `Light` and `Dark` themes (and all five `[data-accent]` presets).
- **Do** use flat horizontal/vertical dividers (`border-subtle`) or flat tint/inset bands (`--surface-inset`) inside `Card` sections.
- **Do** use `lucide-react` stroke icons (`12px–16px`) for remove (`<X />`), status, and action glyphs.

### Don't:
- **Don't** nest bordered `surface-card` containers inside parent `Card` blocks or render 4 isolated icon+number KPI boxes where one hairline-divided telemetry strip serves cleanly.
- **Don't** rely on OS-only dark media queries; consume CSS custom properties from `packages/ui/src/styles/tokens.css` (which binds `@custom-variant dark` to `.dark` and `[data-theme='dark']`).
- **Don't** import `@ants/db`, `next/*` (inside `@ants/ui`), or server actions inside pure presentational `*View.tsx` components.

