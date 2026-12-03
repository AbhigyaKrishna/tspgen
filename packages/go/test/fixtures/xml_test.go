package client_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"example.com/lib/client"
	"example.com/lib/models"
	"example.com/lib/server"
)

type service struct{}

func (service) BooksSave(_ context.Context, request server.BooksSaveRequest) (*models.Book, error) {
	if request.Body.Title == "bad" {
		return nil, &server.BooksSave400Error{Body: &models.Problem{Message: "a < b"}}
	}
	return request.Body, nil
}
func (service) BooksText(_ context.Context, request server.BooksTextRequest) (*models.Text, error) {
	return request.Body, nil
}
func (service) BooksRaw(_ context.Context, request server.BooksRawRequest) (string, error) {
	return request.Body, nil
}
func (service) BooksBoth(_ context.Context, request server.BooksBothRequest) error { return nil }
func (service) BooksPages(_ context.Context, request server.BooksPagesRequest) (*models.Page, error) {
	if request.QueryToken == nil {
		next := "two"
		return &models.Page{Items: []*models.Author{{Name: "a"}}, Next: &next}, nil
	}
	return &models.Page{Items: []*models.Author{{Name: *request.QueryToken}}}, nil
}

func book() *models.Book {
	note, born := " spaced <&> ", "1900-01-02"
	return &models.Book{
		Id: 7, Title: "T", Note: &note, Authors: []*models.Author{{Name: "A", Born: &born}, {Name: "B"}},
		Tags: []string{"x", "y"}, Empty: []string{}, Status: models.StatusOpen, Cover: []byte{0, 255},
		Published: "2022-08-26T18:38:00Z", Seen: "Fri, 26 Aug 2022 14:38:00 GMT", Rating: 1.5,
		Counts: map[string]int32{"a": 1, "b": 2}, Lead: &models.Author{Name: "L"},
	}
}

const wire = `<b:Book xmlns:b="http://example.com/books" xmlns:x="http://example.com/extra" id="7"><Title>T</Title><x:note> spaced &lt;&amp;&gt; </x:note><Author born="1900-01-02"><name>A</name></Author><Author><name>B</name></Author><tags><Tag>x</Tag><Tag>y</Tag></tags><empty></empty><status>open</status><cover>AP8=</cover><published>2022-08-26T18:38:00Z</published><seen>Fri, 26 Aug 2022 14:38:00 GMT</seen><rating>1.5</rating><counts><a>1</a><b>2</b></counts><lead><name>L</name></lead></b:Book>`

const root = "b|http://example.com/books|Book"

func TestRoundTrip(t *testing.T) {
	httpServer := httptest.NewServer(server.NewHandler(service{}))
	defer httpServer.Close()
	api, ctx := client.NewClient(httpServer.URL), context.Background()
	got, err := api.BooksSave(ctx, client.BooksSaveRequest{Body: book()})
	if err != nil || !reflect.DeepEqual(got, book()) {
		a, _ := json.Marshal(got)
		t.Fatalf("%s %v", a, err)
	}
	bad := book()
	bad.Title = "bad"
	var typed *client.BooksSave400Error
	if _, err := api.BooksSave(ctx, client.BooksSaveRequest{Body: bad}); !errors.As(err, &typed) || typed.Body.Message != "a < b" {
		t.Fatalf("typed error: %v", err)
	}
	text, err := api.BooksText(ctx, client.BooksTextRequest{Body: &models.Text{Lang: "en", Value: " hi "}})
	if err != nil || text.Value != " hi " || text.Lang != "en" {
		t.Fatalf("%+v %v", text, err)
	}
	raw, err := api.BooksRaw(ctx, client.BooksRawRequest{Body: "<any/>"})
	if err != nil || raw != "<any/>" {
		t.Fatalf("%q %v", raw, err)
	}
	var names []string
	api.BooksPagesItems(ctx, client.BooksPagesRequest{})(func(item *models.Author, err error) bool {
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, item.Name)
		return true
	})
	if strings.Join(names, ",") != "a,two" {
		t.Fatal(names)
	}
}

func TestWire(t *testing.T) {
	data, err := models.EncodeXML(book(), root)
	if err != nil || strings.TrimSpace(strings.TrimPrefix(string(data), `<?xml version="1.0" encoding="UTF-8"?>`)) != wire {
		t.Fatalf("%v\n%s", err, data)
	}
	var types []string
	seen := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		types = append(types, r.Header.Get("Content-Type"), string(body))
		w.WriteHeader(204)
	}))
	defer seen.Close()
	if err := client.NewClient(seen.URL).BooksBoth(context.Background(), client.BooksBothRequest{Body: &models.Author{Name: "n"}}); err != nil || types[0] != "application/json" || types[1] != `{"name":"n"}` {
		t.Fatalf("%v %v", err, types)
	}
}

func TestDecode(t *testing.T) {
	var got models.Book
	// Another prefix, a comment and CDATA are the same document.
	same := strings.NewReplacer("<b:", "<q:", "</b:", "</q:", "xmlns:b", "xmlns:q", "<Title>T</Title>", "<!-- c --><Title><![CDATA[T]]></Title>").Replace(wire)
	if err := models.DecodeXML(append([]byte{0xef, 0xbb, 0xbf}, same...), &got, false, true, false, root); err != nil || !reflect.DeepEqual(&got, book()) {
		t.Fatalf("%+v %v", got, err)
	}
	reject := map[string]string{
		"doctype":   `<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>` + wire,
		"entity":    strings.Replace(wire, "<Title>T", "<Title>&e;", 1),
		"root":      strings.ReplaceAll(wire, "b:Book", "b:Other"),
		"namespace": strings.Replace(wire, "http://example.com/books", "http://example.com/other", 1),
		"missing":   strings.Replace(wire, "<Title>T</Title>", "", 1),
		"duplicate": strings.Replace(wire, "<Title>T</Title>", "<Title>T</Title><Title>T</Title>", 1),
		"unknown":   strings.Replace(wire, "<Title>", "<other/><Title>", 1),
		"attribute": strings.Replace(wire, `id="7"`, `id="x"`, 1),
		"trailing":  wire + wire,
		"unclosed":  strings.TrimSuffix(wire, "</b:Book>"),
		"depth":     strings.Repeat("<a>", 5000) + strings.Repeat("</a>", 5000),
		"empty":     "",
		"base64":    strings.Replace(wire, "AP8=", "%%", 1),
		"text":      strings.Replace(wire, "<Title>", "loose<Title>", 1),
	}
	for name, document := range reject {
		var target models.Book
		if err := models.DecodeXML([]byte(document), &target, false, true, false, root); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	bad := book()
	bad.Title = "a" + string(rune(0)) + "b"
	if _, err := models.EncodeXML(bad, root); err == nil {
		t.Error("NUL accepted")
	}
	bad = book()
	bad.Counts = map[string]int32{"a b": 1}
	if _, err := models.EncodeXML(bad, root); err == nil {
		t.Error("invalid element name accepted")
	}
}
