package server_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	feedclient "example.com/e2e/feed/client"
	feedgin "example.com/e2e/feed/gin"
	feedmodels "example.com/e2e/feed/models"
	feednethttp "example.com/e2e/feed/nethttp"
)

// feedEvents yields a pet, a note and a count, then [done]; with fail set it drops the connection before [done] unless
// the client resumes after event 3.
func feedEvents(ctx context.Context, lastEventID string, fail bool, species string) []any {
	if lastEventID == "3" {
		return []any{"done"}
	}
	events := []any{&feedmodels.Pet{Id: 1, Name: "Milo:" + species}, "note", int32(3)}
	if !fail {
		events = append(events, "done")
	}
	return events
}

type feedNethttp struct{}

func nethttpEvent(item any, id int) feednethttp.FeedWatchEvent {
	event := feednethttp.FeedWatchEvent{ID: string(rune('0' + id))}
	switch v := item.(type) {
	case *feedmodels.Pet:
		event.Added = v
	case int32:
		event.Count = &v
	case string:
		if v == "done" {
			event.Message = true
		} else {
			event.Note = &v
		}
	}
	return event
}

func (feedNethttp) FeedWatch(ctx context.Context, r feednethttp.FeedWatchRequest) (func(yield func(feednethttp.FeedWatchEvent, error) bool), error) {
	items := feedEvents(ctx, feednethttp.LastEventID(ctx), r.QueryFail != nil && *r.QueryFail == 1, "any")
	return func(yield func(feednethttp.FeedWatchEvent, error) bool) {
		for i, item := range items {
			if !yield(nethttpEvent(item, i+1), nil) {
				return
			}
		}
	}, nil
}

func (feedNethttp) FeedWatchPlugin(ctx context.Context, r feednethttp.FeedWatchPluginRequest) (func(yield func(feednethttp.FeedWatchPluginEvent, error) bool), error) {
	return func(yield func(feednethttp.FeedWatchPluginEvent, error) bool) {
		pet := &feedmodels.Pet{Id: 2, Name: "plugin:" + string(*r.Body.Species)}
		if yield(feednethttp.FeedWatchPluginEvent{Added: pet}, nil) {
			yield(feednethttp.FeedWatchPluginEvent{Message: true}, nil)
		}
	}, nil
}

func (feedNethttp) FeedRaw(_ context.Context, r feednethttp.FeedRawRequest) (func(yield func(feednethttp.SSEMessage, error) bool), error) {
	return func(yield func(feednethttp.SSEMessage, error) bool) {
		for i := int32(0); i < r.QueryCount; i++ {
			if !yield(feednethttp.SSEMessage{Event: "tick", Data: "line1\nline2"}, nil) {
				return
			}
		}
	}, nil
}

func (feedNethttp) PetsGetPet(_ context.Context, r feednethttp.PetsGetPetRequest) (*feedmodels.Pet, error) {
	return &feedmodels.Pet{Id: r.PathPetId, Name: "Milo"}, nil
}

type feedGin struct{}

func ginEvent(item any, id int) feedgin.FeedWatchEvent {
	event := nethttpEvent(item, id)
	return feedgin.FeedWatchEvent{ID: event.ID, Added: event.Added, Note: event.Note, Count: event.Count, Message: event.Message}
}

func (feedGin) FeedWatch(ctx context.Context, r feedgin.FeedWatchRequest) (func(yield func(feedgin.FeedWatchEvent, error) bool), error) {
	items := feedEvents(ctx, feedgin.LastEventID(ctx), r.QueryFail != nil && *r.QueryFail == 1, "any")
	return func(yield func(feedgin.FeedWatchEvent, error) bool) {
		for i, item := range items {
			if !yield(ginEvent(item, i+1), nil) {
				return
			}
		}
	}, nil
}

func (feedGin) FeedWatchPlugin(ctx context.Context, r feedgin.FeedWatchPluginRequest) (func(yield func(feedgin.FeedWatchPluginEvent, error) bool), error) {
	return func(yield func(feedgin.FeedWatchPluginEvent, error) bool) {
		pet := &feedmodels.Pet{Id: 2, Name: "plugin:" + string(*r.Body.Species)}
		if yield(feedgin.FeedWatchPluginEvent{Added: pet}, nil) {
			yield(feedgin.FeedWatchPluginEvent{Message: true}, nil)
		}
	}, nil
}

func (feedGin) FeedRaw(_ context.Context, r feedgin.FeedRawRequest) (func(yield func(feedgin.SSEMessage, error) bool), error) {
	return func(yield func(feedgin.SSEMessage, error) bool) {
		for i := int32(0); i < r.QueryCount; i++ {
			if !yield(feedgin.SSEMessage{Event: "tick", Data: "line1\nline2"}, nil) {
				return
			}
		}
	}, nil
}

func (feedGin) PetsGetPet(_ context.Context, r feedgin.PetsGetPetRequest) (*feedmodels.Pet, error) {
	return &feedmodels.Pet{Id: r.PathPetId, Name: "Milo"}, nil
}

func TestServerSentEvents(t *testing.T) {
	for _, transport := range []struct {
		name    string
		handler http.Handler
	}{
		{"nethttp", feednethttp.NewHandler(feedNethttp{})},
		{"gin", feedgin.NewHandler(feedGin{})},
	} {
		t.Run(transport.name, func(t *testing.T) {
			server := httptest.NewServer(transport.handler)
			defer server.Close()
			ctx := t.Context()
			api := feedclient.NewClient(server.URL)
			api.SSEReconnect = &feedclient.SSEReconnect{InitialDelay: 5 * time.Millisecond}
			fail := int32(1)
			stream, err := api.FeedWatch(ctx, feedclient.FeedWatchRequest{QueryFail: &fail})
			if err != nil {
				t.Fatal(err)
			}
			var events []feedclient.FeedWatchEvent
			for stream.Next() {
				events = append(events, stream.Current())
			}
			if stream.Err() != nil || len(events) != 4 || events[0].Added.Name != "Milo:any" || *events[1].Note != "note" ||
				*events[2].Count != 3 || !events[3].Message {
				t.Fatalf("watch: %+v %v", events, stream.Err())
			}
			species := feedmodels.SpeciesBird
			plugin, err := api.FeedWatchPlugin(ctx, feedclient.FeedWatchPluginRequest{Body: &feedmodels.FeedFilter{Species: &species}})
			if err != nil {
				t.Fatal(err)
			}
			var names []string
			for event, err := range plugin.All() {
				if err != nil {
					t.Fatal(err)
				}
				if event.Added != nil {
					names = append(names, event.Added.Name)
				}
			}
			if len(names) != 1 || names[0] != "plugin:parrot" {
				t.Fatalf("plugin: %v", names)
			}
			// The untyped stream has no terminal event: a reconnecting client would resume it forever.
			raw, err := feedclient.NewClient(server.URL).FeedRaw(ctx, feedclient.FeedRawRequest{QueryCount: 2})
			if err != nil {
				t.Fatal(err)
			}
			count := 0
			for message, err := range raw.All() {
				if err != nil || message.Event != "tick" || message.Data != "line1\nline2" {
					t.Fatalf("raw: %+v %v", message, err)
				}
				count++
			}
			if count != 2 {
				t.Fatalf("raw count %d", count)
			}
		})
	}
}
