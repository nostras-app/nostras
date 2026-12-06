package main

import (
	"os"
	"strings"
	"testing"
	"time"
)

func TestHeapWatchBelowThreshold(t *testing.T) {
	w := newHeapWatcher(t.TempDir(), 1000)
	if files := w.check(time.Now(), 999); files != nil {
		t.Fatalf("dumped below threshold: %v", files)
	}
}

func TestHeapWatchDumpsAndCoolsDown(t *testing.T) {
	dir := t.TempDir()
	w := newHeapWatcher(dir, 1000)
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	files := w.check(now, 2000)
	if len(files) != 3 {
		t.Fatalf("got %d files, want 3 (heap, goroutines, memstats): %v", len(files), files)
	}
	for _, f := range files {
		st, err := os.Stat(f)
		if err != nil || st.Size() == 0 {
			t.Fatalf("%s missing or empty", f)
		}
		if !strings.Contains(f, "20261206-120000-") {
			t.Fatalf("%s: want the UTC timestamp in the name", f)
		}
	}
	if files := w.check(now.Add(10*time.Minute), 5000); files != nil {
		t.Fatal("dumped again inside the cooldown")
	}
	if files := w.check(now.Add(31*time.Minute), 5000); len(files) != 3 {
		t.Fatal("no dump after the cooldown")
	}
}

func TestHeapWatchKeepsNewestDumps(t *testing.T) {
	dir := t.TempDir()
	w := newHeapWatcher(dir, 1)
	w.keep = 2
	w.cooldown = 0
	start := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	for i := 0; i < 4; i++ {
		w.check(start.Add(time.Duration(i)*time.Minute), 10)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 6 {
		t.Fatalf("got %d files, want 6 (2 dumps x 3)", len(entries))
	}
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), "20261206-1202") && !strings.HasPrefix(e.Name(), "20261206-1203") {
			t.Fatalf("old dump kept: %s", e.Name())
		}
	}
}

func TestHeapWatchReadsRealHeap(t *testing.T) {
	w := newHeapWatcher(t.TempDir(), 1)
	if w.heapObjectBytes() == 0 {
		t.Fatal("heap metric read as 0")
	}
}
