package client_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"example.com/shop/client"
	"example.com/shop/models"
)

func ok[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

type principalKey struct{}

func principal(ctx context.Context) string {
	if value, found := ctx.Value(principalKey{}).(string); found {
		return value
	}
	return "anonymous"
}

func pets(from, to int64) []*models.Pet {
	var out []*models.Pet
	for id := from; id <= to; id++ {
		out = append(out, &models.Pet{Id: id, Name: "p"})
	}
	return out
}

func collect[T any](t *testing.T, items func(yield func(T, error) bool)) []T {
	t.Helper()
	var out []T
	items(func(item T, err error) bool {
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, item)
		return true
	})
	return out
}

func ids(pets []*models.Pet) []int64 {
	var out []int64
	for _, pet := range pets {
		out = append(out, pet.Id)
	}
	return out
}

func exercise(t *testing.T, base string) {
	ctx := context.Background()
	api := client.NewClient(base)

	t.Run("parameters", func(t *testing.T) {
		csv, list := []string{"a", "b"}, []string{"x", "y z"}
		got := ok(api.ShopParams(ctx, client.ShopParamsRequest{
			PathIds: []int32{1, 2}, QueryTags: []string{"t1", "t2"}, QueryCsv: &csv, HeaderList: &list,
			CookieSession: "s=1", QueryFilter: &models.Filter{Species: "cat"},
		}))
		want := &models.ParamsResponse{Ids: []int32{1, 2}, Tags: []string{"t1", "t2"}, Csv: csv, List: list, Session: "s=1", Species: "cat"}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("got %+v want %+v", got, want)
		}
	})

	t.Run("responses", func(t *testing.T) {
		created := ok(api.ShopCreate(ctx, client.ShopCreateRequest{Body: &models.Pet{Id: 7, Name: "Milo"}}))
		if created.StatusCode != 201 || created.HeaderLocation != "/pets/7" || created.HeaderCount == nil || *created.HeaderCount != 3 || created.Body.Id != 7 {
			t.Fatalf("201: %+v", created)
		}
		zero := ok(api.ShopCreate(ctx, client.ShopCreateRequest{Body: &models.Pet{Id: 0, Name: "Zero"}}))
		if zero.StatusCode != 200 || zero.Body.Name != "Zero" || zero.HeaderCount != nil {
			t.Fatalf("200: %+v", zero)
		}
		_, err := api.ShopCreate(ctx, client.ShopCreateRequest{Body: &models.Pet{Id: 1, Name: "dup"}})
		var conflict *client.ShopCreate409Error
		if !errors.As(err, &conflict) || conflict.Body.Reason != "taken" {
			t.Fatalf("409: %v", err)
		}
		gone := ok(api.ShopRemove(ctx, client.ShopRemoveRequest{PathId: 2}))
		queued := ok(api.ShopRemove(ctx, client.ShopRemoveRequest{PathId: 3}))
		if gone.StatusCode != 204 || queued.StatusCode != 202 || queued.HeaderJob != "job-3" {
			t.Fatalf("remove: %+v %+v", gone, queued)
		}
	})

	t.Run("bodies", func(t *testing.T) {
		if text := ok(api.ShopEchoText(ctx, client.ShopEchoTextRequest{Body: "héllo"})); text != "echo:héllo" {
			t.Fatalf("text %q", text)
		}
		if number := ok(api.ShopNumber(ctx, client.ShopNumberRequest{})); number != 42 {
			t.Fatalf("number %d", number)
		}
		if data := ok(api.ShopEchoBytes(ctx, client.ShopEchoBytesRequest{Body: []byte{1, 2, 3}})); !reflect.DeepEqual(data, []byte{3, 2, 1}) {
			t.Fatalf("bytes %v", data)
		}
		receipt := ok(api.ShopPutFile(ctx, client.ShopPutFileRequest{Body: &client.File{Filename: "a.txt", ContentType: "text/plain", Contents: []byte("hello")}}))
		if receipt.Name != "a.txt" || receipt.Type != "text/plain" || receipt.Size != 5 {
			t.Fatalf("put file %+v", receipt)
		}
		file := ok(api.ShopGetFile(ctx, client.ShopGetFileRequest{}))
		if file.Filename != "report.csv" || file.ContentType != "text/csv" || string(file.Contents) != "a,b" {
			t.Fatalf("get file %+v", file)
		}
		upload := ok(api.ShopUpload(ctx, client.ShopUploadRequest{Body: &client.ShopUploadForm{
			Photo: &client.File{Filename: "p.png", ContentType: "image/png", Contents: []byte("PNG!")},
			Pet:   &models.Pet{Id: 5, Name: "Rex"}, Count: 2, Tags: []string{"a", "b"},
		}}))
		if upload.Name != "p.png" || upload.Size != 4 || upload.Pet.Name != "Rex" || upload.Count != 2 || !reflect.DeepEqual(upload.Tags, []string{"a", "b"}) {
			t.Fatalf("upload %+v", upload)
		}
		bundle := ok(api.ShopBundle(ctx, client.ShopBundleRequest{}))
		if bundle.Caption != "sunset" || bundle.Photo.Filename != "s.jpg" || string(bundle.Photo.Contents) != "JPG" {
			t.Fatalf("bundle %+v", bundle)
		}
	})

	t.Run("content-type variants and tuple multipart", func(t *testing.T) {
		data := ok(api.ShopEither(ctx, client.ShopEitherRequest{QueryKind: "bytes"}))
		pet := ok(api.ShopEither(ctx, client.ShopEitherRequest{QueryKind: "pet"}))
		note := ok(api.ShopEither(ctx, client.ShopEitherRequest{QueryKind: "note"}))
		if string(data.Body200OctetStream) != "raw" || data.Body200JSON != nil || pet.Body200JSON == nil || pet.Body200JSON.Name != "Milo" ||
			note.Body200Plain == nil || *note.Body200Plain != "hello" || note.Body200JSON != nil {
			t.Fatalf("either: %+v %+v %+v", data, pet, note)
		}
		pair := ok(api.ShopPair(ctx, client.ShopPairRequest{Body: &client.ShopPairForm{
			Item1: "cap", Item2: &client.File{Filename: "f.bin", Contents: []byte{9}}, Item3: &models.Pet{Id: 3, Name: "Tup"},
		}}))
		if pair.Item1 != "CAP" || pair.Item2.Filename != "f.bin" || len(pair.Item2.Contents) != 1 || pair.Item3.Name != "Tup" {
			t.Fatalf("pair %+v", pair)
		}
	})

	t.Run("server-sent events", func(t *testing.T) {
		reconnecting := client.NewClient(base)
		reconnecting.SSEReconnect = &client.SSEReconnect{InitialDelay: 5 * time.Millisecond}
		fail := int32(1)
		stream := ok(reconnecting.ShopFeed(ctx, client.ShopFeedRequest{QueryFail: &fail}))
		events := collect(t, stream.All())
		if len(events) != 3 || events[0].Pet == nil || events[0].Pet.Name != "Milo" || events[1].Note == nil || *events[1].Note != "hi\nthere" || !events[2].Message || events[1].ID != "2" {
			t.Fatalf("feed %+v", events)
		}
		dropped := ok(api.ShopFeed(ctx, client.ShopFeedRequest{QueryFail: &fail}))
		if got := collect(t, dropped.All()); len(got) != 2 {
			t.Fatalf("without reconnection the stream ends when dropped: %+v", got)
		}
		raw := collect(t, ok(api.ShopRawSse(ctx, client.ShopRawSseRequest{})).All())
		if len(raw) != 1 || raw[0].Event != "update" || raw[0].Data != "a\nb" || raw[0].ID != "7" || raw[0].Retry != 1500 {
			t.Fatalf("raw sse %+v", raw)
		}
	})

	t.Run("JSON lines and raw streams", func(t *testing.T) {
		names := ok(api.ShopIngest(ctx, client.ShopIngestRequest{Body: func(yield func(*models.Pet) bool) {
			for _, name := range []string{"a", "b", "c"} {
				if !yield(&models.Pet{Id: 1, Name: name}) {
					return
				}
			}
		}}))
		if !reflect.DeepEqual(names.Names, []string{"a", "b", "c"}) {
			t.Fatalf("ingest %+v", names)
		}
		exported := collect(t, ok(api.ShopExport(ctx, client.ShopExportRequest{})).All())
		if !reflect.DeepEqual(ids(exported), []int64{1, 2, 3}) {
			t.Fatalf("export %+v", exported)
		}
		body := ok(api.ShopUpper(ctx, client.ShopUpperRequest{Body: strings.NewReader("shout")}))
		defer body.Close()
		if text := string(ok(io.ReadAll(body))); text != "SHOUT" {
			t.Fatalf("upper %q", text)
		}
	})

	t.Run("pagination", func(t *testing.T) {
		if got := ids(collect(t, api.ShopListByLinkItems(ctx, client.ShopListByLinkRequest{}))); !reflect.DeepEqual(got, []int64{1, 2, 3}) {
			t.Fatalf("links %v", got)
		}
		if got := ids(collect(t, api.ShopListByTokenItems(ctx, client.ShopListByTokenRequest{}))); !reflect.DeepEqual(got, []int64{1, 2}) {
			t.Fatalf("tokens %v", got)
		}
		limit := int32(2)
		if got := ids(collect(t, api.ShopListByOffsetItems(ctx, client.ShopListByOffsetRequest{QueryLimit: &limit}))); !reflect.DeepEqual(got, []int64{1, 2, 3, 4, 5}) {
			t.Fatalf("offset %v", got)
		}
		pages := collect(t, api.ShopListByLinkPages(ctx, client.ShopListByLinkRequest{}))
		if len(pages) != 2 {
			t.Fatalf("link pages %d", len(pages))
		}
	})

	t.Run("authentication", func(t *testing.T) {
		if _, err := api.SecureSecret(ctx, client.SecureSecretRequest{}); err == nil || !strings.Contains(err.Error(), "no credentials") {
			t.Fatalf("missing credentials: %v", err)
		}
		if got := ok(api.SecureOpen(ctx, client.SecureOpenRequest{})); got.Message != "anonymous" {
			t.Fatalf("open %+v", got)
		}
		if got := ok(api.SecureOptional(ctx, client.SecureOptionalRequest{})); got.Message != "anonymous" {
			t.Fatalf("optional %+v", got)
		}
		bearer := client.NewClient(base)
		bearer.BearerAuth = client.StaticToken("good")
		if got := ok(bearer.SecureSecret(ctx, client.SecureSecretRequest{})); got.Message != "bearer:good" {
			t.Fatalf("secret %+v", got)
		}
		if got := ok(bearer.SecureOptional(ctx, client.SecureOptionalRequest{})); got.Message != "bearer:good" {
			t.Fatalf("optional with token %+v", got)
		}
		bad := client.NewClient(base)
		bad.BearerAuth = client.StaticToken("bad")
		_, err := bad.SecureSecret(ctx, client.SecureSecretRequest{})
		var httpErr *client.HTTPError
		if !errors.As(err, &httpErr) || httpErr.StatusCode != 401 || httpErr.Header.Get("WWW-Authenticate") != "Bearer" {
			t.Fatalf("bad token: %v", err)
		}
		if _, err := bad.SecureOptional(ctx, client.SecureOptionalRequest{}); !errors.As(err, &httpErr) || httpErr.StatusCode != 401 {
			t.Fatalf("a sent token must verify: %v", err)
		}
		forbidden := client.NewClient(base)
		forbidden.BearerAuth = client.StaticToken("forbidden")
		if _, err := forbidden.SecureSecret(ctx, client.SecureSecretRequest{}); !errors.As(err, &httpErr) || httpErr.StatusCode != 403 {
			t.Fatalf("forbidden: %v", err)
		}
		var refreshed atomic.Int32
		refreshing := client.NewClient(base)
		refreshing.BearerAuth = func(context.Context) (string, error) {
			if refreshed.Load() > 0 {
				return "good", nil
			}
			return "stale", nil
		}
		refreshing.OnUnauthorized = func(_ context.Context, resp *http.Response) (bool, error) {
			refreshed.Add(1)
			return true, nil
		}
		if got := ok(refreshing.SecureEcho(ctx, client.SecureEchoRequest{Body: &models.Pet{Id: 9, Name: "again"}})); got.Name != "again" || refreshed.Load() != 1 {
			t.Fatalf("refresh %+v %d", got, refreshed.Load())
		}
		partner := client.NewClient(base)
		partner.PartnerKey = client.StaticToken("partner")
		if got := ok(partner.SecureEither(ctx, client.SecureEitherRequest{})); got.Message != "partner" {
			t.Fatalf("either %+v", got)
		}
		if _, err := partner.SecureBoth(ctx, client.SecureBothRequest{}); err == nil {
			t.Fatal("both needs both schemes")
		}
		partner.BearerAuth = client.StaticToken("good")
		if got := ok(partner.SecureBoth(ctx, client.SecureBothRequest{})); got.Message != "partner" {
			t.Fatalf("both %+v", got)
		}
		basic := client.NewClient(base)
		basic.BasicAuth = client.StaticBasic("u", "p")
		if got := ok(basic.SecureBasic(ctx, client.SecureBasicRequest{})); got.Message != "basic:u" {
			t.Fatalf("basic %+v", got)
		}
		query := client.NewClient(base)
		query.QueryKey = client.StaticToken("q")
		if got := ok(query.SecureQuery(ctx, client.SecureQueryRequest{})); got.Message != "query" {
			t.Fatalf("query %+v", got)
		}
		signed := client.NewClient(base)
		signed.CustomAuth = func(req *http.Request, scheme string) error {
			req.Header.Set("X-Signature", "sig:"+scheme)
			return nil
		}
		if got := ok(signed.SecureSigned(ctx, client.SecureSignedRequest{})); got.Message != "signed" {
			t.Fatalf("signed %+v", got)
		}
	})
}
