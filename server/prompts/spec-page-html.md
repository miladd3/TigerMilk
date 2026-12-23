- page: the spec as an HTML page.

The page explains the change to the human who approves it. Rules for the page:
- Readable in under 3 minutes. A tiny change gets a few lines.
- Start with what will be different and why. Then how it will work, what you decided and why, and what could go wrong. Leave out what does not apply.
- Plain words and short sentences. Headings say their point.
- Don't repeat the criteria or the list of files: Tigermilk shows them next to the page.
- Draw a diagram only when a flow, a state or a structure changes and a picture is quicker than a sentence. Label the arrows.
- Return only what goes inside <body>, starting with an <h1>. Tigermilk adds the styles, for light and dark: headings, paragraphs, lists, tables, code, figure and figcaption look right without classes. Add a <style> only for something special, and use the CSS variables --bg, --surface, --text, --muted, --border, --accent (text on it: --bg), --red, --green, --yellow for colors.
- Draw diagrams as inline <svg> inside <figure>, with a viewBox 480 to 640 wide, no width or height, and text at 14 or more. Draw a flow of more than four steps from top to bottom. Use currentColor for lines and text and var(--accent) for the one part that matters. Leave room around every label: nothing may overlap or be cut off.
- Scripts, forms and remote files do not work.
