// The code editor on exercise pages: CodeMirror 6 with Java highlighting and a dark theme that
// matches the "Try it today" card. The page works without it (plain text areas); this only upgrades them.
import { basicSetup } from "codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import { java } from "@codemirror/lang-java";
import { oneDark } from "@codemirror/theme-one-dark";

type Handle = { get(): string; set(text: string): void; focus(): void };

function create(parent: HTMLElement, opts: { doc: string; readOnly?: boolean; label?: string; onChange?: (text: string) => void }): Handle {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.doc,
      extensions: [
        basicSetup,
        keymap.of([indentWithTab]),
        java(),
        oneDark,
        EditorState.tabSize.of(4),
        EditorState.readOnly.of(!!opts.readOnly),
        EditorView.editable.of(!opts.readOnly),
        EditorView.contentAttributes.of({ "aria-label": opts.label ?? "Code" }),
        EditorView.theme({
          "&": { fontSize: "13.5px", backgroundColor: "#0d0f13", borderRadius: "10px" },
          ".cm-gutters": { backgroundColor: "#0d0f13", borderRight: "1px solid #232730" },
          ".cm-scroller": { fontFamily: '"JetBrains Mono","DejaVu Sans Mono",ui-monospace,monospace', lineHeight: "1.55" },
          "&.cm-focused": { outline: "2px solid #7fd8b8" },
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && opts.onChange) opts.onChange(u.state.doc.toString());
        }),
      ],
    }),
  });
  return {
    get: () => view.state.doc.toString(),
    set: (text) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }),
    focus: () => view.focus(),
  };
}

(window as any).InsightEditor = { create };
window.dispatchEvent(new Event("insight-editor-ready"));
