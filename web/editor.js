import {EditorView, basicSetup} from "codemirror"
import {StateField, StateEffect, Prec} from "@codemirror/state"
import {keymap, Decoration, WidgetType} from "@codemirror/view"
import {StreamLanguage, HighlightStyle, syntaxHighlighting} from "@codemirror/language"
import {autocompletion} from "@codemirror/autocomplete"
import {tags} from "@lezer/highlight"

// --- Forth Language ---

const KEYWORDS = new Set([
    'if', 'else', 'then', 'endif',
    'do', 'loop', '+loop', 'i', 'j', 'k',
    'begin', 'until', 'while', 'repeat', 'again',
    'case', 'of', 'endof', 'endcase',
    '?do', 'leave', 'unloop', 'exit', 'recurse',
    'variable', 'constant', 'create', 'does>', 'value', '2variable', '2constant',
    'include', 'require',
    'postpone', 'immediate', 'compile-only',
    'to', 'is', 'defer', 'action-of',
    'abort', 'abort"',
    'cells', 'cell+', 'chars', 'char+',
    'here', 'allot',
    'true', 'false',
])

const forthLanguage = StreamLanguage.define({
    token(stream, state) {
        if (stream.eatSpace()) return null

        // Line comment: \ to EOL
        if (stream.match(/^\\\s/) || stream.match(/^\\$/)) {
            stream.skipToEnd()
            return "lineComment"
        }

        // Paren comment: ( ... )
        if (stream.match(/^\(\s/)) {
            while (!stream.eol()) { if (stream.next() === ')') break }
            return "blockComment"
        }

        // String: ." ..."
        if (stream.match(/^\."\s/)) {
            while (!stream.eol()) { if (stream.next() === '"') break }
            return "string"
        }
        // String: s" ..." / c" ..."
        if (stream.match(/^[sScC]"\s/)) {
            while (!stream.eol()) { if (stream.next() === '"') break }
            return "string"
        }
        // String: .( ... )
        if (stream.match(/^\.\(\s?/)) {
            while (!stream.eol()) { if (stream.next() === ')') break }
            return "string"
        }

        // Read a word
        const m = stream.match(/^\S+/)
        if (!m) { stream.next(); return null }
        const w = m[0]

        // Colon definition
        if (w === ':' || w === ':noname') {
            state.defName = (w === ':')
            return "keyword"
        }
        if (state.defName) {
            state.defName = false
            return "def"
        }
        if (w === ';') return "keyword"

        // Numbers
        if (/^-?\d+\.?$/.test(w)) return "number"
        if (/^\$[0-9a-fA-F]+$/.test(w)) return "number"
        if (/^%[01]+$/.test(w)) return "number"
        if (/^'.'$/.test(w)) return "number"

        if (KEYWORDS.has(w.toLowerCase())) return "keyword"

        return null
    },
    startState() { return {defName: false} },
})

// --- Theme ---

const forthwrightTheme = EditorView.theme({
    "&": {
        backgroundColor: "var(--overlay)",
        color: "var(--text)",
        height: "100%",
    },
    ".cm-scroller": {
        fontFamily: "var(--font)",
        fontSize: "14px",
        lineHeight: "1.6",
    },
    ".cm-gutters": {
        backgroundColor: "var(--surface)",
        color: "var(--dim)",
        border: "none",
        borderRight: "1px solid var(--border)",
    },
    ".cm-activeLineGutter": {
        backgroundColor: "transparent",
        color: "var(--text)",
    },
    ".cm-activeLine": {
        backgroundColor: "rgba(255,255,255,0.03)",
    },
    "&.cm-focused .cm-cursor": {
        borderLeftColor: "var(--green)",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
        backgroundColor: "rgba(166, 227, 161, 0.15) !important",
    },
    ".cm-tooltip": {
        backgroundColor: "var(--surface)",
        color: "var(--text)",
        border: "1px solid var(--border)",
    },
    ".cm-tooltip-autocomplete ul li[aria-selected]": {
        backgroundColor: "var(--bg)",
        color: "var(--green)",
    },
    ".cm-completionIcon": { display: "none" },
}, {dark: true})

const forthwrightHighlight = syntaxHighlighting(HighlightStyle.define([
    {tag: tags.keyword, color: "var(--blue)"},
    {tag: tags.definition(tags.variableName), color: "var(--green)", fontWeight: "bold"},
    {tag: tags.number, color: "var(--yellow)"},
    {tag: tags.string, color: "var(--yellow)"},
    {tag: tags.lineComment, color: "var(--dim)", fontStyle: "italic"},
    {tag: tags.blockComment, color: "var(--dim)", fontStyle: "italic"},
]))

// --- Completions ---

let wordList = []

export function setWordList(words) {
    wordList = words
}

function forthCompletion(context) {
    const word = context.matchBefore(/\S+/)
    if (!word || (word.from === word.to && !context.explicit)) return null

    const prefix = word.text.toLowerCase()
    const options = wordList
        .filter(w => w.toLowerCase().startsWith(prefix) && w.toLowerCase() !== prefix)
        .slice(0, 40)
        .map(w => ({label: w, type: "function"}))

    if (options.length === 0) return null
    return {from: word.from, options, filter: false}
}

// --- Eval Decorations ---

const setDecos = StateEffect.define()

class EvalWidget extends WidgetType {
    constructor(text, isError) {
        super()
        this.text = text
        this.isError = isError
    }
    toDOM() {
        const span = document.createElement('span')
        span.className = this.isError ? 'eval-error' : 'eval-ok'
        span.textContent = '  ' + this.text
        return span
    }
    eq(other) { return this.text === other.text && this.isError === other.isError }
}

const evalDecoField = StateField.define({
    create() { return Decoration.none },
    update(decos, tr) {
        if (tr.docChanged) return Decoration.none
        for (const e of tr.effects) {
            if (e.is(setDecos)) return e.value
        }
        return decos
    },
    provide: f => EditorView.decorations.from(f),
})

export function showEvalResult(view, lineNum, text, isError) {
    const doc = view.state.doc
    if (lineNum < 1 || lineNum > doc.lines) return

    const line = doc.line(lineNum)
    const widget = Decoration.widget({
        widget: new EvalWidget(text, isError),
        side: 1,
    })

    const existing = view.state.field(evalDecoField)
    const newDecos = existing.update({add: [widget.range(line.to)], sort: true})
    view.dispatch({effects: setDecos.of(newDecos)})
}

export function clearDecos(view) {
    view.dispatch({effects: setDecos.of(Decoration.none)})
}

// --- Expression Detection ---

export function getExpressionAtCursor(view) {
    const state = view.state
    const doc = state.doc

    if (!state.selection.main.empty) {
        return {
            text: state.sliceDoc(state.selection.main.from, state.selection.main.to),
            line: doc.lineAt(state.selection.main.from).number,
        }
    }

    const pos = state.selection.main.head
    const currentLine = doc.lineAt(pos)
    let lineText = currentLine.text.trimStart()

    // Commented line: strip "\ " prefix
    if (lineText.startsWith('\\ ')) {
        return {text: lineText.substring(2), line: currentLine.number}
    }
    if (lineText === '\\') {
        return {text: '', line: currentLine.number}
    }

    // Check if inside a colon definition
    let defStart = -1
    for (let i = currentLine.number; i >= 1; i--) {
        const l = doc.line(i).text.trimStart()
        if (/^:\s/.test(l) || l === ':') {
            defStart = i
            break
        }
        if (l.includes(';') && i < currentLine.number) break
    }

    if (defStart >= 0) {
        let defEnd = doc.lines
        for (let i = Math.max(defStart, currentLine.number); i <= doc.lines; i++) {
            if (doc.line(i).text.includes(';')) {
                defEnd = i
                break
            }
        }
        return {
            text: state.sliceDoc(doc.line(defStart).from, doc.line(defEnd).to),
            line: defStart,
        }
    }

    return {text: currentLine.text, line: currentLine.number}
}

// --- Create Editor ---

export function createEditor(container, {onEvalExpression, onEvalAll}) {
    const evalExprKeymap = keymap.of([
        {
            key: "Shift-Enter",
            run(view) {
                const expr = getExpressionAtCursor(view)
                if (expr.text.trim()) onEvalExpression(expr.text, expr.line)
                return true
            },
        },
        {
            key: "Ctrl-Shift-Enter",
            mac: "Cmd-Shift-Enter",
            run(view) {
                const code = view.state.doc.toString().trim()
                if (code) onEvalAll(code)
                return true
            },
        },
    ])

    return new EditorView({
        parent: container,
        extensions: [
            basicSetup,
            forthwrightTheme,
            forthwrightHighlight,
            forthLanguage,
            evalDecoField,
            Prec.highest(evalExprKeymap),
            autocompletion({override: [forthCompletion]}),
        ],
    })
}
