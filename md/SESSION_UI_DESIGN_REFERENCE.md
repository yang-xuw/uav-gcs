# Session UI Design Reference

Status: active design reference  
Document type: reference / explanation  
Audience: engineers and coding agents building session workspace panels  
Goal: preserve the compact, data-first visual language established by the Plot panel  
Scope: session panel layout, controls, scrolling, resizing, states, and the Raw/Send I/O merge  

## 1. Purpose

This document defines the shared UI language for session workspace panels.

The Plot panel is the current reference implementation because it has established a coherent set of patterns for dense controls, resizable data regions, compact status display, and predictable scrolling. New panels should reuse those patterns rather than introduce separate card styles or unrelated interaction models.

This is not a pixel-perfect component specification. It defines the decisions that should remain consistent while allowing each panel to fit its own data and workflow.

## 2. Design Direction

Session panels are operational tools, not dashboard cards.

Use these principles:

1. Keep data as the dominant visual element.
2. Keep controls compact and close to the data they affect.
3. Use borders and surface changes instead of large gaps or floating cards.
4. Keep frequently changing values in stable-width, tabular layouts.
5. Make live, paused, disabled, and error states explicit.
6. Preserve useful content when the window is resized.
7. Avoid hiding important controls behind hover-only interactions.
8. Prefer one clear primary action per control region.

Avoid these patterns:

- large rounded cards inside the workspace
- oversized headings or decorative empty space
- multiple unrelated accent colors in one control group
- hidden scrollbars on primary operational data regions
- controls that move when values gain digits or change sign
- animated layout changes during live data updates

## 3. Technology Baseline

The project currently uses Tailwind CSS 3.4. Use the existing Tailwind v3 utilities and `src/index.css` conventions.

Do not introduce Tailwind v4 CSS-first configuration as part of a panel refactor. A framework upgrade must be handled separately.

Relevant current references:

- `src/components/session/PlotPanel.tsx`
- `src/components/session/PlotChartPanel.tsx`
- `src/index.css`

## 4. Visual Tokens

### 4.1 Surfaces and borders

| Purpose | Preferred classes |
| --- | --- |
| Main panel background | `bg-slate-950` |
| Primary toolbar | `bg-slate-900` |
| Secondary control surface | `bg-slate-800` |
| Recessed input or segmented control | `bg-slate-950` |
| Main separator | `border-slate-800` |
| Interactive control border | `border-slate-700` |
| Subtle row separator | `border-slate-800/50` |

Use one-pixel separators to define regions. Do not wrap every region in a separate rounded border.

### 4.2 Text hierarchy

| Purpose | Preferred classes |
| --- | --- |
| Primary compact text | `text-slate-200` or `text-slate-300` |
| Secondary label | `text-slate-500` |
| Disabled or empty-state text | `text-slate-600` |
| Toolbar, control and data-row text (12px) | `text-xs` |
| Auxiliary labels, units, captions (11px, the minimum) | `text-2xs` |
| General panel text (14px) | `text-sm` |
| Numeric or payload data | `font-mono tabular-nums` |

Payloads, timestamps, numeric values, channel names, and protocol identifiers should use monospace text. Explanatory labels may use the normal UI font.

### 4.3 Semantic colors

| Meaning | Color family | Typical use |
| --- | --- | --- |
| Primary action / ready | Emerald | Add, Send, active divider, ready state |
| Selected data / RX | Cyan | selected plot field, RX direction, cursor data |
| TX / paused / attention | Amber | TX direction, paused state, non-fatal warning |
| Destructive / error | Red | remove, clear hover, validation or command failure |
| Neutral active state | Slate | mode selectors without domain meaning |

Use semantic colors sparingly. A tinted background such as `bg-cyan-900/40` should be paired with readable foreground text such as `text-cyan-300`.

## 5. Density and Sizing

### 5.1 Toolbars

The standard session panel toolbar is:

```text
flex items-center gap-3 border-b border-slate-800 bg-slate-900 px-3 py-1.5 text-xs
```

Toolbar content should follow this order when applicable:

1. Destructive or reset action at the far left.
2. Counts and passive status.
3. Flexible spacer.
4. View or mode controls.
5. Primary creation or execution action at the far right.

Separating destructive and primary actions reduces accidental clicks.

### 5.2 Compact controls

- Use `h-6` or `h-7` for toolbar controls.
- Use `px-1.5` or `px-2` for compact buttons and selects.
- Use 12px to 13px icons in dense toolbars.
- Use `rounded`, not large-radius pills, unless the control is a status badge.
- Use segmented controls for two or three mutually exclusive modes.
- Keep numeric inputs only wide enough for their valid range.
- Remove browser number spinners when they do not add useful precision.

### 5.3 Stable data geometry

- Use `tabular-nums` for counts, timestamps, and measurements.
- Give fixed columns explicit widths when their format is known.
- Keep long payload fields flexible and truncatable.
- Put full values in `title` text or a dedicated detail view when the row cannot show them.
- Do not let changing counts push primary actions to a different row when avoidable.

## 6. Layout Grammar

Session content should normally use three levels:

```text
Session toolbar
Tab navigation
Active panel
  Panel toolbar
  Data or work region
```

Inside an active panel:

- use `flex flex-col h-full min-h-0`
- give scrollable children `min-h-0` and `min-w-0`
- use `overflow-hidden` on the region that owns internal scrolling
- place the scrollbar on the data region, not the whole application shell

Avoid nested page-level scrolling. Each operational pane should own its data scroll position.

## 7. Split Panes and Resizing

Use the Plot panel divider pattern for adjustable columns or rows.

### 7.1 Divider geometry

- Use an 8px interaction target: `w-2` for columns or `h-2` for rows.
- Render a one-pixel visible line centered inside the interaction target.
- Use `cursor-col-resize` or `cursor-row-resize`.
- Use pointer capture so dragging continues outside the divider.
- Highlight the line with emerald while active, hovered, or keyboard-focused.

### 7.2 Divider behavior

- Clamp each pane to a usable minimum size.
- Double-click resets the split to its default.
- Arrow keys adjust a focused divider in small increments.
- Expose `role="separator"`, orientation, current value, and min/max values.
- Update pane geometry continuously while dragging.

Do not force items in separate columns to share row heights. Each column should lay out its own content independently.

## 8. Scrolling

Primary data regions use a visible narrow scrollbar consistent with the Plot panel.

Required behavior:

- use the shared dark track and slate thumb style from `src/index.css`
- keep a stable scrollbar gutter where changing width would disturb the layout
- prevent horizontal-wheel conversion from also scrolling a vertical ancestor
- use `overscroll` containment for nested scroll regions
- preserve independent scroll positions for independent panes

Auto-scroll rules:

1. New live data follows the bottom only while auto-scroll is enabled.
2. Pausing display freezes the visible snapshot; it does not stop backend collection.
3. Manual scrolling should not be overridden unexpectedly.
4. Empty and disconnected states should remain centered in the data viewport.

## 9. Interaction States

Every interactive control must define these states where relevant:

- default
- hover
- active or selected
- focus-visible
- disabled
- busy
- error

Use short color transitions for hover and selection. Do not animate live data layout, pane sizes after pointer release, or high-frequency numeric changes.

Disabled controls must remain legible and explain why they are unavailable through nearby status text or a `title` attribute.

## 10. Data Lists

Operational data lists should be dense and scan-friendly.

Recommended row structure:

```text
timestamp | size or type | primary preview | secondary preview | status
```

Rules:

- oldest entries appear at the top and newest at the bottom
- use a subtle bottom border between rows
- avoid alternating row backgrounds unless the data becomes difficult to track
- keep timestamp and byte-count columns fixed
- let text and hex previews consume remaining width
- retain backend-provided previews as the authoritative display
- use explicit empty states rather than blank regions

If row counts grow beyond the current bounded buffers, introduce list virtualization before increasing DOM size without limit.

## 11. Responsive Behavior

The session workspace is desktop-first, but it must remain usable in a narrow window.

For a two-pane panel:

- use resizable columns when both panes meet their minimum usable width
- switch to a vertical stack below that threshold
- do not squeeze toolbars until labels and inputs become ambiguous
- allow compact toolbars to wrap only when preserving controls is better than hiding them
- keep the primary action visible in both arrangements

The exact breakpoint should be based on measured pane requirements. The Plot panel's 860px two-column threshold is a useful starting point, not a universal constant.

## 12. Accessibility

- All icon-only buttons require `aria-label` and `title` text.
- Segmented controls require `aria-pressed` or an equivalent selected-state contract.
- Resizers must support keyboard input.
- Focus must be visible against slate surfaces.
- Color must not be the only state indicator; include text, icons, or labels.
- Disabled controls must use native `disabled` where possible.
- Data updates must not steal keyboard focus.

## 13. I/O Panel Reference Layout

The Raw and Send tabs should be replaced by one `I/O` tab.

### 13.1 Desktop layout

```text
+-----------------------------------------------------------------------+
| Clear | RX 1,284 frames / TX 42 frames             Connected / Serial |
+-----------------------------------+-----------------------------------+
| RX | Pause | Auto-scroll          | TX | Auto-scroll                  |
+-----------------------------------+-----------------------------------+
|                                   |                                   |
| Received frame history            | Sent frame history                |
|                                   |                                   |
|                                   +-----------------------------------+
|                                   | Text | Hex        Ready to send   |
|                                   +-----------------------------------+
|                                   | Payload editor                    |
|                                   |                                   |
|                                   | Line ending              Send     |
+-----------------------------------+-----------------------------------+
```

Recommended initial column ratio: 55% RX and 45% TX. The vertical divider should use the same interaction model as Plot columns.

### 13.2 RX pane

The RX pane contains:

- a compact pane toolbar with RX label, count, pause, and auto-scroll
- received-frame history only
- timestamp, byte count, text preview, hex preview, and truncation state
- cyan direction identity

The direction badge used by the combined Raw list is unnecessary because every row in this pane is RX.

### 13.3 TX pane

The TX pane contains two stacked regions:

1. Sent-frame history.
2. Send composer.

The history uses the backend `tx` raw-frame events emitted after successful transport writes. It must not maintain a second frontend-only send-history buffer.

The composer contains:

- Text / Hex segmented mode control
- connection or read-only status
- payload editor
- line-ending control in Text mode
- validation feedback in Hex mode
- one primary Send button at the lower right

Use amber for TX identity and emerald for the Send action. These meanings must remain distinct.

### 13.4 Shared I/O toolbar

The panel-level toolbar contains only shared actions and status:

- Clear at the far left; it clears both RX and TX frontend history
- RX and TX counts
- flexible spacer
- connection and transport status

Pane-specific pause and auto-scroll controls belong in their pane headers.

### 13.5 Narrow layout

When two columns cannot maintain usable widths, stack RX above TX. The TX history and composer remain grouped together.

Do not hide the composer or replace the two directions with tabs at the narrow breakpoint. Both directions must remain visible in the same page flow.

### 13.6 Component boundaries

Recommended component responsibilities:

- `RawIoPanel`: store subscription, RX/TX derivation, shared toolbar, responsive split
- `RawFrameList`: reusable frame rows, snapshot, scrolling, and empty state
- `SendComposer`: Text/Hex draft, validation, transport command, and inline error

`RawIoPanel` should subscribe to the session raw-frame array once and derive RX/TX arrays with `useMemo`. Panel-only state remains local and must not become a second long-lived source of truth.

No backend change is required for the merge because successful sends already emit authoritative TX raw-frame events.

## 14. Review Checklist

Before considering a session panel UI complete, verify:

- the panel follows the surface and border hierarchy
- controls are compact and scoped to the region they affect
- primary and destructive actions are separated
- data regions own their scrolling
- scrollbars match the Plot style
- live updates do not move unrelated controls
- resizers update continuously and support keyboard input
- narrow-window behavior remains usable
- empty, disconnected, paused, disabled, busy, and error states are explicit
- numeric and payload data use stable monospace geometry
- no new unbounded frontend buffer was introduced
- the panel passes TypeScript, ESLint for changed files, and production build checks
