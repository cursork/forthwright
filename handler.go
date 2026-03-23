package main

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"syscall"

	"github.com/gorilla/websocket"
)

// Message is the WebSocket envelope.
type Message struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

// HandleWS upgrades to WebSocket and bridges the gforth session.
func HandleWS(w http.ResponseWriter, r *http.Request, gf *Gforth) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("ws upgrade: %v", err)
		return
	}
	defer conn.Close()

	// Send ready message with initial word list
	sendMsg(conn, "ready", map[string]any{"words": gf.Words})

	for {
		var msg Message
		if err := conn.ReadJSON(&msg); err != nil {
			break
		}

		switch msg.Type {
		case "eval":
			var req struct {
				Code string `json:"code"`
			}
			if err := json.Unmarshal(msg.Data, &req); err != nil {
				continue
			}
			code := strings.TrimSpace(req.Code)
			if code == "" {
				continue
			}

			result := gf.Eval(code)
			sendMsg(conn, "eval-result", result)

			if looksLikeDefinition(code) {
				gf.RefreshWords()
				sendMsg(conn, "words", map[string]any{"words": gf.Words})
			}

		case "interrupt":
			gf.cmd.Process.Signal(syscall.SIGINT)

		case "restart":
			gf.Close()
			newGf, err := NewGforth(gf.cmd.Path)
			if err != nil {
				sendMsg(conn, "error", map[string]any{"message": err.Error()})
				continue
			}
			*gf = *newGf
			sendMsg(conn, "ready", map[string]any{"words": gf.Words})
		}
	}
}

func looksLikeDefinition(code string) bool {
	if strings.Contains(code, ": ") || strings.HasPrefix(code, ":") {
		return true
	}
	for _, w := range strings.Fields(strings.ToLower(code)) {
		switch w {
		case "variable", "constant", "create", "value", "2variable", "2constant":
			return true
		}
	}
	return false
}

func sendMsg(conn *websocket.Conn, typ string, data any) {
	raw, _ := json.Marshal(data)
	conn.WriteJSON(Message{Type: typ, Data: raw})
}
