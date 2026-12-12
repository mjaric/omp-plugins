/**
 * JSX runtime types for the host's `@oh-my-pi/pi-tui`.
 *
 * The host provides this module at load time; the installed package does not
 * ship its types, so the few nodes this plugin renders are declared here.
 */

declare module "@oh-my-pi/pi-tui/jsx-runtime" {
  interface KeyEvent {
    id?: string;
    kind?: string;
    raw?: string;
  }

  interface DocProps {
    /** Markdown source in omp's dialect. */
    text?: string;
    edit?: boolean;
    comment?: boolean;
    onKey?: (key: KeyEvent) => void;
  }

  interface MdProps {
    text: string;
    onKey?: (key: KeyEvent) => void;
  }

  namespace JSX {
    /** What a rendered node is at runtime: a component the host can draw. */
    interface Element {
      render(width: number): readonly string[];
      handleInput?(data: string): void;
      dispose?(): void;
    }
    interface IntrinsicElements {
      doc: DocProps;
      md: MdProps;
      col: { children?: unknown; onKey?: (key: KeyEvent) => void };
      row: { children?: unknown; onKey?: (key: KeyEvent) => void };
      text: { children?: unknown; text?: string };
    }
  }

  export function jsx(type: unknown, props: unknown, key?: unknown): unknown;
  export function jsxs(type: unknown, props: unknown, key?: unknown): unknown;
  export const Fragment: (props: { children?: unknown }) => unknown;
}
