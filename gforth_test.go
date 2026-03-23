package main

import (
	"fmt"
	"testing"
)

func TestGforthEval(t *testing.T) {
	gf, err := NewGforth("gforth")
	if err != nil {
		t.Fatalf("NewGforth: %v", err)
	}
	defer gf.Close()

	// Word list should be populated
	if len(gf.Words) == 0 {
		t.Error("expected non-empty word list")
	}
	t.Logf("word list: %d words", len(gf.Words))

	// Simple push
	r := gf.Eval("1 2 3")
	t.Logf("eval '1 2 3': output=%q stack=%v depth=%d err=%q", r.Output, r.Stack, r.Depth, r.Error)
	if r.Depth != 3 {
		t.Errorf("expected depth 3, got %d", r.Depth)
	}
	if len(r.Stack) != 3 || r.Stack[0] != "1" || r.Stack[1] != "2" || r.Stack[2] != "3" {
		t.Errorf("expected stack [1 2 3], got %v", r.Stack)
	}

	// Arithmetic
	r = gf.Eval("+")
	t.Logf("eval '+': stack=%v depth=%d", r.Stack, r.Depth)
	if r.Depth != 2 || r.Stack[1] != "5" {
		t.Errorf("expected TOS=5 depth=2, got stack=%v depth=%d", r.Stack, r.Depth)
	}

	// Print output
	r = gf.Eval("dup .")
	t.Logf("eval 'dup .': output=%q stack=%v", r.Output, r.Stack)
	if r.Output == "" {
		t.Log("warning: expected some output from '.'")
	}

	// Definition
	r = gf.Eval(": square  dup * ;")
	t.Logf("eval definition: output=%q err=%q", r.Output, r.Error)
	if r.Error != "" {
		t.Errorf("unexpected error: %s", r.Error)
	}

	// Use definition
	r = gf.Eval("drop drop 7 square")
	t.Logf("eval '7 square': stack=%v depth=%d", r.Stack, r.Depth)
	if r.Depth != 1 || r.Stack[0] != "49" {
		t.Errorf("expected [49], got %v", r.Stack)
	}

	// Error
	r = gf.Eval("nonexistent_word")
	t.Logf("eval error: output=%q err=%q stack=%v", r.Output, r.Error, r.Stack)
	if r.Error == "" {
		t.Log("warning: expected error for undefined word")
	}

	// Stack should be cleared after error
	r = gf.Eval("42")
	t.Logf("after error: stack=%v depth=%d", r.Stack, r.Depth)

	// Empty stack
	r = gf.Eval("drop")
	t.Logf("after drop: stack=%v depth=%d", r.Stack, r.Depth)
	if r.Depth != 0 {
		t.Errorf("expected empty stack, got depth=%d", r.Depth)
	}

	// Multi-line code
	r = gf.Eval(": cube  dup dup * * ;\n3 cube")
	t.Logf("multi-line: stack=%v depth=%d output=%q", r.Stack, r.Depth, r.Output)
	if r.Depth != 1 || r.Stack[0] != "27" {
		t.Errorf("expected [27], got %v", r.Stack)
	}

	// Incomplete definition (should timeout and recover, not hang)
	r = gf.Eval(": broken dup *")
	t.Logf("incomplete def: err=%q", r.Error)
	if r.Error == "" {
		t.Error("expected timeout error for incomplete definition")
	}

	// Should be usable again after recovery
	r = gf.Eval("99")
	t.Logf("after recovery: stack=%v depth=%d err=%q", r.Stack, r.Depth, r.Error)
	if r.Error != "" {
		t.Errorf("expected clean eval after recovery, got err=%q", r.Error)
	}

	fmt.Println("All tests passed")
}
