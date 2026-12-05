package e2e;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class PagingStreamingUploadsE2ETest {

    @Test
    void pagingAllStrategiesAcrossSpringAndJaxRs() throws Exception {
        paging.spring.PetsService svc = new paging.spring.PetsService() {
            @Override public paging.models.LinkPage listByLink(paging.models.runtime.RequestContext ctx, Integer page) {
                int p = page == null ? 1 : page;
                if (p == 1) return new paging.models.LinkPage(List.of(new paging.models.Pet(1, "A"), new paging.models.Pet(2, "B")), new paging.models.Links("/pets/links?page=2"));
                return new paging.models.LinkPage(List.of(new paging.models.Pet(3, "C")), null);
            }
            @Override public paging.models.TokenPage listByToken(paging.models.runtime.RequestContext ctx, String token, Integer limit) {
                if (token == null) return new paging.models.TokenPage(List.of(new paging.models.Pet(1, "T1")), "tok2");
                if ("tok2".equals(token)) return new paging.models.TokenPage(List.of(new paging.models.Pet(2, "T2")), null);
                return new paging.models.TokenPage(List.of(), null);
            }
            @Override public paging.models.ItemsPage listByOffset(paging.models.runtime.RequestContext ctx, Integer offset, Integer limit) {
                int o = offset == null ? 0 : offset;
                if (o == 0) return new paging.models.ItemsPage(List.of(new paging.models.Pet(1, "O1"), new paging.models.Pet(2, "O2")));
                if (o == 2) return new paging.models.ItemsPage(List.of(new paging.models.Pet(3, "O3")));
                return new paging.models.ItemsPage(List.of());
            }
            @Override public paging.models.ItemsPage listByIndex(paging.models.runtime.RequestContext ctx, Integer page) {
                int p = page == null ? 0 : page;
                if (p == 0) return new paging.models.ItemsPage(List.of(new paging.models.Pet(1, "I0")));
                if (p == 1) return new paging.models.ItemsPage(List.of(new paging.models.Pet(2, "I1")));
                return new paging.models.ItemsPage(List.of());
            }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new paging.spring.PagingController(svc, null))) {
            try (
                var jdk = paging.client.PagingClient.builder(srv.baseUrl).build();
                var ok = paging.okhttp.PagingClient.builder(srv.baseUrl).build()
            ) {
                List<String> byLink = new ArrayList<>();
                for (var p : jdk.pets().listByLinkItems()) byLink.add(p.getName());
                assertEquals(List.of("A", "B", "C"), byLink);

                List<String> byTok = new ArrayList<>();
                for (var p : ok.pets().listByTokenItems()) byTok.add(p.getName());
                assertEquals(List.of("T1", "T2"), byTok);

                List<String> byOff = new ArrayList<>();
                for (var p : jdk.pets().listByOffsetItems()) byOff.add(p.getName());
                assertEquals(List.of("O1", "O2", "O3"), byOff);

                List<String> byIdx = new ArrayList<>();
                for (var p : ok.pets().listByIndexItems()) byIdx.add(p.getName());
                assertEquals(List.of("I0", "I1"), byIdx);
            }
        }
    }

    @Test
    void sseStreamingAndReconnect() throws Exception {
        AtomicInteger calls = new AtomicInteger();
        feed.spring.FeedService feedSvc = new feed.spring.FeedService() {
            @Override public Iterable<feed.models.runtime.SseEvent<Object>> watch(feed.models.runtime.RequestContext ctx, Integer fail, Boolean endless) {
                int n = calls.incrementAndGet();
                if (n == 1 && ctx.getLastEventId() == null) {
                    return List.of(
                        new feed.models.runtime.SseEvent<>(new feed.models.Pet(1L, "Rex", feed.models.Species.DOG, null), "added", "ev-1", 10L)
                    );
                }
                return List.of(
                    new feed.models.runtime.SseEvent<>("resumed:" + ctx.getLastEventId(), "note", "ev-2", null),
                    new feed.models.runtime.SseEvent<>("[done]", "message", "ev-3", null)
                );
            }
            @Override public Iterable<feed.models.runtime.SseEvent<Object>> watchPlugin(feed.models.runtime.RequestContext ctx, feed.models.FeedFilter filter) {
                return List.of(new feed.models.runtime.SseEvent<>(42, "count", "1", null));
            }
            @Override public Iterable<feed.models.runtime.SseEvent<String>> raw(feed.models.runtime.RequestContext ctx, Integer count) {
                return List.of(new feed.models.runtime.SseEvent<>("hello", "message", "1", null));
            }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new feed.spring.PetFeedController(feedSvc, null, null))) {
            try (var client = feed.client.PetFeedClient.builder(srv.baseUrl)
                .sseReconnect(new feed.models.runtime.SseReconnect(3, java.time.Duration.ofMillis(10)))
                .build()) {
                List<feed.models.runtime.SseEvent<Object>> events = client.feed().watch().toList();
                assertEquals(3, events.size());
                assertInstanceOf(feed.models.Pet.class, events.get(0).getData());
                assertEquals("resumed:ev-1", events.get(1).getData());
                assertEquals("[done]", events.get(2).getData());
            }
        }
    }

    @Test
    void rfc6570PathsAndMultipartUploads() throws Exception {
        paths.jaxrs.RoutesService routesSvc = new paths.jaxrs.RoutesService() {
            @Override public paths.models.Echo simple(paths.models.runtime.RequestContext ctx, String id) {
                return paths.models.Echo.builder().id(id).build();
            }
            @Override public paths.models.Echo segment(paths.models.runtime.RequestContext ctx, String id) {
                return paths.models.Echo.builder().id(id).build();
            }
            @Override public paths.models.Echo reserved(paths.models.runtime.RequestContext ctx, String path) {
                return paths.models.Echo.builder().path(path).build();
            }
            @Override public paths.models.Echo both(paths.models.runtime.RequestContext ctx, String a, Integer b) {
                return paths.models.Echo.builder().a(a).b(b).build();
            }
        };

        try (ServerHarness srv = ServerHarness.startJaxRs(new paths.jaxrs.PathsApplication(routesSvc, null))) {
            try (var client = paths.client.PathsClient.builder(srv.baseUrl).build()) {
                assertEquals("abc", client.routes().simple("abc").getId());
                assertNull(client.routes().segment(null).getId());
                assertEquals("seg1", client.routes().segment("seg1").getId());
                assertEquals("a/b/c.txt", client.routes().reserved("a/b/c.txt").getPath());
                var both = client.routes().both("hello", 7);
                assertEquals("hello", both.getA());
                assertEquals(7, both.getB());
            }
        }

        // Multipart + File upload/download via JAX-RS + OkHttp
        uploads.jaxrs.ExtrasService extrasSvc = new uploads.jaxrs.ExtrasService() {
            @Override public uploads.models.NoteReceipt notes(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasNotesForm body) {
                return new uploads.models.NoteReceipt(body.getTitle(), body.getTags() != null ? body.getTags() : List.of(), List.of(), body.getPet() != null ? body.getPet().getName() : null);
            }
            @Override public uploads.models.NoteReceipt notesStream(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasNotesStreamForm body) { return null; }
            @Override public uploads.models.NoteReceipt notesRaw(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasNotesRawForm body) { return null; }
            @Override public uploads.models.UploadReceipt smallStream(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasSmallStreamForm body) { return null; }
            @Override public uploads.models.UploadReceipt small(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasSmallForm body) { return null; }
            @Override public uploads.models.UploadReceipt smallRaw(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasSmallRawForm body) { return null; }
            @Override public uploads.models.FileReceipt smallFile(uploads.models.runtime.RequestContext ctx, uploads.models.runtime.ApiFile file) {
                return new uploads.models.FileReceipt(file.getFilename(), file.getContentType(), new String(file.getContent(), StandardCharsets.UTF_8));
            }
            @Override public uploads.models.NoteReceipt envelope(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasEnvelopeForm body) { return null; }
            @Override public uploads.models.NoteReceipt envelopeRaw(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasEnvelopeRawForm body) { return null; }
            @Override public uploads.models.FileReceipt blob(uploads.models.runtime.RequestContext ctx, uploads.models.ExtrasBlobForm body) { return null; }
        };

        try (ServerHarness srv = ServerHarness.startJaxRs(new uploads.jaxrs.PetStoreApplication(extrasSvc, null, null, null, null, null, null))) {
            try (var ok = uploads.okhttp.PetStoreClient.builder(srv.baseUrl).build()) {
                var fileReceipt = ok.extras().smallFile(new uploads.models.runtime.ApiFile("hello-file".getBytes(StandardCharsets.UTF_8), "hi.txt", "text/plain"));
                assertEquals("hi.txt", fileReceipt.getFilename());
                assertEquals("hello-file", fileReceipt.getText());

                var noteReceipt = ok.extras().notes(uploads.models.ExtrasNotesForm.builder()
                    .title("My Note").tags(List.of("t1", "t2")).build());
                assertEquals("My Note", noteReceipt.getTitle());
                assertEquals(List.of("t1", "t2"), noteReceipt.getTags());
            }
        }
    }
}
