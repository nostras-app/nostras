package main

import (
	"testing"

	"github.com/nbd-wtf/go-nostr"
)

func TestProfileSearchDoc(t *testing.T) {
	evt := &nostr.Event{ID: "x", Kind: 0, PubKey: "p", Content: `{"name":"OK3E","display_name":"Okie","nip05":"ok3e@blitzwalletapp.com","about":"long bio","picture":"https://x/y.png"}`}
	doc := profileSearchDoc(evt)
	if doc == nil {
		t.Fatal("nil doc")
	}
	want := "OK3E Okie ok3e@blitzwalletapp.com ok3e blitzwalletapp.com"
	if doc.Content != want {
		t.Fatalf("got %q, want %q", doc.Content, want)
	}
	if evt.Content == doc.Content || doc.ID != "x" {
		t.Fatal("original event changed or id lost")
	}
	for _, c := range []string{`not json`, `{"about":"only a bio"}`, `{"name":123}`} {
		if profileSearchDoc(&nostr.Event{Kind: 0, Content: c}) != nil {
			t.Fatalf("expected nil for %s", c)
		}
	}
}
