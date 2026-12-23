//go:build windows

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
)

var (
	user32                 = syscall.NewLazyDLL("user32.dll")
	comdlg32               = syscall.NewLazyDLL("comdlg32.dll")
	procMessageBoxW        = user32.NewProc("MessageBoxW")
	procShowWindow         = user32.NewProc("ShowWindow")
	procGetWindowLongPtrW  = user32.NewProc("GetWindowLongPtrW")
	procSetWindowLongPtrW  = user32.NewProc("SetWindowLongPtrW")
	procSetWindowPos       = user32.NewProc("SetWindowPos")
	procMonitorFromWindow  = user32.NewProc("MonitorFromWindow")
	procGetMonitorInfoW    = user32.NewProc("GetMonitorInfoW")
	procGetWindowPlacement = user32.NewProc("GetWindowPlacement")
	procSetWindowPlacement = user32.NewProc("SetWindowPlacement")
	procGetOpenFileNameW   = comdlg32.NewProc("GetOpenFileNameW")
	procGetSaveFileNameW   = comdlg32.NewProc("GetSaveFileNameW")
	procCallWindowProcW    = user32.NewProc("CallWindowProcW")
	procPostMessageW       = user32.NewProc("PostMessageW")
)

const (
	gwlStyle         = ^uintptr(15) // -16
	wsOverlappedWin  = 0x00CF0000
	wsPopup          = 0x80000000
	wsVisible        = 0x10000000
	swpFrameChanged  = 0x0020
	swpNoOwnerZOrder = 0x0200
	swpNoZOrder      = 0x0004
	swMaximize       = 3
)

type rect struct{ Left, Top, Right, Bottom int32 }
type point struct{ X, Y int32 }
type monitorInfo struct {
	CbSize    uint32
	RcMonitor rect
	RcWork    rect
	DwFlags   uint32
}
type windowPlacement struct {
	Length           uint32
	Flags            uint32
	ShowCmd          uint32
	PtMinPosition    point
	PtMaxPosition    point
	RcNormalPosition rect
}

type openFileNameW struct {
	lStructSize       uint32
	hwndOwner         uintptr
	hInstance         uintptr
	lpstrFilter       *uint16
	lpstrCustomFilter *uint16
	nMaxCustFilter    uint32
	nFilterIndex      uint32
	lpstrFile         *uint16
	nMaxFile          uint32
	lpstrFileTitle    *uint16
	nMaxFileTitle     uint32
	lpstrInitialDir   *uint16
	lpstrTitle        *uint16
	Flags             uint32
	nFileOffset       uint16
	nFileExtension    uint16
	lpstrDefExt       *uint16
	lCustData         uintptr
	lpfnHook          uintptr
	lpTemplateName    *uint16
	pvReserved        uintptr
	dwReserved        uint32
	FlagsEx           uint32
}

var (
	origWndProc   uintptr
	pageReady     bool
	allowClose    bool
	evalJS        func(string)
	mainHwnd      uintptr
	isFullscreen  bool
	savedStyle    uintptr
	savedPlace    windowPlacement
	lastDialogDir string
)

func fatal(msg string) {
	t, _ := syscall.UTF16PtrFromString("Aether Studio")
	m, _ := syscall.UTF16PtrFromString(msg)
	procMessageBoxW.Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), 0x10)
	os.Exit(1)
}

// filterSpec format: "Label|*.png;*.jpg|Other|*.x"
func buildFilter(spec string) *uint16 {
	parts := strings.Split(spec, "|")
	var u []uint16
	for _, p := range parts {
		s, _ := syscall.UTF16FromString(p) // includes trailing NUL
		u = append(u, s...)
	}
	u = append(u, 0)
	return &u[0]
}

func fileDialog(save bool, title, defaultName, filterSpec, defExt string) string {
	buf := make([]uint16, 32768)
	if defaultName != "" {
		n, _ := syscall.UTF16FromString(defaultName)
		copy(buf, n)
	}
	t, _ := syscall.UTF16PtrFromString(title)
	ofn := openFileNameW{
		hwndOwner:    mainHwnd,
		lpstrFilter:  buildFilter(filterSpec),
		nFilterIndex: 1,
		lpstrFile:    &buf[0],
		nMaxFile:     uint32(len(buf)),
		lpstrTitle:   t,
	}
	ofn.lStructSize = uint32(unsafe.Sizeof(ofn))
	if lastDialogDir != "" {
		ofn.lpstrInitialDir, _ = syscall.UTF16PtrFromString(lastDialogDir)
	}
	if defExt != "" {
		ofn.lpstrDefExt, _ = syscall.UTF16PtrFromString(strings.TrimPrefix(defExt, "."))
	}
	const ofnOverwritePrompt, ofnNoChangeDir, ofnPathMustExist, ofnFileMustExist, ofnExplorer = 0x2, 0x8, 0x800, 0x1000, 0x80000
	var r uintptr
	if save {
		ofn.Flags = ofnOverwritePrompt | ofnNoChangeDir | ofnPathMustExist | ofnExplorer
		r, _, _ = procGetSaveFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
	} else {
		ofn.Flags = ofnNoChangeDir | ofnPathMustExist | ofnFileMustExist | ofnExplorer
		r, _, _ = procGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
	}
	if r == 0 {
		return ""
	}
	p := syscall.UTF16ToString(buf)
	lastDialogDir = filepath.Dir(p)
	return p
}

func setFullscreen(on bool) bool {
	if on == isFullscreen || mainHwnd == 0 {
		return isFullscreen
	}
	if on {
		savedStyle, _, _ = procGetWindowLongPtrW.Call(mainHwnd, gwlStyle)
		savedPlace.Length = uint32(unsafe.Sizeof(savedPlace))
		procGetWindowPlacement.Call(mainHwnd, uintptr(unsafe.Pointer(&savedPlace)))
		mon, _, _ := procMonitorFromWindow.Call(mainHwnd, 2)
		mi := monitorInfo{}
		mi.CbSize = uint32(unsafe.Sizeof(mi))
		procGetMonitorInfoW.Call(mon, uintptr(unsafe.Pointer(&mi)))
		procSetWindowLongPtrW.Call(mainHwnd, gwlStyle, uintptr(wsPopup|wsVisible))
		r := mi.RcMonitor
		procSetWindowPos.Call(mainHwnd, 0, uintptr(r.Left), uintptr(r.Top),
			uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), swpFrameChanged|swpNoOwnerZOrder)
	} else {
		procSetWindowLongPtrW.Call(mainHwnd, gwlStyle, savedStyle)
		procSetWindowPlacement.Call(mainHwnd, uintptr(unsafe.Pointer(&savedPlace)))
		procSetWindowPos.Call(mainHwnd, 0, 0, 0, 0, 0, swpFrameChanged|swpNoOwnerZOrder|swpNoZOrder|0x1|0x2)
	}
	isFullscreen = on
	return isFullscreen
}

const wmClose = 0x0010

// closeGuard intercepts the window close button so the page can offer to save
// unsaved work. It only intercepts once the page has reported it is ready, so a
// broken page can never trap the user.
func closeGuard(hwnd, msg, wp, lp uintptr) uintptr {
	if msg == wmClose && pageReady && !allowClose && evalJS != nil {
		evalJS("window.__aetherRequestClose ? window.__aetherRequestClose() : window.hostQuit()")
		return 0
	}
	r, _, _ := procCallWindowProcW.Call(origWndProc, hwnd, msg, wp, lp)
	return r
}

func main() {
	runtime.LockOSThread()
	srv, err := startServer()
	if err != nil {
		fatal("Could not start the local render service: " + err.Error())
	}

	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     os.Getenv("AETHER_DEBUG") == "1",
		AutoFocus: true,
		DataPath:  filepath.Join(srv.dataDir, "WebView2"),
		WindowOptions: webview2.WindowOptions{
			Title:  "Aether Studio",
			Width:  1600,
			Height: 960,
			IconId: 2,
			Center: true,
		},
	})
	if w == nil {
		fatal("Microsoft Edge WebView2 Runtime was not found.\n\nIt ships with Windows 10/11; if it was removed, install it from:\nhttps://developer.microsoft.com/microsoft-edge/webview2/")
	}
	defer w.Destroy()
	mainHwnd = uintptr(w.Window())
	w.SetSize(1100, 700, webview2.HintMin)
	procShowWindow.Call(mainHwnd, swMaximize)

	boot, _ := json.Marshal(map[string]any{"token": srv.token, "native": true})
	w.Init("window.__AETHER_HOST=" + string(boot) + ";")

	// File dialogs run modal message loops, which WebView2 does not allow inside its
	// event callbacks. Defer them to the main loop and resolve the JS promise after.
	_ = w.Bind("hostDialog", func(id int, kind, title, defaultName, filter, ext string) {
		w.Dispatch(func() {
			p := fileDialog(kind == "save", title, defaultName, filter, ext)
			b, _ := json.Marshal(p)
			w.Eval("window.__aetherDialogDone && window.__aetherDialogDone(" + strconv.Itoa(id) + "," + string(b) + ")")
		})
	})
	_ = w.Bind("hostSetFullscreen", func(on bool) bool {
		w.Dispatch(func() { setFullscreen(on) })
		return on
	})
	_ = w.Bind("hostSetTitle", func(t string) { w.SetTitle(t) })
	_ = w.Bind("hostQuit", func() {
		allowClose = true
		procPostMessageW.Call(mainHwnd, wmClose, 0, 0)
	})
	_ = w.Bind("hostReady", func() { pageReady = true })
	evalJS = w.Eval
	gwlpWndProc := ^uintptr(3) // -4
	origWndProc, _, _ = procSetWindowLongPtrW.Call(mainHwnd, gwlpWndProc, syscall.NewCallback(closeGuard))

	w.Navigate(srv.URL())
	w.Run()
}
