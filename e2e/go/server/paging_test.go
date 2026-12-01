package server_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	pagingclient "example.com/e2e/paging/client"
	paginggin "example.com/e2e/paging/gin"
	pagingmodels "example.com/e2e/paging/models"
	pagingnethttp "example.com/e2e/paging/nethttp"
)

// pagingBase is the running server's URL, for absolute next links.
var pagingBase string

func pets(ids ...int32) []*pagingmodels.Pet {
	out := make([]*pagingmodels.Pet, len(ids))
	for i, id := range ids {
		out[i] = &pagingmodels.Pet{Id: id, Name: "pet"}
	}
	return out
}

func window(offset, limit int) []*pagingmodels.Pet {
	all := pets(1, 2, 3, 4, 5)
	start, end := min(offset, len(all)), min(offset+limit, len(all))
	return all[start:end]
}

func listByLink(page *int32) *pagingmodels.LinkPage {
	link := func(url string) *pagingmodels.Links { return &pagingmodels.Links{Next: &url} }
	switch {
	case page == nil:
		return &pagingmodels.LinkPage{Items: pets(1, 2), Links: link("/pets/links?page=2")}
	case *page == 2:
		return &pagingmodels.LinkPage{Items: pets(3), Links: link(pagingBase + "/pets/links?page=3")}
	}
	return &pagingmodels.LinkPage{Items: pets(4)}
}

func listByToken(token *string) *pagingmodels.TokenPage {
	next := func(value string) *string { return &value }
	switch {
	case token == nil:
		return &pagingmodels.TokenPage{Items: pets(1), NextToken: next("t2")}
	case *token == "loop":
		return &pagingmodels.TokenPage{Items: pets(9), NextToken: next("loop")}
	}
	return &pagingmodels.TokenPage{Items: pets(2)}
}

func value(v *int32, fallback int) int {
	if v == nil {
		return fallback
	}
	return int(*v)
}

type pagingNethttp struct{}

func (pagingNethttp) PetsListByLink(_ context.Context, r pagingnethttp.PetsListByLinkRequest) (*pagingmodels.LinkPage, error) {
	return listByLink(r.QueryPage), nil
}
func (pagingNethttp) PetsListByToken(_ context.Context, r pagingnethttp.PetsListByTokenRequest) (*pagingmodels.TokenPage, error) {
	return listByToken(r.QueryToken), nil
}
func (pagingNethttp) PetsListByOffset(_ context.Context, r pagingnethttp.PetsListByOffsetRequest) (*pagingmodels.ItemsPage, error) {
	return &pagingmodels.ItemsPage{Items: window(value(r.QueryOffset, 0), value(r.QueryLimit, 2))}, nil
}
func (pagingNethttp) PetsListByIndex(_ context.Context, r pagingnethttp.PetsListByIndexRequest) (*pagingmodels.ItemsPage, error) {
	return &pagingmodels.ItemsPage{Items: window(value(r.QueryPage, 0)*2, 2)}, nil
}

type pagingGin struct{}

func (pagingGin) PetsListByLink(_ context.Context, r paginggin.PetsListByLinkRequest) (*pagingmodels.LinkPage, error) {
	return listByLink(r.QueryPage), nil
}
func (pagingGin) PetsListByToken(_ context.Context, r paginggin.PetsListByTokenRequest) (*pagingmodels.TokenPage, error) {
	return listByToken(r.QueryToken), nil
}
func (pagingGin) PetsListByOffset(_ context.Context, r paginggin.PetsListByOffsetRequest) (*pagingmodels.ItemsPage, error) {
	return &pagingmodels.ItemsPage{Items: window(value(r.QueryOffset, 0), value(r.QueryLimit, 2))}, nil
}
func (pagingGin) PetsListByIndex(_ context.Context, r paginggin.PetsListByIndexRequest) (*pagingmodels.ItemsPage, error) {
	return &pagingmodels.ItemsPage{Items: window(value(r.QueryPage, 0)*2, 2)}, nil
}

func ids(items func(yield func(*pagingmodels.Pet, error) bool)) ([]int32, error) {
	var out []int32
	var failure error
	items(func(pet *pagingmodels.Pet, err error) bool {
		if err != nil {
			failure = err
			return false
		}
		out = append(out, pet.Id)
		return true
	})
	return out, failure
}

func TestPaging(t *testing.T) {
	for _, transport := range []struct {
		name    string
		handler http.Handler
	}{
		{"nethttp", pagingnethttp.NewHandler(pagingNethttp{})},
		{"gin", paginggin.NewHandler(pagingGin{})},
	} {
		t.Run(transport.name, func(t *testing.T) {
			server := httptest.NewServer(transport.handler)
			defer server.Close()
			pagingBase = server.URL
			api := pagingclient.NewClient(server.URL)
			ctx := t.Context()
			check := func(name string, items func(yield func(*pagingmodels.Pet, error) bool), want []int32) {
				got, err := ids(items)
				if err != nil || !reflect.DeepEqual(got, want) {
					t.Errorf("%s: got %v, %v; want %v", name, got, err, want)
				}
			}
			check("links", api.PetsListByLinkItems(ctx, pagingclient.PetsListByLinkRequest{}), []int32{1, 2, 3, 4})
			check("tokens", api.PetsListByTokenItems(ctx, pagingclient.PetsListByTokenRequest{}), []int32{1, 2})
			limit := int32(2)
			check("offset", api.PetsListByOffsetItems(ctx, pagingclient.PetsListByOffsetRequest{QueryLimit: &limit}), []int32{1, 2, 3, 4, 5})
			check("index", api.PetsListByIndexItems(ctx, pagingclient.PetsListByIndexRequest{}), []int32{1, 2, 3, 4, 5})
			loop := "loop"
			got, err := ids(api.PetsListByTokenItems(ctx, pagingclient.PetsListByTokenRequest{QueryToken: &loop}))
			if err == nil || !strings.Contains(err.Error(), "twice") || !reflect.DeepEqual(got, []int32{9, 9}) {
				t.Errorf("repeated token: %v, %v", got, err)
			}
		})
	}
}
