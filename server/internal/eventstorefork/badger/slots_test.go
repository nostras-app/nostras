package badger

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/nbd-wtf/go-nostr"
)

// Tests for MaxConcurrentQueries (2026-12-04). They reuse openTestStore
// from budget_test.go and set the cap before Init by hand.

func openCappedStore(t *testing.T, slots int, wait time.Duration) *BadgerBackend {
	t.Helper()
	b := openTestStore(t, 5000, wait)
	b.MaxConcurrentQueries = slots
	b.querySlots = make(chan struct{}, slots)
	return b
}

var authorFilter = nostr.Filter{Authors: []string{authorKey}, Limit: 20}

func TestSlotWaitThenGiveUp(t *testing.T) {
	b := openCappedStore(t, 1, 100*time.Millisecond)
	b.querySlots <- struct{}{} // all slots taken
	waits, drops := QueueWaits.Load(), QueueDrops.Load()
	start := time.Now()
	got := collect(t, b, context.Background(), authorFilter)
	if len(got) != 0 {
		t.Fatalf("no free slot: got %d events, want 0", len(got))
	}
	if el := time.Since(start); el < 90*time.Millisecond || el > time.Second {
		t.Fatalf("gave up after %v, want about 100ms", el)
	}
	if QueueWaits.Load() != waits+1 || QueueDrops.Load() != drops+1 {
		t.Fatalf("waits +%d drops +%d, want +1 +1", QueueWaits.Load()-waits, QueueDrops.Load()-drops)
	}
}

func TestSlotWaitThenRun(t *testing.T) {
	b := openCappedStore(t, 1, 2*time.Second)
	b.querySlots <- struct{}{}
	go func() {
		time.Sleep(50 * time.Millisecond)
		<-b.querySlots
	}()
	drops := QueueDrops.Load()
	got := collect(t, b, context.Background(), authorFilter)
	if len(got) != 20 {
		t.Fatalf("slot freed after 50ms: got %d events, want 20", len(got))
	}
	if QueueDrops.Load() != drops {
		t.Fatal("query was dropped although a slot freed in time")
	}
}

func TestSlotWaitEndsWithContext(t *testing.T) {
	b := openCappedStore(t, 1, 5*time.Second)
	b.querySlots <- struct{}{}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	got := collect(t, b, ctx, authorFilter)
	if len(got) != 0 || time.Since(start) > time.Second {
		t.Fatalf("cancelled while waiting: got %d events after %v, want 0 soon", len(got), time.Since(start))
	}
}

func TestSlowReaderDoesNotHoldSlot(t *testing.T) {
	b := openCappedStore(t, 1, 2*time.Second)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// Query A: never read. Its results are ready, its slot must be free.
	if _, err := b.QueryEvents(ctx, authorFilter); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond)
	got := collect(t, b, context.Background(), authorFilter)
	if len(got) != 20 {
		t.Fatalf("second query behind an unread one: got %d events, want 20", len(got))
	}
}

func TestManyQueriesUnderCap(t *testing.T) {
	b := openCappedStore(t, 4, 10*time.Second)
	drops := QueueDrops.Load()
	var wg sync.WaitGroup
	errs := make(chan string, 64)
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ch, err := b.QueryEvents(context.Background(), authorFilter)
			if err != nil {
				errs <- err.Error()
				return
			}
			n := 0
			for range ch {
				n++
			}
			if n != 20 {
				errs <- "short result"
			}
			if len(b.querySlots) > 4 {
				errs <- "more than 4 slots in use"
			}
		}()
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatal(e)
	}
	if QueueDrops.Load() != drops {
		t.Fatal("a query was dropped")
	}
	if len(b.querySlots) != 0 {
		t.Fatalf("%d slots still held after all queries finished", len(b.querySlots))
	}
}

func TestNoCapByDefault(t *testing.T) {
	b := openTestStore(t, 5000, 0)
	if b.querySlots != nil {
		t.Fatal("slots allocated with MaxConcurrentQueries = 0")
	}
	if got := collect(t, b, context.Background(), authorFilter); len(got) != 20 {
		t.Fatalf("got %d events, want 20", len(got))
	}
}
