package client_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"example.com/shop/models"
	server "__SERVER_MODULE__"
)

type __NAME__Service struct{}

func (__NAME__Service) ShopParams(_ context.Context, r server.ShopParamsRequest) (*models.ParamsResponse, error) {
	out := &models.ParamsResponse{Ids: r.PathIds, Tags: r.QueryTags, Session: r.CookieSession, Species: r.QueryFilter.Species}
	if r.QueryCsv != nil {
		out.Csv = *r.QueryCsv
	}
	if r.HeaderList != nil {
		out.List = *r.HeaderList
	}
	return out, nil
}

func (__NAME__Service) ShopCreate(_ context.Context, r server.ShopCreateRequest) (*server.ShopCreateResponse, error) {
	if r.Body.Name == "dup" {
		return nil, &server.ShopCreate409Error{Body: &models.Conflict{Reason: "taken"}}
	}
	if r.Body.Id == 0 {
		return &server.ShopCreateResponse{StatusCode: 200, Body: r.Body}, nil
	}
	count := int32(3)
	return &server.ShopCreateResponse{HeaderLocation: fmt.Sprintf("/pets/%d", r.Body.Id), HeaderCount: &count, Body: r.Body}, nil
}

func (__NAME__Service) ShopRemove(_ context.Context, r server.ShopRemoveRequest) (*server.ShopRemoveResponse, error) {
	if r.PathId%2 == 0 {
		return &server.ShopRemoveResponse{StatusCode: 204}, nil
	}
	return &server.ShopRemoveResponse{StatusCode: 202, HeaderJob: fmt.Sprintf("job-%d", r.PathId)}, nil
}

func (__NAME__Service) ShopEchoText(_ context.Context, r server.ShopEchoTextRequest) (string, error) {
	return "echo:" + r.Body, nil
}

func (__NAME__Service) ShopNumber(context.Context, server.ShopNumberRequest) (int32, error) { return 42, nil }

func (__NAME__Service) ShopEchoBytes(_ context.Context, r server.ShopEchoBytesRequest) ([]byte, error) {
	out := make([]byte, len(r.Body))
	for i, b := range r.Body {
		out[len(out)-1-i] = b
	}
	return out, nil
}

func (__NAME__Service) ShopPutFile(_ context.Context, r server.ShopPutFileRequest) (*models.PutFileResponse, error) {
	return &models.PutFileResponse{Name: r.Body.Filename, Type: r.Body.ContentType, Size: int32(len(r.Body.Contents))}, nil
}

func (__NAME__Service) ShopGetFile(context.Context, server.ShopGetFileRequest) (*server.File, error) {
	return &server.File{Filename: "report.csv", ContentType: "text/csv", Contents: []byte("a,b")}, nil
}

func (__NAME__Service) ShopUpload(_ context.Context, r server.ShopUploadRequest) (*models.UploadResponse, error) {
	form := r.Body
	return &models.UploadResponse{Name: form.Photo.Filename, Size: int32(len(form.Photo.Contents)), Pet: form.Pet, Count: form.Count, Tags: form.Tags}, nil
}

func (__NAME__Service) ShopBundle(context.Context, server.ShopBundleRequest) (*server.ShopBundleResponseForm, error) {
	return &server.ShopBundleResponseForm{Caption: "sunset", Photo: &server.File{Filename: "s.jpg", ContentType: "image/jpeg", Contents: []byte("JPG")}}, nil
}

func (__NAME__Service) ShopFeed(ctx context.Context, r server.ShopFeedRequest) (func(yield func(server.ShopFeedEvent, error) bool), error) {
	return func(yield func(server.ShopFeedEvent, error) bool) {
		if server.LastEventID(ctx) == "" {
			if !yield(server.ShopFeedEvent{ID: "1", Pet: &models.Pet{Id: 1, Name: "Milo"}}, nil) {
				return
			}
			note := "hi\nthere"
			if !yield(server.ShopFeedEvent{ID: "2", Retry: 5, Note: &note}, nil) {
				return
			}
			if r.QueryFail != nil && *r.QueryFail == 1 {
				return // drop the connection before the terminal event
			}
		}
		yield(server.ShopFeedEvent{Message: true}, nil)
	}, nil
}

func (__NAME__Service) ShopEither(_ context.Context, r server.ShopEitherRequest) (*server.ShopEitherResponse, error) {
	switch r.QueryKind {
	case "bytes":
		return &server.ShopEitherResponse{Body200OctetStream: []byte("raw")}, nil
	case "note":
		note := "hello"
		return &server.ShopEitherResponse{Body200Plain: &note}, nil
	}
	return &server.ShopEitherResponse{Body200JSON: &models.Pet{Id: 1, Name: "Milo"}}, nil
}

func (__NAME__Service) ShopPair(_ context.Context, r server.ShopPairRequest) (*server.ShopPairResponseForm, error) {
	return &server.ShopPairResponseForm{Item1: strings.ToUpper(r.Body.Item1), Item2: r.Body.Item2, Item3: r.Body.Item3}, nil
}

func (__NAME__Service) ShopRawSse(context.Context, server.ShopRawSseRequest) (func(yield func(server.SSEMessage, error) bool), error) {
	return func(yield func(server.SSEMessage, error) bool) {
		yield(server.SSEMessage{Event: "update", Data: "a\nb", ID: "7", Retry: 1500}, nil)
	}, nil
}

func (__NAME__Service) ShopIngest(_ context.Context, r server.ShopIngestRequest) (*models.IngestResponse, error) {
	out := &models.IngestResponse{Names: []string{}}
	var failure error
	r.Body(func(pet *models.Pet, err error) bool {
		if err != nil {
			failure = err
			return false
		}
		out.Names = append(out.Names, pet.Name)
		return true
	})
	return out, failure
}

func (__NAME__Service) ShopExport(context.Context, server.ShopExportRequest) (func(yield func(*models.Pet, error) bool), error) {
	return func(yield func(*models.Pet, error) bool) {
		for id := int64(1); id <= 3; id++ {
			if !yield(&models.Pet{Id: id, Name: "p"}, nil) {
				return
			}
		}
	}, nil
}

func (__NAME__Service) ShopUpper(_ context.Context, r server.ShopUpperRequest) (io.Reader, error) {
	data, err := io.ReadAll(r.Body)
	return strings.NewReader(strings.ToUpper(string(data))), err
}

func (__NAME__Service) ShopListByLink(_ context.Context, r server.ShopListByLinkRequest) (*models.LinkPage, error) {
	if r.QueryPage == nil {
		next := "/shop/links?page=2"
		return &models.LinkPage{Items: pets(1, 2), Next: &next}, nil
	}
	return &models.LinkPage{Items: pets(3, 3)}, nil
}

func (__NAME__Service) ShopListByToken(_ context.Context, r server.ShopListByTokenRequest) (*models.TokenPage, error) {
	if r.QueryToken == nil {
		token := "t2"
		return &models.TokenPage{Items: pets(1, 1), NextToken: &token}, nil
	}
	return &models.TokenPage{Items: pets(2, 2)}, nil
}

func (__NAME__Service) ShopListByOffset(_ context.Context, r server.ShopListByOffsetRequest) (*models.ItemsPage, error) {
	all := pets(1, 5)
	offset, limit := 0, 2
	if r.QueryOffset != nil {
		offset = int(*r.QueryOffset)
	}
	if r.QueryLimit != nil {
		limit = int(*r.QueryLimit)
	}
	end := min(offset+limit, len(all))
	if offset > len(all) {
		offset = len(all)
	}
	return &models.ItemsPage{Items: all[offset:end]}, nil
}

func (__NAME__Service) SecureSecret(ctx context.Context, _ server.SecureSecretRequest) (*models.SecretResponse, error) {
	return &models.SecretResponse{Message: principal(ctx)}, nil
}
func (__NAME__Service) SecureOpen(ctx context.Context, _ server.SecureOpenRequest) (*models.OpenResponse, error) {
	return &models.OpenResponse{Message: principal(ctx)}, nil
}
func (__NAME__Service) SecureOptional(ctx context.Context, _ server.SecureOptionalRequest) (*models.OptionalResponse, error) {
	return &models.OptionalResponse{Message: principal(ctx)}, nil
}
func (__NAME__Service) SecureEither(ctx context.Context, _ server.SecureEitherRequest) (*models.EitherResponse, error) {
	return &models.EitherResponse{Message: principal(ctx)}, nil
}
func (__NAME__Service) SecureBoth(ctx context.Context, _ server.SecureBothRequest) (*models.BothResponse, error) {
	return &models.BothResponse{Message: principal(ctx)}, nil
}
func (__NAME__Service) SecureBasic(ctx context.Context, _ server.SecureBasicRequest) (*models.BasicResponse, error) {
	return &models.BasicResponse{Message: principal(ctx)}, nil
}
func (__NAME__Service) SecureQuery(ctx context.Context, _ server.SecureQueryRequest) (*models.QueryResponse, error) {
	return &models.QueryResponse{Message: principal(ctx)}, nil
}
func (__NAME__Service) SecureSigned(ctx context.Context, _ server.SecureSignedRequest) (*models.SignedResponse, error) {
	return &models.SignedResponse{Message: principal(ctx)}, nil
}
func (__NAME__Service) SecureEcho(_ context.Context, r server.SecureEchoRequest) (*models.Pet, error) {
	return r.Body, nil
}

func __NAME__Handler() http.Handler {
	with := func(r *http.Request, value string) context.Context { return context.WithValue(r.Context(), principalKey{}, value) }
	return server.NewHandler(__NAME__Service{},
		server.WithBearerAuth(func(r *http.Request, token string) (context.Context, error) {
			switch token {
			case "good":
				return with(r, "bearer:good"), nil
			case "forbidden":
				return nil, &server.HTTPError{StatusCode: 403}
			}
			return nil, errors.New("bad token")
		}),
		server.WithPartnerKey(func(r *http.Request, key string) (context.Context, error) {
			if key != "partner" {
				return nil, errors.New("bad key")
			}
			return with(r, "partner"), nil
		}),
		server.WithBasicAuth(func(r *http.Request, username, password string) (context.Context, error) {
			if username != "u" || password != "p" {
				return nil, errors.New("bad basic")
			}
			return with(r, "basic:"+username), nil
		}),
		server.WithQueryKey(func(r *http.Request, key string) (context.Context, error) {
			if key != "q" {
				return nil, errors.New("bad query key")
			}
			return with(r, "query"), nil
		}),
		server.WithSignatureAuth(func(r *http.Request) (context.Context, error) {
			if r.Header.Get("X-Signature") != "sig:SignatureAuth" {
				return nil, errors.New("bad signature")
			}
			return with(r, "signed"), nil
		}),
	)
}

func Test__NAME__(t *testing.T) {
	httpServer := httptest.NewServer(__NAME__Handler())
	defer httpServer.Close()
	exercise(t, httpServer.URL)
}
