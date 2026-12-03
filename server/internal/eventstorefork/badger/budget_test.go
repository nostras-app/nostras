package badger

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"testing"
	"time"

	"github.com/nbd-wtf/go-nostr"
)

// The expensive shape (2026-12-03): a notifications-style filter,
// {kinds:[1], "#p":[someone]}. With kinds present the planner doesn't use
// the "p" tag index (internal.ChooseNarrowestTag gives "p" low goodness);
// it walks the kind:1 index and checks each event's tags. For a pubkey
// that is rarely tagged, that is every kind:1 event in the store.
const (
	rarePubkey  = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	otherPubkey = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
	authorKey   = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	numNoise    = 8000 // kind:1 events tagging otherPubkey, all newer
	numReaction = 5    // kind:1 events tagging rarePubkey, all older
)

func fakeID(i int) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("event-%d", i)))
	return hex.EncodeToString(h[:])
}

func openTestStore(t *testing.T, maxScan int, maxDur time.Duration) *BadgerBackend {
	t.Helper()
	b := &BadgerBackend{Path: t.TempDir(), MaxLimit: 200, MaxScan: maxScan, MaxQueryDuration: maxDur}
	if err := b.Init(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(b.Close)
	ctx := context.Background()
	n := 0
	save := func(kind int, createdAt int, tagged string) {
		evt := &nostr.Event{
			ID:        fakeID(n),
			PubKey:    authorKey,
			CreatedAt: nostr.Timestamp(createdAt),
			Kind:      kind,
			Tags:      nostr.Tags{{"p", tagged}},
			Content:   "x",
			Sig:       "00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
		}
		n++
		if err := b.SaveEvent(ctx, evt); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < numReaction; i++ {
		save(1, 1000+i, rarePubkey)
	}
	for i := 0; i < numNoise; i++ {
		save(1, 100000+i, otherPubkey)
	}
	return b
}

func collect(t *testing.T, b *BadgerBackend, ctx context.Context, f nostr.Filter) []*nostr.Event {
	t.Helper()
	ch, err := b.QueryEvents(ctx, f)
	if err != nil {
		t.Fatal(err)
	}
	var out []*nostr.Event
	for e := range ch {
		out = append(out, e)
	}
	return out
}

var rareFilter = nostr.Filter{Kinds: []int{1}, Tags: nostr.TagMap{"p": {rarePubkey}}, Limit: 10}

func TestNoBudgetScansEverything(t *testing.T) {
	b := openTestStore(t, 0, 0)
	got := collect(t, b, context.Background(), rareFilter)
	if len(got) != numReaction {
		t.Fatalf("without a budget: got %d events, want %d", len(got), numReaction)
	}
}

func TestScanBudgetStopsBroadQuery(t *testing.T) {
	b := openTestStore(t, 5000, 0)
	before := BudgetHits.Load()
	got := collect(t, b, context.Background(), rareFilter)
	if len(got) != 0 {
		t.Fatalf("with a 5000 budget over %d noise events: got %d events, want 0 (stopped early)", numNoise, len(got))
	}
	if BudgetHits.Load() != before+1 {
		t.Fatalf("BudgetHits went from %d to %d, want +1", before, BudgetHits.Load())
	}
}

func TestScanBudgetKeepsNormalQueries(t *testing.T) {
	b := openTestStore(t, 5000, 2*time.Second)
	before := BudgetHits.Load()
	// Same shape, but for the often-tagged pubkey: matches come quickly.
	got := collect(t, b, context.Background(), nostr.Filter{Kinds: []int{1}, Tags: nostr.TagMap{"p": {otherPubkey}}, Limit: 50})
	if len(got) != 50 {
		t.Fatalf("got %d events, want 50", len(got))
	}
	for i, e := range got {
		if want := nostr.Timestamp(100000 + numNoise - 1 - i); e.CreatedAt != want {
			t.Fatalf("event %d: created_at %d, want %d (newest first)", i, e.CreatedAt, want)
		}
	}
	// Author query, the most common shape: limit 200 of 8005.
	got = collect(t, b, context.Background(), nostr.Filter{Authors: []string{authorKey}, Limit: 200})
	if len(got) != 200 {
		t.Fatalf("author query: got %d events, want 200", len(got))
	}
	// By id.
	got = collect(t, b, context.Background(), nostr.Filter{IDs: []string{fakeID(0), fakeID(3)}})
	if len(got) != 2 {
		t.Fatalf("id query: got %d events, want 2", len(got))
	}
	if BudgetHits.Load() != before {
		t.Fatalf("a normal query hit the budget (%d -> %d)", before, BudgetHits.Load())
	}
}

func TestScanBudgetFindsRareKindWithinBudget(t *testing.T) {
	// Same rare filter, but the budget is larger than the noise: the query
	// reaches the old matches and returns all of them.
	b := openTestStore(t, numNoise+numReaction+10, 0)
	got := collect(t, b, context.Background(), rareFilter)
	if len(got) != numReaction {
		t.Fatalf("got %d events, want %d", len(got), numReaction)
	}
}

func TestCancelledContextStopsQuery(t *testing.T) {
	b := openTestStore(t, 0, 0)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	got := collect(t, b, ctx, rareFilter)
	if len(got) != 0 {
		t.Fatalf("cancelled query: got %d events, want 0", len(got))
	}
}

func TestDeadlineStopsQuery(t *testing.T) {
	b := openTestStore(t, 0, time.Nanosecond)
	got := collect(t, b, context.Background(), rareFilter)
	if len(got) != 0 {
		t.Fatalf("1ns deadline: got %d events, want 0", len(got))
	}
}

func TestReplaceIgnoresBudget(t *testing.T) {
	// replace.go's internal lookup passes no budget: replacing a profile
	// must find the old version even when the store is configured tightly.
	b := openTestStore(t, 1, time.Nanosecond)
	ctx := context.Background()
	mk := func(i, ts int) *nostr.Event {
		return &nostr.Event{ID: fakeID(900000 + i), PubKey: authorKey, CreatedAt: nostr.Timestamp(ts), Kind: 0, Content: fmt.Sprint(i), Tags: nostr.Tags{}, Sig: rareSig}
	}
	if err := b.ReplaceEvent(ctx, mk(1, 200000)); err != nil {
		t.Fatal(err)
	}
	if err := b.ReplaceEvent(ctx, mk(2, 200001)); err != nil {
		t.Fatal(err)
	}
	b.MaxScan, b.MaxQueryDuration = 0, 0
	got := collect(t, b, ctx, nostr.Filter{Authors: []string{authorKey}, Kinds: []int{0}})
	if len(got) != 1 || got[0].Content != "2" {
		t.Fatalf("after two replacements: got %d kind:0 events (%v), want only the newest", len(got), got)
	}
}

const rareSig = "00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000"
