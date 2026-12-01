package server_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	secureclient "example.com/e2e/secure/client"
	securegin "example.com/e2e/secure/gin"
	securemodels "example.com/e2e/secure/models"
	securenethttp "example.com/e2e/secure/nethttp"
)

const downloadText = "hello download"

type secureCtxKey string

// grant records an authenticated scheme in the request context; who reads them back in scheme order.
func grant(ctx context.Context, scheme, subject string) context.Context {
	return context.WithValue(ctx, secureCtxKey(scheme), subject)
}

func who(ctx context.Context) string {
	var parts []string
	for _, scheme := range []string{"bearer", "partner", "basic", "query"} {
		if subject, ok := ctx.Value(secureCtxKey(scheme)).(string); ok {
			parts = append(parts, scheme+"="+subject)
		}
	}
	if len(parts) == 0 {
		return "anonymous"
	}
	return strings.Join(parts, ",")
}

// Credentials: "alice-token" and "fresh" are valid bearer tokens, "forbidden" is a known token without access.
func verifyBearer(ctx context.Context, token string) (context.Context, error) {
	switch token {
	case "alice-token":
		return grant(ctx, "bearer", "alice"), nil
	case "fresh":
		return grant(ctx, "bearer", "fresh"), nil
	case "forbidden":
		return nil, &securenethttp.HTTPError{StatusCode: http.StatusForbidden}
	}
	return nil, errors.New("bad token")
}

func verifyPartner(ctx context.Context, key string) (context.Context, error) {
	if key == "partner-key" {
		return grant(ctx, "partner", "acme"), nil
	}
	return nil, errors.New("bad key")
}

func verifyBasic(ctx context.Context, username, password string) (context.Context, error) {
	if username == "bob" && password == "s3cret" {
		return grant(ctx, "basic", "bob"), nil
	}
	return nil, errors.New("bad credentials")
}

func verifyQuery(ctx context.Context, key string) (context.Context, error) {
	if key == "query-key" {
		return grant(ctx, "query", "qk"), nil
	}
	return nil, errors.New("bad key")
}

// echo answers one text message with "<user>/<room>:<text>".
func echo(ctx context.Context, room string, conn *websocket.Conn) error {
	kind, data, err := conn.Read(ctx)
	if err != nil {
		return err
	}
	return conn.Write(ctx, kind, []byte(who(ctx)+"/"+room+":"+string(data)))
}

type secureNethttpService struct{}

func secureNethttpOptions() []securenethttp.Option {
	return []securenethttp.Option{
		securenethttp.WithBearerAuth(func(r *http.Request, token string) (context.Context, error) {
			return verifyBearer(r.Context(), token)
		}),
		securenethttp.WithPartnerKey(func(r *http.Request, key string) (context.Context, error) {
			return verifyPartner(r.Context(), key)
		}),
		securenethttp.WithBasicAuth(func(r *http.Request, username, password string) (context.Context, error) {
			return verifyBasic(r.Context(), username, password)
		}),
		securenethttp.WithQueryKey(func(r *http.Request, key string) (context.Context, error) {
			return verifyQuery(r.Context(), key)
		}),
	}
}

func (secureNethttpService) greet(ctx context.Context) (*securemodels.Greeting, error) {
	return &securemodels.Greeting{Message: who(ctx)}, nil
}

func (s secureNethttpService) SecureSecret(ctx context.Context, _ securenethttp.SecureSecretRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureNethttpService) SecureOpen(ctx context.Context, _ securenethttp.SecureOpenRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureNethttpService) SecureOptional(ctx context.Context, _ securenethttp.SecureOptionalRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureNethttpService) SecureEither(ctx context.Context, _ securenethttp.SecureEitherRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureNethttpService) SecureBoth(ctx context.Context, _ securenethttp.SecureBothRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureNethttpService) SecureBasic(ctx context.Context, _ securenethttp.SecureBasicRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureNethttpService) SecureQueryKey(ctx context.Context, _ securenethttp.SecureQueryKeyRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (secureNethttpService) SecureGoConnect(ctx context.Context, r securenethttp.SecureGoConnectRequest, conn *websocket.Conn) error {
	return echo(ctx, r.PathRoom, conn)
}

func (secureNethttpService) UploadsForm(_ context.Context, r securenethttp.UploadsFormRequest) (*securemodels.UploadReceipt, error) {
	form := r.Body
	return &securemodels.UploadReceipt{
		Caption:     form.Caption,
		MetaText:    form.Meta.Text,
		Filename:    &form.Doc.Filename,
		ContentType: &form.Doc.ContentType,
		Text:        string(form.Doc.Contents),
		Tags:        form.Tags,
	}, nil
}

func (secureNethttpService) UploadsPutFile(_ context.Context, r securenethttp.UploadsPutFileRequest) (*securemodels.FileReceipt, error) {
	return &securemodels.FileReceipt{Filename: &r.Body.Filename, ContentType: &r.Body.ContentType, Text: string(r.Body.Contents)}, nil
}

func (secureNethttpService) UploadsGetFile(context.Context, securenethttp.UploadsGetFileRequest) (*securenethttp.File, error) {
	return &securenethttp.File{Filename: "hello.txt", ContentType: "text/plain", Contents: []byte(downloadText)}, nil
}

func (secureNethttpService) UploadsBundle(context.Context, securenethttp.UploadsBundleRequest) (*securenethttp.UploadsBundleResponseForm, error) {
	return &securenethttp.UploadsBundleResponseForm{
		Title: "bundle",
		Note:  &securemodels.Message{Text: "note"},
		File:  &securenethttp.File{Filename: "b.bin", ContentType: "application/octet-stream", Contents: []byte{0, 1, 2, 255}},
	}, nil
}

type secureGinService struct{}

func secureGinOptions() []securegin.Option {
	return []securegin.Option{
		securegin.WithBearerAuth(func(r *http.Request, token string) (context.Context, error) {
			return verifyBearer(r.Context(), token)
		}),
		securegin.WithPartnerKey(func(r *http.Request, key string) (context.Context, error) {
			return verifyPartner(r.Context(), key)
		}),
		securegin.WithBasicAuth(func(r *http.Request, username, password string) (context.Context, error) {
			return verifyBasic(r.Context(), username, password)
		}),
		securegin.WithQueryKey(func(r *http.Request, key string) (context.Context, error) {
			return verifyQuery(r.Context(), key)
		}),
	}
}

func (secureGinService) greet(ctx context.Context) (*securemodels.Greeting, error) {
	return &securemodels.Greeting{Message: who(ctx)}, nil
}

func (s secureGinService) SecureSecret(ctx context.Context, _ securegin.SecureSecretRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureGinService) SecureOpen(ctx context.Context, _ securegin.SecureOpenRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureGinService) SecureOptional(ctx context.Context, _ securegin.SecureOptionalRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureGinService) SecureEither(ctx context.Context, _ securegin.SecureEitherRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureGinService) SecureBoth(ctx context.Context, _ securegin.SecureBothRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureGinService) SecureBasic(ctx context.Context, _ securegin.SecureBasicRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (s secureGinService) SecureQueryKey(ctx context.Context, _ securegin.SecureQueryKeyRequest) (*securemodels.Greeting, error) {
	return s.greet(ctx)
}

func (secureGinService) SecureGoConnect(ctx context.Context, r securegin.SecureGoConnectRequest, conn *websocket.Conn) error {
	return echo(ctx, r.PathRoom, conn)
}

func (secureGinService) UploadsForm(_ context.Context, r securegin.UploadsFormRequest) (*securemodels.UploadReceipt, error) {
	form := r.Body
	return &securemodels.UploadReceipt{
		Caption:     form.Caption,
		MetaText:    form.Meta.Text,
		Filename:    &form.Doc.Filename,
		ContentType: &form.Doc.ContentType,
		Text:        string(form.Doc.Contents),
		Tags:        form.Tags,
	}, nil
}

func (secureGinService) UploadsPutFile(_ context.Context, r securegin.UploadsPutFileRequest) (*securemodels.FileReceipt, error) {
	return &securemodels.FileReceipt{Filename: &r.Body.Filename, ContentType: &r.Body.ContentType, Text: string(r.Body.Contents)}, nil
}

func (secureGinService) UploadsGetFile(context.Context, securegin.UploadsGetFileRequest) (*securegin.File, error) {
	return &securegin.File{Filename: "hello.txt", ContentType: "text/plain", Contents: []byte(downloadText)}, nil
}

func (secureGinService) UploadsBundle(context.Context, securegin.UploadsBundleRequest) (*securegin.UploadsBundleResponseForm, error) {
	return &securegin.UploadsBundleResponseForm{
		Title: "bundle",
		Note:  &securemodels.Message{Text: "note"},
		File:  &securegin.File{Filename: "b.bin", ContentType: "application/octet-stream", Contents: []byte{0, 1, 2, 255}},
	}, nil
}

func newSecureServer(t *testing.T, handler http.Handler) *httptest.Server {
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return server
}

// rawGet sends a GET with the given headers and returns the status and WWW-Authenticate challenges.
func rawGet(t *testing.T, url string, headers map[string]string) (int, []string) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode, resp.Header.Values("WWW-Authenticate")
}

func wantHTTPStatus(t *testing.T, err error, status int) {
	t.Helper()
	var httpErr *secureclient.HTTPError
	if !errors.As(err, &httpErr) || httpErr.StatusCode != status {
		t.Fatalf("want HTTP %d, got %v", status, err)
	}
}

func wantGreeting(t *testing.T, greeting *securemodels.Greeting, err error, message string) {
	t.Helper()
	if err != nil || greeting == nil || greeting.Message != message {
		t.Fatalf("want %q, got %+v %v", message, greeting, err)
	}
}

func secureTransports() []struct {
	name    string
	handler http.Handler
} {
	return []struct {
		name    string
		handler http.Handler
	}{
		{"nethttp", securenethttp.NewHandler(secureNethttpService{}, secureNethttpOptions()...)},
		{"gin", securegin.NewHandler(secureGinService{}, secureGinOptions()...)},
	}
}

func TestSecureAuth(t *testing.T) {
	for _, transport := range secureTransports() {
		t.Run(transport.name, func(t *testing.T) {
			server := newSecureServer(t, transport.handler)
			ctx := t.Context()
			bearer := map[string]string{"Authorization": "Bearer alice-token"}

			// Missing, malformed and rejected credentials answer 401 with a challenge; a verifier's own status wins.
			for _, c := range []struct {
				name    string
				path    string
				headers map[string]string
				status  int
				scheme  string
			}{
				{"missing", "/secure/secret", nil, 401, "Bearer"},
				{"wrong scheme", "/secure/secret", map[string]string{"Authorization": "Basic YTpi"}, 401, "Bearer"},
				{"bad token", "/secure/secret", map[string]string{"Authorization": "Bearer nope"}, 401, "Bearer"},
				{"forbidden", "/secure/secret", map[string]string{"Authorization": "Bearer forbidden"}, 403, ""},
				{"valid", "/secure/secret", bearer, 200, ""},
				{"public without credentials", "/secure/public", nil, 200, ""},
				{"basic missing", "/secure/basic", nil, 401, "Basic"},
				{"basic wrong password", "/secure/basic", map[string]string{"Authorization": "Basic Ym9iOm5vcGU="}, 401, "Basic"},
				{"query missing", "/secure/query", nil, 401, ""},
				{"query bad", "/secure/query?api_key=nope", nil, 401, ""},
				{"query valid", "/secure/query?api_key=query-key", nil, 200, ""},
				{"upload requires auth", "/uploads/file", nil, 401, "Bearer"},
			} {
				status, challenges := rawGet(t, server.URL+c.path, c.headers)
				if status != c.status {
					t.Errorf("%s: status %d, want %d", c.name, status, c.status)
				}
				if c.scheme != "" && (len(challenges) != 1 || challenges[0] != c.scheme) {
					t.Errorf("%s: WWW-Authenticate %v, want %q", c.name, challenges, c.scheme)
				}
				if status == 403 && len(challenges) != 0 {
					t.Errorf("%s: 403 carries a challenge %v", c.name, challenges)
				}
			}

			// Schemes the client signs with, through the generated client.
			api := secureclient.NewClient(server.URL)
			api.BearerAuth = secureclient.StaticToken("alice-token")
			greeting, err := api.SecureSecret(ctx, secureclient.SecureSecretRequest{})
			wantGreeting(t, greeting, err, "bearer=alice")
			greeting, err = api.SecureOpen(ctx, secureclient.SecureOpenRequest{})
			wantGreeting(t, greeting, err, "anonymous") // NoAuth: the server never verifies the token the client sent
			api.BearerAuth = secureclient.StaticToken("forbidden")
			_, err = api.SecureSecret(ctx, secureclient.SecureSecretRequest{})
			wantHTTPStatus(t, err, 403)
			api.BearerAuth = secureclient.StaticToken("nope")
			_, err = api.SecureSecret(ctx, secureclient.SecureSecretRequest{})
			wantHTTPStatus(t, err, 401)

			// A client without credentials for the operation fails before sending.
			bare := secureclient.NewClient(server.URL)
			if _, err = bare.SecureSecret(ctx, secureclient.SecureSecretRequest{}); err == nil || !strings.Contains(err.Error(), "no credentials") {
				t.Fatalf("bare client: %v", err)
			}

			basic := secureclient.NewClient(server.URL)
			basic.BasicAuth = secureclient.StaticBasic("bob", "s3cret")
			greeting, err = basic.SecureBasic(ctx, secureclient.SecureBasicRequest{})
			wantGreeting(t, greeting, err, "basic=bob")
			basic.BasicAuth = secureclient.StaticBasic("bob", "wrong")
			_, err = basic.SecureBasic(ctx, secureclient.SecureBasicRequest{})
			wantHTTPStatus(t, err, 401)

			query := secureclient.NewClient(server.URL)
			query.QueryKey = secureclient.StaticToken("query-key")
			greeting, err = query.SecureQueryKey(ctx, secureclient.SecureQueryKeyRequest{})
			wantGreeting(t, greeting, err, "query=qk")
			query.QueryKey = secureclient.StaticToken("nope")
			_, err = query.SecureQueryKey(ctx, secureclient.SecureQueryKeyRequest{})
			wantHTTPStatus(t, err, 401)
		})
	}
}

func TestSecureAuthSemantics(t *testing.T) {
	for _, transport := range secureTransports() {
		t.Run(transport.name, func(t *testing.T) {
			server := newSecureServer(t, transport.handler)
			ctx := t.Context()
			bearer := map[string]string{"Authorization": "Bearer alice-token"}
			partner := map[string]string{"X-Partner": "partner-key"}
			both := map[string]string{"Authorization": "Bearer alice-token", "X-Partner": "partner-key"}
			badBearerGoodPartner := map[string]string{"Authorization": "Bearer nope", "X-Partner": "partner-key"}

			for _, c := range []struct {
				name    string
				path    string
				headers map[string]string
				status  int
			}{
				// optional: anonymous is fine, but credentials that are sent must verify.
				{"optional anonymous", "/secure/optional", nil, 200},
				{"optional valid", "/secure/optional", bearer, 200},
				{"optional bad token", "/secure/optional", map[string]string{"Authorization": "Bearer nope"}, 401},
				{"optional forbidden", "/secure/optional", map[string]string{"Authorization": "Bearer forbidden"}, 403},
				// either: any one scheme.
				{"either none", "/secure/either", nil, 401},
				{"either bearer", "/secure/either", bearer, 200},
				{"either partner", "/secure/either", partner, 200},
				{"either bad partner", "/secure/either", map[string]string{"X-Partner": "nope"}, 401},
				{"either bad bearer, good partner", "/secure/either", badBearerGoodPartner, 200},
				// both: every scheme.
				{"both none", "/secure/both", nil, 401},
				{"both only bearer", "/secure/both", bearer, 401},
				{"both only partner", "/secure/both", partner, 401},
				{"both bad partner", "/secure/both", map[string]string{"Authorization": "Bearer alice-token", "X-Partner": "nope"}, 401},
				{"both both", "/secure/both", both, 200},
			} {
				if status, _ := rawGet(t, server.URL+c.path, c.headers); status != c.status {
					t.Errorf("%s: status %d, want %d", c.name, status, c.status)
				}
			}

			// The contexts of every verified scheme reach the service.
			api := secureclient.NewClient(server.URL)
			greeting, err := api.SecureOptional(ctx, secureclient.SecureOptionalRequest{})
			wantGreeting(t, greeting, err, "anonymous")
			api.BearerAuth = secureclient.StaticToken("alice-token")
			greeting, err = api.SecureOptional(ctx, secureclient.SecureOptionalRequest{})
			wantGreeting(t, greeting, err, "bearer=alice")
			api.PartnerKey = secureclient.StaticToken("partner-key")
			greeting, err = api.SecureBoth(ctx, secureclient.SecureBothRequest{})
			wantGreeting(t, greeting, err, "bearer=alice,partner=acme")
			partnerOnly := secureclient.NewClient(server.URL)
			partnerOnly.PartnerKey = secureclient.StaticToken("partner-key")
			greeting, err = partnerOnly.SecureEither(ctx, secureclient.SecureEitherRequest{})
			wantGreeting(t, greeting, err, "partner=acme")
			// Both is not satisfiable with one credential.
			if _, err = partnerOnly.SecureBoth(ctx, secureclient.SecureBothRequest{}); err == nil {
				t.Fatal("both with one credential")
			}
		})
	}
}

func TestSecureUnauthorizedRetry(t *testing.T) {
	for _, transport := range secureTransports() {
		t.Run(transport.name, func(t *testing.T) {
			server := newSecureServer(t, transport.handler)
			ctx := t.Context()
			var token atomic.Value
			token.Store("stale")
			var refreshes, calls atomic.Int32
			api := secureclient.NewClient(server.URL)
			api.BearerAuth = func(context.Context) (string, error) {
				calls.Add(1)
				return token.Load().(string), nil
			}
			api.OnUnauthorized = func(_ context.Context, resp *http.Response) (bool, error) {
				if resp.StatusCode != http.StatusUnauthorized || len(resp.Header.Values("WWW-Authenticate")) == 0 {
					t.Errorf("OnUnauthorized got %d %v", resp.StatusCode, resp.Header)
				}
				refreshes.Add(1)
				token.Store("fresh")
				return true, nil
			}
			greeting, err := api.SecureSecret(ctx, secureclient.SecureSecretRequest{})
			wantGreeting(t, greeting, err, "bearer=fresh")
			if refreshes.Load() != 1 || calls.Load() != 2 {
				t.Fatalf("refreshes %d, token lookups %d", refreshes.Load(), calls.Load())
			}

			// A refresh that does not help is retried once only.
			refreshes.Store(0)
			api.OnUnauthorized = func(context.Context, *http.Response) (bool, error) {
				refreshes.Add(1)
				token.Store("still-bad")
				return true, nil
			}
			token.Store("stale")
			_, err = api.SecureSecret(ctx, secureclient.SecureSecretRequest{})
			wantHTTPStatus(t, err, 401)
			if refreshes.Load() != 1 {
				t.Fatalf("refreshes %d, want 1", refreshes.Load())
			}

			// Declining the retry returns the 401; a hook error is surfaced.
			api.OnUnauthorized = func(context.Context, *http.Response) (bool, error) { return false, nil }
			_, err = api.SecureSecret(ctx, secureclient.SecureSecretRequest{})
			wantHTTPStatus(t, err, 401)
			boom := errors.New("refresh failed")
			api.OnUnauthorized = func(context.Context, *http.Response) (bool, error) { return false, boom }
			if _, err = api.SecureSecret(ctx, secureclient.SecureSecretRequest{}); !errors.Is(err, boom) {
				t.Fatalf("hook error: %v", err)
			}

			// A 403 is not retried.
			var forbiddenHook atomic.Int32
			api.OnUnauthorized = func(context.Context, *http.Response) (bool, error) { forbiddenHook.Add(1); return true, nil }
			token.Store("forbidden")
			_, err = api.SecureSecret(ctx, secureclient.SecureSecretRequest{})
			wantHTTPStatus(t, err, 403)
			if forbiddenHook.Load() != 0 {
				t.Fatal("OnUnauthorized ran for a 403")
			}

			// A replayable multipart body is resent with the new credentials.
			token.Store("stale")
			api.OnUnauthorized = func(context.Context, *http.Response) (bool, error) { token.Store("alice-token"); return true, nil }
			receipt, err := api.UploadsForm(ctx, secureclient.UploadsFormRequest{Body: &secureclient.UploadsFormForm{
				Caption: "c", Meta: &securemodels.Message{Text: "m"}, Doc: &secureclient.File{Filename: "a.txt", ContentType: "text/plain", Contents: []byte("retry body")},
			}})
			if err != nil || receipt.Text != "retry body" {
				t.Fatalf("upload retry: %+v %v", receipt, err)
			}
		})
	}
}

func TestSecureUploads(t *testing.T) {
	for _, transport := range secureTransports() {
		t.Run(transport.name, func(t *testing.T) {
			server := newSecureServer(t, transport.handler)
			ctx := t.Context()
			api := secureclient.NewClient(server.URL)
			api.BearerAuth = secureclient.StaticToken("alice-token")

			receipt, err := api.UploadsForm(ctx, secureclient.UploadsFormRequest{Body: &secureclient.UploadsFormForm{
				Caption: "a caption: with, punctuation",
				Meta:    &securemodels.Message{Text: "json part"},
				Doc:     &secureclient.File{Filename: "notes.txt", ContentType: "text/plain", Contents: []byte("line1\nline2")},
				Tags:    []string{"x", "y z", "x"},
			}})
			if err != nil {
				t.Fatal(err)
			}
			if receipt.Caption != "a caption: with, punctuation" || receipt.MetaText != "json part" || receipt.Text != "line1\nline2" ||
				receipt.Filename == nil || *receipt.Filename != "notes.txt" || receipt.ContentType == nil || *receipt.ContentType != "text/plain" ||
				strings.Join(receipt.Tags, "|") != "x|y z|x" {
				t.Fatalf("form receipt: %+v", receipt)
			}

			// No repeated parts: the list is empty, binary content survives.
			binary := []byte{0, 1, 2, 0x7f, '\r', '\n', '-', '-'}
			receipt, err = api.UploadsForm(ctx, secureclient.UploadsFormRequest{Body: &secureclient.UploadsFormForm{
				Caption: "c", Meta: &securemodels.Message{Text: "m"}, Doc: &secureclient.File{Filename: "b.bin", ContentType: "application/octet-stream", Contents: binary},
			}})
			if err != nil || receipt.Text != string(binary) || len(receipt.Tags) != 0 {
				t.Fatalf("binary receipt: %+v %q %v", receipt, receipt.Text, err)
			}

			// A body that is not multipart is a 400 from the server.
			req, err := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+"/uploads/form", strings.NewReader("{}"))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Authorization", "Bearer alice-token")
			req.Header.Set("Content-Type", "application/json")
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusUnsupportedMediaType {
				t.Fatalf("json to multipart route: %d", resp.StatusCode)
			}

			// A raw file body.
			file, err := api.UploadsPutFile(ctx, secureclient.UploadsPutFileRequest{Body: &secureclient.File{Filename: "raw.csv", ContentType: "text/csv", Contents: []byte("a,b\n1,2")}})
			if err != nil {
				t.Fatal(err)
			}
			if file.Text != "a,b\n1,2" || file.ContentType == nil || *file.ContentType != "text/csv" || file.Filename == nil || *file.Filename != "raw.csv" {
				t.Fatalf("file receipt: %+v", file)
			}

			// File download and a multipart response.
			download, err := api.UploadsGetFile(ctx, secureclient.UploadsGetFileRequest{})
			if err != nil || string(download.Contents) != downloadText || download.Filename != "hello.txt" || !strings.HasPrefix(download.ContentType, "text/plain") {
				t.Fatalf("download: %+v %v", download, err)
			}
			bundle, err := api.UploadsBundle(ctx, secureclient.UploadsBundleRequest{})
			if err != nil {
				t.Fatal(err)
			}
			if bundle.Title != "bundle" || bundle.Note == nil || bundle.Note.Text != "note" || bundle.File == nil ||
				bundle.File.Filename != "b.bin" || string(bundle.File.Contents) != "\x00\x01\x02\xff" {
				t.Fatalf("bundle: %+v", bundle)
			}

			// Without a token nothing is read.
			anon := secureclient.NewClient(server.URL)
			anon.BearerAuth = secureclient.StaticToken("nope")
			_, err = anon.UploadsGetFile(ctx, secureclient.UploadsGetFileRequest{})
			wantHTTPStatus(t, err, 401)
		})
	}
}

func TestSecureWebSocket(t *testing.T) {
	for _, transport := range secureTransports() {
		t.Run(transport.name, func(t *testing.T) {
			server := newSecureServer(t, transport.handler)
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			api := secureclient.NewClient(server.URL)
			api.BearerAuth = secureclient.StaticToken("alice-token")

			conn, err := api.SecureGoConnect(ctx, secureclient.SecureGoConnectRequest{PathRoom: "lobby"})
			if err != nil {
				t.Fatal(err)
			}
			defer conn.CloseNow()
			if err := conn.Write(ctx, websocket.MessageText, []byte("hi")); err != nil {
				t.Fatal(err)
			}
			kind, data, err := conn.Read(ctx)
			if err != nil || kind != websocket.MessageText || string(data) != "bearer=alice/lobby:hi" {
				t.Fatalf("echo: %v %q %v", kind, data, err)
			}
			// The service returns after one echo: the server closes normally.
			if _, _, err = conn.Read(ctx); websocket.CloseStatus(err) != websocket.StatusNormalClosure {
				t.Fatalf("close: %v", err)
			}

			// Rejected handshakes: no credentials never reaches the server, a bad token is a 401, a forbidden one a 403.
			bare := secureclient.NewClient(server.URL)
			if _, err = bare.SecureGoConnect(ctx, secureclient.SecureGoConnectRequest{PathRoom: "lobby"}); err == nil || !strings.Contains(err.Error(), "no credentials") {
				t.Fatalf("no credentials: %v", err)
			}
			bad := secureclient.NewClient(server.URL)
			bad.BearerAuth = secureclient.StaticToken("nope")
			_, err = bad.SecureGoConnect(ctx, secureclient.SecureGoConnectRequest{PathRoom: "lobby"})
			wantHTTPStatus(t, err, 401)
			var httpErr *secureclient.HTTPError
			if errors.As(err, &httpErr) && len(httpErr.Header.Values("WWW-Authenticate")) == 0 {
				t.Fatalf("handshake 401 without challenge: %v", httpErr.Header)
			}
			bad.BearerAuth = secureclient.StaticToken("forbidden")
			_, err = bad.SecureGoConnect(ctx, secureclient.SecureGoConnectRequest{PathRoom: "lobby"})
			wantHTTPStatus(t, err, 403)
		})
	}
}
