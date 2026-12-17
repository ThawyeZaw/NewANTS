# Stitch Design System — The ANTs Ecosystem

Canonical UI token and component design specifications for **The ANTs** (`the-ants.org`), **Study** (`study.the-ants.org`), and **Flow** (`flow.the-ants.org`).

Light and dark themes form **one paired semantic token system** (**Oxford Cobalt & Honey Gold**) mapped into `packages/ui/src/styles/tokens.css`, enforcing **Crisp Hairline Minimalism** and **WCAG AA (>=4.5:1)** contrast across all three Next.js applications.

| Theme / Guide | Aesthetic | Specification |
| :--- | :--- | :--- |
| **Light** | Oxford Cobalt Academic (`#F7F8FA` Cool Paper canvas, `#1D4ED8` Oxford Cobalt primary, `#F4D35E` Honey Gold secondary, `#111827` ink) | [`the_ants_academic_system.md`](./the_ants_academic_system.md) |
| **Dark** | Midnight Cobalt Studio (`#111827` Deep Slate canvas, `#60A5FA` Sky Cobalt primary, `#F4D35E` Honey Gold secondary, `#F7F8FA` ink) | [`amber_academic_studio.md`](./amber_academic_studio.md) |
| **Brand Mascot** | Lighter Sunlit-Gold Playful Geometric Vector (`#FBBF24` / `#FEF08A`, bridging Honey Gold & Oxford Cobalt) | [`mascot.md`](./mascot.md) · [`mascot-hero-sheet.jpg`](./assets/mascot-hero-sheet.jpg) · [`mascot-expressions-grid.jpg`](./assets/mascot-expressions-grid.jpg) |

## Non-Negotiable Token Rules
1. **Semantic classes only:** Components must use semantic Tailwind v4 tokens (`bg-background`, `bg-surface-card`, `border-border`, `text-foreground`, `text-foreground-muted`, `bg-primary-solid`, `text-on-primary`, `bg-secondary`, `text-on-secondary`, `bg-secondary-tint`, etc.) rather than hardcoded hex values so Light and Dark modes switch cleanly.
2. **WCAG AA Contrast & Crisp Hairlines:** All foreground/background pairs meet WCAG AA (`>= 4.5:1`). Surfaces rely on sharp `1px` borders (`--border`) and subtle luminance separation rather than heavy drop shadows.
3. **Typography:**
   - **UI & Editorial Copy:** `Plus Jakarta Sans`
   - **Timers, Syllabus Codes, Scores, Durations & Metrics:** `JetBrains Mono` (`font-mono tabular-nums`)
4. **Icons:** `lucide-react` exclusively.
5. **Brand Mascot (`<AntMascot />`):** Always use `<AntMascot />` and `ANT_MASCOT_PRESETS` from `@ants/ui` (documented in [`mascot.md`](./mascot.md)) for Study streaks/empty states, Flow Pomodoro focus/break states, Auth/404 screens, Org highlights, and Telegram reminder visuals rather than inventing one-off illustrations.
6. **Endorsement Styling:** Standalone product headers display **Study** and **Flow** cleanly with a subtle *"by The ANTs"* badge linking to `https://the-ants.org`.

