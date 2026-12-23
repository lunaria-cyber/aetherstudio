package main

// Shared (platform independent) part of the Aether Studio host:
// - serves the embedded web application
// - exposes a small token-protected local file API used for saving,
//   opening, exporting, autosave and settings storage.

import (
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

//go:embed web
var webFS embed.FS

const appName = "AetherStudio"

var safeName = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

type hostServer struct {
	token   string
	addr    string
	dataDir string
}

func newToken() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func appDataDir() string {
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	dir := filepath.Join(base, appName)
	_ = os.MkdirAll(filepath.Join(dir, "data"), 0o755)
	return dir
}

// listen tries a small range of fixed ports first so that the page origin
// stays stable between launches, then falls back to any free port.
func listenLocal() (net.Listener, error) {
	for p := 41730; p < 41750; p++ {
		l, err := net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(p))
		if err == nil {
			return l, nil
		}
	}
	return net.Listen("tcp", "127.0.0.1:0")
}

func startServer() (*hostServer, error) {
	l, err := listenLocal()
	if err != nil {
		return nil, err
	}
	s := &hostServer{token: newToken(), addr: l.Addr().String(), dataDir: appDataDir()}
	sub, _ := fs.Sub(webFS, "web")
	mux := http.NewServeMux()
	static := http.FileServer(http.FS(sub))
	mux.HandleFunc("/api/", s.api)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if !s.hostOK(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		static.ServeHTTP(w, r)
	})
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = srv.Serve(l) }()
	return s, nil
}

func (s *hostServer) URL() string { return "http://" + s.addr + "/index.html" }

// hostOK blocks DNS-rebinding style access from other origins.
func (s *hostServer) hostOK(r *http.Request) bool {
	return r.Host == s.addr
}

func (s *hostServer) api(w http.ResponseWriter, r *http.Request) {
	if !s.hostOK(r) || r.Header.Get("X-Aether-Token") != s.token {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	switch strings.TrimPrefix(r.URL.Path, "/api/") {
	case "file":
		s.handleFile(w, r)
	case "data":
		s.handleData(w, r)
	case "info":
		writeJSON(w, map[string]any{"dataDir": s.dataDir, "host": "windows-webview2"})
	default:
		http.NotFound(w, r)
	}
}

// /api/file?path=ABSOLUTE  GET reads, PUT writes (atomically).
// Paths originate from native dialogs chosen by the user.
func (s *hostServer) handleFile(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if p == "" || !filepath.IsAbs(p) {
		http.Error(w, "absolute path required", http.StatusBadRequest)
		return
	}
	p = filepath.Clean(p)
	switch r.Method {
	case http.MethodGet:
		f, err := os.Open(p)
		if err != nil {
			http.Error(w, err.Error(), http.StatusNotFound)
			return
		}
		defer f.Close()
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = io.Copy(w, f)
	case http.MethodPut, http.MethodPost:
		if err := atomicWrite(p, r.Body); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"ok": true, "path": p})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

// /api/data?name=NAME  app-private storage (settings, brushes, autosave).
func (s *hostServer) handleData(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	if !safeName.MatchString(name) {
		http.Error(w, "bad name", http.StatusBadRequest)
		return
	}
	p := filepath.Join(s.dataDir, "data", name)
	switch r.Method {
	case http.MethodGet:
		st, err := os.Stat(p)
		if err != nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("X-Modified", strconv.FormatInt(st.ModTime().UnixMilli(), 10))
		f, err := os.Open(p)
		if err != nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		defer f.Close()
		_, _ = io.Copy(w, f)
	case http.MethodPut, http.MethodPost:
		if err := atomicWrite(p, r.Body); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	case http.MethodDelete:
		_ = os.Remove(p)
		writeJSON(w, map[string]any{"ok": true})
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func atomicWrite(p string, body io.Reader) error {
	dir := filepath.Dir(p)
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return errors.New("folder does not exist: " + dir)
	}
	tmp, err := os.CreateTemp(dir, ".aether-*.tmp")
	if err != nil {
		return err
	}
	name := tmp.Name()
	if _, err = io.Copy(tmp, body); err != nil {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err = tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	if err = os.Rename(name, p); err != nil {
		// Rename can fail on Windows if the target is locked; fall back to copy.
		in, e2 := os.Open(name)
		if e2 != nil {
			os.Remove(name)
			return err
		}
		out, e3 := os.Create(p)
		if e3 != nil {
			in.Close()
			os.Remove(name)
			return e3
		}
		_, e4 := io.Copy(out, in)
		in.Close()
		out.Close()
		os.Remove(name)
		return e4
	}
	return nil
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
