# nd-text

> One styled text run with a `variant` size step.

`nd-text` is the inline-friendly display primitive: heading and body runs for
surfaces composed at runtime — agent output, projections, dashboards — without
hand-applying typography classes. `typography` stays the long-form `.nd-prose`
container; `nd-text` is the single run.

## Usage

```html
<nd-text variant="h2">Incident summary</nd-text>
<nd-text>Two responders acknowledged the alert.</nd-text>
<nd-text variant="caption">Updated 12:04 UTC</nd-text>
```

`variant` selects the step: `h1`–`h4` for headings, `caption` for supporting
text, and no attribute (or `body`) for the default run.

## Variants

| Variant   | Token                | Use                     |
| :-------- | :------------------- | :---------------------- |
| `h1`      | `--nd-text-3xl`      | Page title              |
| `h2`      | `--nd-text-2xl`      | Section heading         |
| `h3`      | `--nd-text-xl`       | Subsection heading      |
| `h4`      | `--nd-text-lg`       | Minor heading           |
| `caption` | `--nd-text-sm` muted | Supporting or meta text |
| body      | `--nd-text-base`     | Default paragraph run   |

## Notes

- The element renders in the light DOM; document flow comes from the host
  (`display: block` by default).
- The A2UI component map renders the A2UI `Text` component as `nd-text`, so an
  installed surface composes `Text` runs with the size step in its `variant`.
- Heading semantics stay with the author: use real `<h1>`–`<h4>` elements
  inside `typography` prose when the document outline matters; `nd-text` is a
  visual run, not a document section.
