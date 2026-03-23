import {createEditor, setWordList, showEvalResult, clearDecos} from './editor.js'

// --- State ---

let editorView = null
let pendingEvalLine = 0
let wordList = []

// --- WebSocket ---

const ws = new WebSocket(`ws://${location.host}/ws`)

ws.onclose = () => appendRepl('disconnected', 'err')
ws.onerror = () => appendRepl('connection error', 'err')

ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    const d = msg.data

    switch (msg.type) {
        case 'ready':
            wordList = d.words || []
            setWordList(wordList)
            appendRepl(`gforth ready (${wordList.length} words)`, 'info')
            break

        case 'eval-result':
            if (d.error) appendRepl(d.error, 'err')
            if (d.output) appendRepl(d.output, 'out')
            if (!d.error && !d.output) appendRepl('ok', 'ok')
            renderStack(d.stack || [], d.depth || 0)

            if (editorView && pendingEvalLine > 0) {
                if (d.error) {
                    showEvalResult(editorView, pendingEvalLine, 'error', true)
                } else {
                    showEvalResult(editorView, pendingEvalLine, 'ok', false)
                }
                pendingEvalLine = 0
            }
            break

        case 'words':
            wordList = d.words || []
            setWordList(wordList)
            break
    }
}

function send(type, data) {
    if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({type, data}))
    }
}

// --- Editor ---

editorView = createEditor(document.getElementById('editor-container'), {
    onEvalExpression(code, line) {
        clearDecos(editorView)
        pendingEvalLine = line
        appendRepl(`> ${code.split('\n')[0]}${code.includes('\n') ? ' ...' : ''}`, 'cmd')
        send('eval', {code})
    },
    onEvalAll(code) {
        clearDecos(editorView)
        pendingEvalLine = code.split('\n').length
        appendRepl('[eval all]', 'info')
        send('eval', {code})
    },
})

document.getElementById('btn-eval').addEventListener('click', () => {
    const code = editorView.state.doc.toString().trim()
    if (!code) return
    clearDecos(editorView)
    pendingEvalLine = code.split('\n').length
    appendRepl('[eval all]', 'info')
    send('eval', {code})
})

// --- Interrupt / Restart ---

document.getElementById('btn-interrupt').addEventListener('click', () => {
    send('interrupt', {})
    appendRepl('interrupted', 'info')
})

document.getElementById('btn-restart').addEventListener('click', () => {
    send('restart', {})
    appendRepl('restarting gforth...', 'info')
})

// --- REPL ---

const replOutput = document.getElementById('repl-output')
const replInput = document.getElementById('repl-input')
const replSearch = document.getElementById('repl-search')
const replSearchRow = document.getElementById('repl-search-row')
const history = []
let histIdx = -1
let searchMode = false
let searchMatches = []
let searchIdx = -1

function appendRepl(text, cls) {
    const div = document.createElement('div')
    div.className = 'repl-' + cls
    div.textContent = text
    replOutput.appendChild(div)
    replOutput.scrollTop = replOutput.scrollHeight
}

replInput.addEventListener('keydown', (e) => {
    // Ctrl+R / Cmd+R: reverse search
    if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
        e.preventDefault()
        enterSearchMode()
        return
    }

    if (e.key === 'Enter') {
        const code = replInput.value.trim()
        if (!code) return
        history.push(code)
        histIdx = history.length
        appendRepl('> ' + code, 'cmd')
        send('eval', {code})
        replInput.value = ''
    } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (histIdx > 0) { histIdx--; replInput.value = history[histIdx] }
    } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (histIdx < history.length - 1) { histIdx++; replInput.value = history[histIdx] }
        else { histIdx = history.length; replInput.value = '' }
    } else if (e.key === 'Tab') {
        e.preventDefault()
        completeRepl()
    }
})

// --- REPL Tab Completion ---

let completionPopup = null

function completeRepl() {
    const val = replInput.value
    const cursor = replInput.selectionStart
    // Find the word being typed
    const before = val.substring(0, cursor)
    const wordMatch = before.match(/(\S+)$/)
    if (!wordMatch) return

    const prefix = wordMatch[1].toLowerCase()
    const matches = wordList
        .filter(w => w.toLowerCase().startsWith(prefix) && w.toLowerCase() !== prefix)
        .slice(0, 20)

    if (matches.length === 0) {
        hideCompletionPopup()
        return
    }

    if (matches.length === 1) {
        // Single match: insert directly
        const start = cursor - wordMatch[1].length
        replInput.value = val.substring(0, start) + matches[0] + ' ' + val.substring(cursor)
        replInput.selectionStart = replInput.selectionEnd = start + matches[0].length + 1
        hideCompletionPopup()
        return
    }

    // Multiple matches: show popup
    showCompletionPopup(matches, wordMatch[1], cursor)
}

function showCompletionPopup(matches, original, cursor) {
    hideCompletionPopup()
    completionPopup = document.createElement('div')
    completionPopup.className = 'completion-popup'

    matches.forEach((word, i) => {
        const item = document.createElement('div')
        item.className = 'completion-item' + (i === 0 ? ' selected' : '')
        item.textContent = word
        item.addEventListener('mousedown', (e) => {
            e.preventDefault()
            insertCompletion(word, original, cursor)
        })
        completionPopup.appendChild(item)
    })

    // Position near the input
    const inputRect = replInput.getBoundingClientRect()
    completionPopup.style.left = inputRect.left + 'px'
    completionPopup.style.bottom = (window.innerHeight - inputRect.top + 4) + 'px'
    document.body.appendChild(completionPopup)

    // Navigate with arrow keys
    let sel = 0
    const handler = (e) => {
        const items = completionPopup.querySelectorAll('.completion-item')
        if (e.key === 'ArrowDown') {
            e.preventDefault()
            items[sel].classList.remove('selected')
            sel = (sel + 1) % items.length
            items[sel].classList.add('selected')
        } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            items[sel].classList.remove('selected')
            sel = (sel - 1 + items.length) % items.length
            items[sel].classList.add('selected')
        } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault()
            insertCompletion(matches[sel], original, cursor)
        } else if (e.key === 'Escape') {
            hideCompletionPopup()
        } else {
            hideCompletionPopup()
            return
        }
    }
    replInput.addEventListener('keydown', handler)
    completionPopup._handler = handler
}

function insertCompletion(word, original, cursor) {
    const val = replInput.value
    const start = cursor - original.length
    replInput.value = val.substring(0, start) + word + ' ' + val.substring(cursor)
    replInput.selectionStart = replInput.selectionEnd = start + word.length + 1
    hideCompletionPopup()
    replInput.focus()
}

function hideCompletionPopup() {
    if (completionPopup) {
        if (completionPopup._handler) {
            replInput.removeEventListener('keydown', completionPopup._handler)
        }
        completionPopup.remove()
        completionPopup = null
    }
}

// --- REPL Reverse Search ---

function enterSearchMode() {
    searchMode = true
    replSearchRow.style.display = 'flex'
    replSearch.value = ''
    replSearch.focus()
    searchMatches = []
    searchIdx = -1
}

function exitSearchMode(apply) {
    searchMode = false
    replSearchRow.style.display = 'none'
    if (apply && searchIdx >= 0 && searchIdx < searchMatches.length) {
        replInput.value = searchMatches[searchIdx]
    }
    replInput.focus()
}

replSearch.addEventListener('input', () => {
    const q = replSearch.value.toLowerCase()
    if (!q) { searchMatches = []; searchIdx = -1; return }
    searchMatches = history.filter(h => h.toLowerCase().includes(q)).reverse()
    searchIdx = searchMatches.length > 0 ? 0 : -1
    updateSearchPreview()
})

replSearch.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault()
        exitSearchMode(true)
    } else if (e.key === 'Escape') {
        e.preventDefault()
        exitSearchMode(false)
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
        // Next match
        e.preventDefault()
        if (searchMatches.length > 0) {
            searchIdx = (searchIdx + 1) % searchMatches.length
            updateSearchPreview()
        }
    }
})

function updateSearchPreview() {
    if (searchIdx >= 0 && searchIdx < searchMatches.length) {
        replInput.value = searchMatches[searchIdx]
    } else {
        replInput.value = ''
    }
}

// --- Stack ---

function renderStack(stack, depth) {
    document.getElementById('stack-depth').textContent = depth > 0 ? `(${depth})` : ''
    const container = document.getElementById('stack-items')
    container.innerHTML = ''

    if (!stack || stack.length === 0) {
        const el = document.createElement('div')
        el.className = 'stack-empty'
        el.textContent = depth === 0 ? 'empty' : `${depth} items`
        container.appendChild(el)
        return
    }

    const display = [...stack].reverse()
    display.forEach((val, i) => {
        const row = document.createElement('div')
        row.className = 'stack-item' + (i === 0 ? ' tos' : '')
        row.innerHTML = `<span class="stack-idx">${i}</span><span class="stack-val">${escapeHtml(val)}</span>`
        container.appendChild(row)
    })
}

function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// --- Resizable Editor/REPL Divider ---

const divider = document.getElementById('divider')
const editorPane = document.getElementById('editor-pane')
const replPane = document.getElementById('repl-pane')

divider.addEventListener('mousedown', (e) => {
    e.preventDefault()
    const startY = e.clientY
    const startEditorH = editorPane.getBoundingClientRect().height
    const startReplH = replPane.getBoundingClientRect().height

    const onMove = (e) => {
        const dy = e.clientY - startY
        const newEditorH = Math.max(100, startEditorH + dy)
        const newReplH = Math.max(80, startReplH - dy)
        editorPane.style.flex = 'none'
        editorPane.style.height = newEditorH + 'px'
        replPane.style.height = newReplH + 'px'
    }
    const onUp = () => {
        document.removeEventListener('mousemove', onMove)
        document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
})

// --- Init ---

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
document.getElementById('keyhint').textContent = `Shift+Enter eval expr · ${mod}+Shift+Enter eval all`

replInput.focus()
