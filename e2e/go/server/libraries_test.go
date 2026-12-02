package server_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-playground/validator/v10"
	"github.com/google/uuid"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"

	libclient "example.com/e2e/libraries/client"
	libgin "example.com/e2e/libraries/gin"
	libmodels "example.com/e2e/libraries/models"
	libnethttp "example.com/e2e/libraries/nethttp"
)

type memberStore struct{}

func (memberStore) MembersRead(_ context.Context, r libnethttp.MembersReadRequest) (*libmodels.Member, error) {
	return &libmodels.Member{Id: r.PathId, Email: "ada@example.com", Team: uuid.MustParse("6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70")}, nil
}

func (memberStore) MembersList(_ context.Context, r libnethttp.MembersListRequest) ([]*libmodels.Member, error) {
	members := []*libmodels.Member{}
	var ids []uuid.UUID
	if r.QueryIds != nil {
		ids = *r.QueryIds
	}
	for _, id := range ids {
		members = append(members, &libmodels.Member{Id: id, Email: "ada@example.com"})
	}
	return members, nil
}

func (memberStore) MembersCreate(_ context.Context, r libnethttp.MembersCreateRequest) (*libmodels.Member, error) {
	return r.Body, nil
}

type ginMemberStore struct{ memberStore }

func (s ginMemberStore) MembersRead(ctx context.Context, r libgin.MembersReadRequest) (*libmodels.Member, error) {
	return s.memberStore.MembersRead(ctx, libnethttp.MembersReadRequest{PathId: r.PathId})
}

func (s ginMemberStore) MembersList(ctx context.Context, r libgin.MembersListRequest) ([]*libmodels.Member, error) {
	return s.memberStore.MembersList(ctx, libnethttp.MembersListRequest{QueryIds: r.QueryIds})
}

func (s ginMemberStore) MembersCreate(ctx context.Context, r libgin.MembersCreateRequest) (*libmodels.Member, error) {
	return r.Body, nil
}

func TestEmailValidatorTags(t *testing.T) {
	validate := validator.New(validator.WithRequiredStructEnabled())
	member := func(email string, aliases ...string) *libmodels.Member {
		m := &libmodels.Member{Id: uuid.New(), Email: email}
		if aliases != nil {
			m.Aliases = &aliases
		}
		return m
	}
	if err := validate.Struct(member("ada@example.com", "a@example.com")); err != nil {
		t.Fatal(err)
	}
	if err := validate.Struct(member("not-an-email")); err == nil {
		t.Fatal("malformed email accepted")
	}
	if err := validate.Struct(member("ada@example.com", "ok@example.com", "bad")); err == nil {
		t.Fatal("malformed alias accepted")
	}
}

func TestLibrariesUUIDAndTracing(t *testing.T) {
	recorder := tracetest.NewSpanRecorder()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(recorder)))
	otel.SetTextMapPropagator(propagation.TraceContext{})
	servers := map[string]http.Handler{
		"nethttp": libnethttp.NewHandler(memberStore{}),
		"gin":     libgin.NewHandler(ginMemberStore{}),
	}
	for name, handler := range servers {
		t.Run(name, func(t *testing.T) {
			before := len(recorder.Ended())
			server := httptest.NewServer(handler)
			defer server.Close()
			api := libclient.NewClient(server.URL)
			id, other := uuid.New(), uuid.New()
			read, err := api.MembersRead(context.Background(), libclient.MembersReadRequest{PathId: id})
			if err != nil || read.Id != id {
				t.Fatalf("read: %+v %v", read, err)
			}
			list, err := api.MembersList(context.Background(), libclient.MembersListRequest{QueryIds: &[]uuid.UUID{id, other}})
			if err != nil || len(list) != 2 || list[0].Id != id || list[1].Id != other {
				t.Fatalf("list: %+v %v", list, err)
			}
			manager := other
			created, err := api.MembersCreate(context.Background(), libclient.MembersCreateRequest{Body: &libmodels.Member{Id: id, Email: "ada@example.com", Manager: &manager, Team: id}})
			if err != nil || created.Id != id || created.Manager == nil || *created.Manager != other || created.Team != id {
				t.Fatalf("create: %+v %v", created, err)
			}
			// A malformed UUID on the wire is rejected by the server (a fourth, untraced-client request).
			response, err := http.Get(server.URL + "/members/not-a-uuid")
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if response.StatusCode != http.StatusBadRequest {
				t.Fatalf("malformed uuid path: status %d", response.StatusCode)
			}
			var serverSpans, clientSpans int
			traces := map[string]bool{}
			for _, span := range recorder.Ended()[before:] {
				switch span.SpanKind().String() {
				case "server":
					serverSpans++
					traces[span.SpanContext().TraceID().String()] = true
					if !strings.Contains(span.Name(), "/members") {
						t.Errorf("server span name %q", span.Name())
					}
				case "client":
					clientSpans++
					traces[span.SpanContext().TraceID().String()] = true
				}
			}
			if clientSpans != 3 || serverSpans != 4 || len(traces) != 4 {
				t.Fatalf("spans: %d client, %d server, %d traces", clientSpans, serverSpans, len(traces))
			}
		})
	}
}
