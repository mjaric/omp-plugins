/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The overlay view for the issue reader: a host `doc` node draws Markdown,
 * scrolls on its own, and closes on Esc through `onKey`.
 */

import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";

/** Draw `text` as a scrollable Markdown document until the person closes it. */
export async function showDocument(ctx: ExtensionCommandContext, text: string): Promise<void> {
  await ctx.ui.custom<undefined>(
    (_tui, _theme, _keybindings, done) => (
      <doc
        text={text}
        onKey={(key: { id?: string }) => {
          if (key.id === "escape") done(undefined);
        }}
      />
    ),
    { overlay: true },
  );
}
