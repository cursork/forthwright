package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

// Marker words emit control characters (\x01, \x02) that gforth's
// own input echo can never contain, making them unambiguous delimiters.
const startupDefs = `: .gms 1 emit cr ; : .gme 2 emit cr ; : .forthwright-stack depth dup . cr 0 ?do depth i - 1- pick . cr loop ;`

// lineMsg carries a line read from the PTY.
type lineMsg struct {
	line string
	err  error
}

// Gforth manages a gforth process connected via PTY.
type Gforth struct {
	cmd   *exec.Cmd
	ptmx  *os.File
	lines chan lineMsg
	mu    sync.Mutex
	Words []string
}

// EvalResult holds the outcome of evaluating Forth code.
type EvalResult struct {
	Output string   `json:"output"`
	Stack  []string `json:"stack"`
	Depth  int      `json:"depth"`
	Error  string   `json:"error,omitempty"`
}

// NewGforth spawns gforth in a PTY and defines helper words.
func NewGforth(path string) (*Gforth, error) {
	ptmx, tty, err := pty.Open()
	if err != nil {
		return nil, fmt.Errorf("open pty: %w", err)
	}

	// Disable terminal echo on slave
	if ta, err := unix.IoctlGetTermios(int(tty.Fd()), unix.TIOCGETA); err == nil {
		ta.Lflag &^= unix.ECHO | unix.ECHOE | unix.ECHOK | unix.ECHONL
		_ = unix.IoctlSetTermios(int(tty.Fd()), unix.TIOCSETA, ta)
	}

	_ = pty.Setsize(tty, &pty.Winsize{Rows: 24, Cols: 8192})

	cmd := exec.Command(path)
	cmd.Stdin = tty
	cmd.Stdout = tty
	cmd.Stderr = tty
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}

	if err := cmd.Start(); err != nil {
		ptmx.Close()
		tty.Close()
		return nil, fmt.Errorf("start gforth: %w", err)
	}
	tty.Close()

	gf := &Gforth{cmd: cmd, ptmx: ptmx}
	gf.startReader()

	// Define helpers and drain banner + ok
	fmt.Fprintf(ptmx, "%s\n", startupDefs)
	gf.drainUntil(" ok", 5*time.Second)

	gf.refreshWordsLocked()

	return gf, nil
}

// startReader launches a goroutine that feeds lines into a channel.
func (gf *Gforth) startReader() {
	gf.lines = make(chan lineMsg, 256)
	go func() {
		reader := bufio.NewReaderSize(gf.ptmx, 64*1024)
		for {
			line, err := reader.ReadString('\n')
			gf.lines <- lineMsg{
				line: strings.TrimRight(line, "\r\n"),
				err:  err,
			}
			if err != nil {
				close(gf.lines)
				return
			}
		}
	}()
}

func (gf *Gforth) readLine() (string, error) {
	msg, ok := <-gf.lines
	if !ok {
		return "", io.EOF
	}
	return msg.line, msg.err
}

func (gf *Gforth) readLineTimeout(d time.Duration) (string, error) {
	select {
	case msg, ok := <-gf.lines:
		if !ok {
			return "", io.EOF
		}
		return msg.line, msg.err
	case <-time.After(d):
		return "", errTimeout
	}
}

var errTimeout = fmt.Errorf("timeout")

func (gf *Gforth) drainUntil(substr string, timeout time.Duration) {
	for {
		line, err := gf.readLineTimeout(timeout)
		if strings.Contains(line, substr) || err != nil {
			return
		}
	}
}

// readUntilEndMarker reads lines until \x02 is found, with timeout per line.
func (gf *Gforth) readUntilEndMarker() ([]string, error) {
	var lines []string
	for {
		line, err := gf.readLineTimeout(5 * time.Second)
		if err != nil {
			return lines, err
		}
		if strings.ContainsRune(line, '\x02') {
			break
		}
		lines = append(lines, line)
	}
	// Drain trailing " ok"
	gf.readLineTimeout(2 * time.Second)
	return lines, nil
}

// Eval sends code to gforth and returns the result with stack state.
func (gf *Gforth) Eval(code string) EvalResult {
	gf.mu.Lock()
	defer gf.mu.Unlock()
	return gf.evalLocked(code)
}

func (gf *Gforth) evalLocked(code string) EvalResult {
	fmt.Fprintf(gf.ptmx, "%s\n.gms .forthwright-stack .gme\n", code)

	lines, err := gf.readUntilEndMarker()
	if err != nil {
		// Timeout — likely stuck in compile mode (incomplete definition).
		// Send SIGINT to abort, then drain residual output.
		gf.cmd.Process.Signal(syscall.SIGINT)
		for {
			_, e := gf.readLineTimeout(500 * time.Millisecond)
			if e != nil {
				break
			}
		}
		return EvalResult{
			Stack: []string{},
			Error: "evaluation timed out — incomplete definition or infinite loop",
		}
	}

	// Find the line containing \x01 (start marker from .gms)
	markerIdx := -1
	for i, line := range lines {
		if strings.ContainsRune(line, '\x01') {
			markerIdx = i
			break
		}
	}

	result := EvalResult{Stack: []string{}}

	if markerIdx < 0 {
		result.Output = strings.Join(lines, "\n")
		return result
	}

	// Lines before marker = user output (with gforth's echo + ok)
	userLines := lines[:markerIdx]
	// Lines after marker = stack data
	stackLines := lines[markerIdx+1:]

	result.Output, result.Error = cleanUserOutput(userLines, code)

	// Parse stack: first line = depth, rest = values (bottom to top)
	if len(stackLines) > 0 {
		result.Depth, _ = strconv.Atoi(strings.TrimSpace(stackLines[0]))
		for _, sl := range stackLines[1:] {
			v := strings.TrimSpace(sl)
			if v != "" {
				result.Stack = append(result.Stack, v)
			}
		}
	}

	return result
}

// cleanUserOutput strips gforth's input echo, " ok", and detects errors.
func cleanUserOutput(lines []string, code string) (output, errStr string) {
	codeLines := strings.Split(strings.TrimSpace(code), "\n")
	codeIdx := 0

	var outputs, errors []string

	for _, line := range lines {
		t := strings.TrimSpace(line)
		if t == "" {
			continue
		}

		if isErrorLine(t) {
			errors = append(errors, t)
			continue
		}

		// Strip trailing " ok" / " compiled"
		cleaned := t
		for _, suffix := range []string{"  ok", " ok", "  compiled", " compiled"} {
			if strings.HasSuffix(cleaned, suffix) {
				cleaned = strings.TrimSpace(cleaned[:len(cleaned)-len(suffix)])
				break
			}
		}

		// Strip gforth's echo of the input code line
		if codeIdx < len(codeLines) {
			cl := strings.TrimSpace(codeLines[codeIdx])
			if cl != "" && strings.HasPrefix(cleaned, cl) {
				cleaned = strings.TrimSpace(cleaned[len(cl):])
				codeIdx++
			}
		}

		if cleaned == "" || cleaned == "ok" || cleaned == "compiled" {
			continue
		}

		outputs = append(outputs, cleaned)
	}

	return strings.Join(outputs, "\n"), strings.Join(errors, "\n")
}

func isErrorLine(line string) bool {
	if len(line) > 1 && line[0] == ':' {
		for i := 1; i < len(line); i++ {
			if line[i] == ':' {
				return true
			}
			if line[i] < '0' || line[i] > '9' {
				break
			}
		}
	}
	if strings.HasPrefix(line, ">>>") && strings.HasSuffix(line, "<<<") {
		return true
	}
	if strings.HasPrefix(line, "Backtrace:") {
		return true
	}
	if len(line) > 1 && line[0] == '$' {
		return true
	}
	return false
}

func (gf *Gforth) refreshWordsLocked() {
	fmt.Fprintf(gf.ptmx, ".gms words cr .gme\n")

	lines, err := gf.readUntilEndMarker()
	if err != nil {
		return
	}

	startIdx := -1
	for i, line := range lines {
		if strings.ContainsRune(line, '\x01') {
			startIdx = i
			break
		}
	}

	if startIdx >= 0 {
		var words []string
		for _, line := range lines[startIdx+1:] {
			words = append(words, strings.Fields(line)...)
		}
		gf.Words = words
	}
}

// RefreshWords updates the word list (thread-safe).
func (gf *Gforth) RefreshWords() {
	gf.mu.Lock()
	defer gf.mu.Unlock()
	gf.refreshWordsLocked()
}

// Close terminates the gforth process.
func (gf *Gforth) Close() {
	gf.cmd.Process.Kill()
	gf.ptmx.Close()
	gf.cmd.Wait()
}
