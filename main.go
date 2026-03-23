package main

import (
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
)

//go:embed web
var webFS embed.FS

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	gforthBin := flag.String("gforth", "gforth", "gforth binary path")
	flag.Parse()

	gf, err := NewGforth(*gforthBin)
	if err != nil {
		log.Fatalf("failed to start gforth: %v", err)
	}
	defer gf.Close()

	webContent, _ := fs.Sub(webFS, "web")
	http.Handle("/", http.FileServer(http.FS(webContent)))
	http.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		HandleWS(w, r, gf)
	})

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt)
	go func() {
		<-sig
		fmt.Fprintln(os.Stderr, "\nshutting down")
		gf.Close()
		os.Exit(0)
	}()

	log.Printf("forthwright → http://localhost%s", *addr)
	log.Fatal(http.ListenAndServe(*addr, nil))
}
