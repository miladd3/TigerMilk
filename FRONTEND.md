# Frontend Guidelines

Rules for the Tigermilk web UI (Vue 3). Humans and agents writing UI code follow this file.

Based on two articles by the project owner:

- [Starting a Frontend project that won't turn into a nightmare in 2 years](https://medium.com/@miladd3/starting-a-frontend-project-that-wont-turn-into-a-nightmare-in-2-years-cbe5b5509386)
- [Custom Style your Vue components like a Pro](https://medium.com/@miladd3/custom-style-your-vue-components-like-a-pro-fba12ea6194d)

This file is the project's **guideline page**: it links to the outside docs we follow and records the few decisions those docs don't cover. Keep it short. If a rule already exists in an official guide, link to it instead of rewriting it here.

---

## 1. Philosophy

The UI must still be easy to change in two years. That comes from:

1. **Few dependencies**, especially ones that change how every file is written.
2. **Wrapped dependencies**, so any library can be swapped in one place.
3. **Official conventions over home-made ones**, so there is nothing to argue about and little to document.
4. **SOLID**, mainly open/closed: a component can be adapted from the outside without editing it.

---

## 2. Stack

| Use                                   | Don't use                                   |
| ------------------------------------- | ------------------------------------------- |
| Vue 3, `<script setup>`               | Nuxt, Options API in new code               |
| Vite                                  |                                             |
| TypeScript (shared types with server) |                                             |
| Plain CSS (`<style scoped>`, CSS variables, `calc`, nesting) | SCSS, Tailwind, CSS-in-JS, utility-class frameworks |
| Our own components                    | Component libraries (PrimeVue, Vuetify, …)  |
| `vue-router`                          |                                             |
| Native `fetch`, wrapped (§4)          | Axios                                       |
| Monaco or CodeMirror 6, wrapped (§4)  | `vue-codemirror`, `monaco-vue` and similar wrappers |

**Adding a dependency** needs a reason written in the PR: what it saves, what it costs to remove, and whether it changes the syntax of many files. Libraries that change how every file is written (CSS frameworks, CSS preprocessors, UI kits) are not added.

TypeScript is the one syntax-wide tool we keep, because the server is TypeScript and the UI shares its types.

---

## 3. Follow the official conventions

- **[Vue Style Guide](https://vuejs.org/style-guide/)**: follow the Essential and Strongly Recommended rules. Examples: multi-word component names, PascalCase `.vue` files, detailed prop definitions, `v-for` always with `:key`, no `v-if` together with `v-for`.
- **Folder layout**: one folder per feature, with the same names as in `server/`. A feature's pages (`…View.vue`), components, composables (`use….ts`) and helpers sit together. This is our one step away from what `npm create vue@latest` creates.

  ```
  web/src/
    tasks/        home, task page, spec, preview
    review/       the review page: diff, notes, Ask, fixes
    discussions/  chat, hand-off to a pull request or a task
    repos/        picking a repo, tigermilk.yaml settings
    setup/        login, connecting GitHub and Claude
    update/       the Update button for a new version of Tigermilk
    shared/       used by more than one feature, and wrappers around dependencies (§4)
    router/
    assets/       global CSS (tokens.css, base.css)
    App.vue
    main.ts
  ```

  Something moves to `shared/` when a second feature needs it, not before.

- When unsure, do what the Vue docs do. Don't invent a new convention; if one is truly needed, add it to this file.

---

## 4. Wrap dependencies

No component imports a third-party library directly. Each one lives behind our own small module, with an API shaped for **our** needs.

```ts
// src/shared/http.ts — the only place that knows how requests are made
export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin' })
  if (!res.ok) throw new HttpError(res.status, await res.text())
  return res.json() as Promise<T>
}
```

```ts
// components use our API, not fetch/axios
import { getJson } from '@/shared/http'
const task = await getJson<Task>(`/tasks/${id}`)
```

The editor follows the same rule: `src/review/editor.ts` creates and configures CodeMirror, and `src/review/CodeView.vue` is the only component that mounts it. Keep the editor instance out of Vue reactivity (`shallowRef` or a plain variable).

---

## 5. Styling components

Components are styled so that a **parent can adapt them with plain CSS**, without new props or edits to the component.

### 5.1 No margin on the component's root

Spacing belongs to the layout the component is placed in, not to the component. A root margin breaks reuse and makes moving things around harder.

```vue
<!-- ❌ SymbolCard.vue -->
<style scoped>
.symbol-card { margin-bottom: 16px; }
</style>
```

```vue
<!-- ✅ the parent decides spacing -->
<template>
  <div class="review-sidebar">
    <SymbolCard class="review-sidebar-card" />
  </div>
</template>

<style scoped>
.review-sidebar { display: flex; flex-direction: column; gap: 16px; }
</style>
```

Padding inside the component is fine. Margins between children inside the component are fine. Only the **outer** spacing of the root belongs to the parent.

### 5.2 No inline styles, no `!important`

Both block the parent from overriding the style (except with another `!important`). Allowed only while debugging, never committed.

The one exception is a truly **dynamic value** that CSS can't know (a measured width, a drag position). Pass it as a CSS variable, not as a property:

```vue
<!-- ✅ -->
<div class="flow-line" :style="{ '--flow-line-y': `${y}px` }" />

<style scoped>
.flow-line { transform: translateY(var(--flow-line-y)); }
</style>
```

### 5.3 Style from the parent, not with props

Use a prop for styling **only for a real variant** in the design: `primary`, `secondary`, `danger`, `disabled`, `important`/`boring`. Anything else (a color tweak, a width, a font size for one screen) is done by the parent with CSS.

```vue
<!-- ❌ a prop per style tweak -->
<BaseButton color="#c00" width="200px" font-size="12px" />
```

```vue
<!-- ✅ variant as a prop, one-off tweaks from the parent -->
<BaseButton variant="danger" class="spec-reject-button">Reject</BaseButton>

<style scoped>
.spec-reject-button { width: 200px; }
</style>
```

Variants are a typed union, shown as a modifier class:

```vue
<script setup lang="ts">
defineProps<{ variant?: 'primary' | 'secondary' | 'danger' }>()
</script>

<template>
  <button class="base-button" :class="`base-button--${variant ?? 'primary'}`">
    <slot />
  </button>
</template>
```

### 5.4 Name elements with classes

Every component's **root** has a class equal to its name in kebab-case. **Important child elements** also get a class, prefixed with the root name. Full BEM is not required.

```vue
<!-- SymbolCard.vue -->
<template>
  <article class="symbol-card">
    <header class="symbol-card-header">
      <span class="symbol-card-label">{{ label }}</span>
      <code class="symbol-card-name">{{ name }}</code>
    </header>
    <p class="symbol-card-summary">{{ summary }}</p>
  </article>
</template>
```

Don't style through tag selectors (`.symbol-card span`) or element positions; style the named class.

### 5.5 How a parent reaches into a child (scoped CSS)

With `<style scoped>`, the parent's styles reach **the child's root element** automatically. To style a named **inner** element, use `:deep()` from a parent-owned class:

```vue
<!-- ReviewSidebar.vue -->
<template>
  <SymbolCard class="review-sidebar-card" v-bind="symbol" />
</template>

<style scoped>
.review-sidebar-card { border-color: var(--color-important); }      /* child root */
.review-sidebar-card :deep(.symbol-card-summary) { display: none; } /* named inner part */
</style>
```

Only target **named classes** with `:deep()`, never tags or structure. A component's named classes are part of its public API: renaming one is a breaking change.

### 5.6 Design tokens as CSS variables

Colors, spacing, radii and fonts live in `src/assets/tokens.css` as variables on `:root`, with a dark-mode override. Components use `var(--…)`, never raw hex values.

```css
:root {
  --color-bg: #fff;
  --color-text: #1a1a1a;
  --color-important: #d93025;
  --color-boring: #8a8a8a;
  --space-2: 8px;
  --space-4: 16px;
}
@media (prefers-color-scheme: dark) {
  :root { --color-bg: #141414; --color-text: #eaeaea; }
}
```

---

## 6. Component design (SOLID)

- **One job per component.** If you describe it with "and", split it.
- **Open for extension, closed for modification:** extend with slots, a parent class or a variant, not with a new `if` inside the component for one caller.
- **Slots over configuration props** for content (`<template #actions>` instead of `actionsLabel`, `actionsIcon`, …).
- **Logic in composables** (`useTask`, `useExplain`) and wrappers in modules of their own; components stay mostly template and wiring.
- **Depend on our interfaces**, not libraries (§4).

---

## 7. Mobile

Every view must work on a phone (360px wide and up), not just shrink.

- **No sideways page scroll.** Wide content (code, tables) scrolls inside its own box.
- **Touch has no hover.** Anything shown on hover must also be reachable by tap (e.g. the card of a change opens when you tap the change or the mark beside it). Turn hover-only UI off on touch devices (`(hover: hover)`), so a tap doesn't open it by accident.
- **Re-arrange, don't squeeze.** Side panels become a drawer or a bottom sheet; the main content gets the screen. The page scrolls like a normal phone page.
- **Tap targets at least 36px tall**, with room between them.
- **Test at 390×844 with touch emulation** (e.g. Playwright `isMobile: true, hasTouch: true`) before calling a UI change done.

## 8. Review checklist

- [ ] No new dependency, or a written reason for it
- [ ] No direct import of a third-party library in a component
- [ ] Follows the Vue Style Guide (names, props, keys)
- [ ] Root has a kebab-case class matching the component name, and important parts are named
- [ ] No margin on the component root
- [ ] No inline `style` except CSS variables for dynamic values, and no `!important`
- [ ] Style props only for real variants
- [ ] Colors and spacing from tokens
- [ ] Works at 390px wide with touch: no sideways scroll, nothing hover-only, panels re-arranged (§7)
