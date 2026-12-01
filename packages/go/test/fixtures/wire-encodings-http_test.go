package client_test

import (
  "context"
  "net/http/httptest"
  "reflect"
  "testing"
  "time"

  "example.com/wire/client"
  "example.com/wire/models"
  "example.com/wire/server"
)

type service struct{}

func (service) EventsCreate(_ context.Context, r server.EventsCreateRequest) (*server.EventsCreateResponse, error) {
  r.Body.Tags = append(r.Body.Tags, "since:"+r.HeaderSince.Format(time.DateOnly))
  for _, id := range r.QueryIds {
    r.Body.Tags = append(r.Body.Tags, string(rune('0'+id)))
  }
  return &server.EventsCreateResponse{HeaderLastModified: models.HTTPDate{Time: r.HeaderSince.Add(time.Hour)}, Body: r.Body}, nil
}

func TestEncodedHTTP(t *testing.T) {
  httpServer := httptest.NewServer(server.NewHandler(service{}))
  defer httpServer.Close()
  since := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
  event := &models.Event{Tags: models.PipeDelimited[string]{"x"}, Token: models.Base64URL{1}}
  result, err := client.NewClient(httpServer.URL).EventsCreate(context.Background(), client.EventsCreateRequest{
    HeaderSince: models.HTTPDate{Time: since}, QueryIds: []int32{1, 2}, Body: event,
  })
  if err != nil {
    t.Fatal(err)
  }
  if !result.HeaderLastModified.Equal(since.Add(time.Hour)) || !reflect.DeepEqual([]string(result.Body.Tags), []string{"x", "since:2026-01-02", "1", "2"}) {
    t.Fatalf("result %+v %+v", result, result.Body.Tags)
  }
}
