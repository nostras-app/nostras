package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"runtime/metrics"
	"runtime/pprof"
	"sort"
	"strings"
	"time"
)

// heapWatcher saves a heap profile, a goroutine dump and the memory stats
// when the Go heap passes a threshold (2026-12-06). The scan budget and the
// query concurrency cap fixed the steady state, but the heap still peaked
// at ~3.5 GB of a 4 GB machine at some unknown moment (HeapSys 3.57 GB,
// 2.5 GB released; docs/history/2026-12.md), and nothing in the logs says
// what was running. A pprof read by hand only ever sees the quiet state.
//
// Cheap by design: runtime/metrics reads are lock-free (no stop-the-world,
// unlike runtime.ReadMemStats); the profiles are written only on a
// crossing, at most once per cooldown, and only the newest keep files of
// each kind stay on disk.
type heapWatcher struct {
	dir       string
	threshold uint64
	interval  time.Duration
	cooldown  time.Duration
	keep      int

	lastDump time.Time
	sample   []metrics.Sample
}

func newHeapWatcher(dir string, threshold uint64) *heapWatcher {
	return &heapWatcher{
		dir:       dir,
		threshold: threshold,
		interval:  2 * time.Second,
		cooldown:  30 * time.Minute,
		keep:      5,
		sample:    []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}},
	}
}

// heapObjectBytes is the memory held by live and not-yet-swept heap
// objects, about what MemStats.HeapAlloc reports.
func (w *heapWatcher) heapObjectBytes() uint64 {
	metrics.Read(w.sample)
	if w.sample[0].Value.Kind() != metrics.KindUint64 {
		return 0
	}
	return w.sample[0].Value.Uint64()
}

func (w *heapWatcher) run() {
	for range time.Tick(w.interval) {
		w.check(time.Now(), w.heapObjectBytes())
	}
}

// check dumps when heap is over the threshold and the cooldown has passed.
// Returns the files written (for tests and the log line).
func (w *heapWatcher) check(now time.Time, heap uint64) []string {
	if heap < w.threshold || (!w.lastDump.IsZero() && now.Sub(w.lastDump) < w.cooldown) {
		return nil
	}
	w.lastDump = now
	files, err := w.dump(now, heap)
	if err != nil {
		fmt.Printf("heap watch: heap %d MB over %d MB, dump failed: %v\n", heap>>20, w.threshold>>20, err)
		return files
	}
	fmt.Printf("heap watch: heap %d MB over %d MB, saved %s\n", heap>>20, w.threshold>>20, strings.Join(files, ", "))
	return files
}

func (w *heapWatcher) dump(now time.Time, heap uint64) ([]string, error) {
	if err := os.MkdirAll(w.dir, 0o755); err != nil {
		return nil, err
	}
	stamp := now.UTC().Format("20060102-150405")
	var files []string

	write := func(name string, fill func(*bytes.Buffer) error) error {
		var buf bytes.Buffer
		if err := fill(&buf); err != nil {
			return err
		}
		path := filepath.Join(w.dir, stamp+"-"+name)
		if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
			return err
		}
		files = append(files, path)
		return nil
	}

	// Heap first: it's the one that matters, and the spike may be gone a
	// second later.
	if err := write("heap.pb.gz", func(b *bytes.Buffer) error {
		return pprof.Lookup("heap").WriteTo(b, 0)
	}); err != nil {
		return files, err
	}
	// debug=1 groups identical stacks with a count: shows which handlers
	// were running (REQs, outbox fetches, search, imports...).
	if err := write("goroutines.txt", func(b *bytes.Buffer) error {
		return pprof.Lookup("goroutine").WriteTo(b, 1)
	}); err != nil {
		return files, err
	}
	if err := write("memstats.txt", func(b *bytes.Buffer) error {
		var ms runtime.MemStats
		runtime.ReadMemStats(&ms)
		fmt.Fprintf(b, "time %s\ntrigger_heap_objects %d\nHeapAlloc %d\nHeapInuse %d\nHeapSys %d\nHeapReleased %d\nSys %d\nNumGC %d\nNumGoroutine %d\n",
			now.UTC().Format(time.RFC3339), heap, ms.HeapAlloc, ms.HeapInuse, ms.HeapSys, ms.HeapReleased, ms.Sys, ms.NumGC, runtime.NumGoroutine())
		return nil
	}); err != nil {
		return files, err
	}

	w.prune()
	return files, nil
}

// prune keeps the newest `keep` dumps (each dump is 3 files sharing a
// timestamp prefix).
func (w *heapWatcher) prune() {
	entries, err := os.ReadDir(w.dir)
	if err != nil {
		return
	}
	stamps := map[string]bool{}
	for _, e := range entries {
		if i := strings.Index(e.Name(), "-"); i > 0 {
			if j := strings.Index(e.Name()[i+1:], "-"); j > 0 {
				stamps[e.Name()[:i+1+j]] = true
			}
		}
	}
	sorted := make([]string, 0, len(stamps))
	for s := range stamps {
		sorted = append(sorted, s)
	}
	sort.Strings(sorted)
	if len(sorted) <= w.keep {
		return
	}
	old := map[string]bool{}
	for _, s := range sorted[:len(sorted)-w.keep] {
		old[s] = true
	}
	for _, e := range entries {
		for s := range old {
			if strings.HasPrefix(e.Name(), s+"-") {
				os.Remove(filepath.Join(w.dir, e.Name()))
			}
		}
	}
}
