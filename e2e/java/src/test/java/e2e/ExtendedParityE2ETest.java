package e2e;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.core.type.TypeReference;
import com.google.gson.reflect.TypeToken;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class ExtendedParityE2ETest {

    @Test
    void genericModelsWorkDirectlyWithJacksonObjectMapperAndGson() throws Exception {
        var pet = features.models.Pet.builder()
            .id(7L).name("Nemo").species(features.models.Species.DOG)
            .bornAt(Instant.parse("2024-06-01T00:00:00Z")).note(null).build();
        var page = new features.models.Page<>(List.of(pet), 1);

        var mapper = features.models.runtime.ModelJson.objectMapper();
        String json = mapper.writeValueAsString(page);
        assertTrue(json.contains("\"born_at\""));
        features.models.Page<features.models.Pet> decoded =
            mapper.readValue(json, new TypeReference<features.models.Page<features.models.Pet>>() {});
        assertEquals(1, decoded.getTotal());
        assertEquals("Nemo", decoded.getItems().get(0).getName());

        // Same test with Gson TypeToken
        var gPet = featuresgson.models.Pet.builder()
            .id(8L).name("Dory").species(featuresgson.models.Species.CAT)
            .bornAt(Instant.parse("2024-07-01T00:00:00Z")).note("blue").build();
        var gPage = new featuresgson.models.Page<>(List.of(gPet), 1);
        var gson = featuresgson.models.runtime.ModelJson.gson();
        var gType = new TypeToken<featuresgson.models.Page<featuresgson.models.Pet>>() {}.getType();
        String gJson = gson.toJson(gPage, gType);
        featuresgson.models.Page<featuresgson.models.Pet> gDecoded = gson.fromJson(gJson, gType);
        assertEquals(1, gDecoded.getTotal());
        assertEquals("Dory", gDecoded.getItems().get(0).getName());
    }

    @Test
    void runnableMockServerServesGeneratedSamples() throws Exception {
        var server = petstore.spring.PetStoreMockServer.start("127.0.0.1", 0);
        try {
            String url = "http://127.0.0.1:" + server.getAddress().getPort();
            try (var client = petstore.client.PetStoreClient.builder(url).build()) {
                var pet = client.pets().get(1L);
                assertNotNull(pet);
                assertNotNull(pet.getName());
            }
        } finally {
            server.stop(0);
        }
    }

    @Test
    void retryPolicyRetriesTransient503AndSucceeds() throws Exception {
        AtomicInteger attempts = new AtomicInteger();
        petstore.spring.PetsService flaky = new petstore.spring.MockPetsService() {
            @Override public petstore.models.Pet get(petstore.models.runtime.RequestContext ctx, Long petId, String trace) {
                if (attempts.incrementAndGet() < 3) {
                    throw new petstore.models.runtime.ApiException(503, "busy", Map.of("Retry-After", "0"));
                }
                return super.get(ctx, petId, trace);
            }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new petstore.spring.PetStoreController(flaky, null, null, null, null, null))) {
            try (var client = petstore.client.PetStoreClient.builder(srv.baseUrl)
                .retryPolicy(petstore.models.runtime.RetryPolicy.ofMaxRetries(3))
                .build()) {
                var pet = client.pets().get(1L);
                assertNotNull(pet);
                assertEquals(3, attempts.get());
            }
        }
    }

    @Test
    void rawBinaryAndTextStreamsAndJsonLines() throws Exception {
        raw.spring.StreamsService streamsSvc = new raw.spring.StreamsService() {
            @Override public Iterable<byte[]> binary(raw.models.runtime.RequestContext ctx) {
                return List.of("hello ".getBytes(StandardCharsets.UTF_8), "world".getBytes(StandardCharsets.UTF_8));
            }
            @Override public Iterable<byte[]> endless(raw.models.runtime.RequestContext ctx) { return List.of(); }
            @Override public Iterable<String> text(raw.models.runtime.RequestContext ctx) {
                return List.of("chunk1-", "chunk2");
            }
            @Override public Iterable<String> utf16(raw.models.runtime.RequestContext ctx) { return List.of("hi"); }
            @Override public Integer upload(raw.models.runtime.RequestContext ctx, raw.models.runtime.ApiStream<byte[]> body) {
                int total = 0;
                for (byte[] chunk : body) total += chunk.length;
                return total;
            }
            @Override public Integer uploadText(raw.models.runtime.RequestContext ctx, raw.models.runtime.ApiStream<String> body) {
                int total = 0;
                for (String chunk : body) total += chunk.length();
                return total;
            }
            @Override public Integer uploadUtf16(raw.models.runtime.RequestContext ctx, raw.models.runtime.ApiStream<String> body) { return 0; }
            @Override public raw.models.runtime.Reply<Object> withHeaders(raw.models.runtime.RequestContext ctx, Boolean empty) {
                return new raw.models.runtime.Reply<>(null, 204, Map.of());
            }
            @Override public Iterable<raw.models.runtime.SseEvent<String>> events(raw.models.runtime.RequestContext ctx, raw.models.Message message) {
                return List.of();
            }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new raw.spring.RawStreamsController(streamsSvc, null))) {
            try (var client = raw.client.RawStreamsClient.builder(srv.baseUrl).build()) {
                StringBuilder txt = new StringBuilder();
                try (var s = client.streams().text()) {
                    for (String c : s) txt.append(c);
                }
                assertEquals("chunk1-chunk2", txt.toString());

                int uploaded = client.streams().upload(List.of("abc".getBytes(StandardCharsets.UTF_8), "defg".getBytes(StandardCharsets.UTF_8)));
                assertEquals(7, uploaded);
            }
        }
    }

    @Test
    void lifecycleModelsAndErrorsAndDateMapping() throws Exception {
        lifecycle.spring.UsersService usersSvc = new lifecycle.spring.UsersService() {
            @Override public lifecycle.models.User read(lifecycle.models.runtime.RequestContext ctx) {
                return new lifecycle.models.User("u-1", "Ada", null);
            }
            @Override public lifecycle.models.User create(lifecycle.models.runtime.RequestContext ctx, lifecycle.models.UserCreate body) {
                assertEquals("secret123", body.getPassword());
                return new lifecycle.models.User("u-new", body.getName(), null);
            }
            @Override public lifecycle.models.User update(lifecycle.models.runtime.RequestContext ctx, lifecycle.models.Patch body) {
                return new lifecycle.models.User("u-1", body.getName(), null);
            }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new lifecycle.spring.LifecycleModelsController(usersSvc, null))) {
            try (var client = lifecycle.okhttp.LifecycleModelsClient.builder(srv.baseUrl).build()) {
                var created = client.users().create(lifecycle.models.UserCreate.builder().password("secret123").name("Ada").build());
                assertEquals("u-new", created.getId());
                assertEquals("Ada", created.getName());
            }
        }

        // Default error model decoding (errors.tsp)
        errors.jaxrs.ItemsService errSvc = new errors.jaxrs.ItemsService() {
            @Override public errors.models.Item get(errors.models.runtime.RequestContext ctx, Long id) {
                throw new errors.models.runtime.ApiException(418, new errors.models.Fault("TEAPOT"));
            }
            @Override public List<errors.models.Item> search(errors.models.runtime.RequestContext ctx, String q) { return List.of(); }
            @Override public errors.models.Item create(errors.models.runtime.RequestContext ctx, errors.models.Item item) { return item; }
            @Override public errors.models.Item note(errors.models.runtime.RequestContext ctx, errors.models.ItemsNoteForm body) { return null; }
        };

        try (ServerHarness srv = ServerHarness.startJaxRs(new errors.jaxrs.FaultsApplication(errSvc, null))) {
            try (var client = errors.client.FaultsClient.builder(srv.baseUrl).build()) {
                var ex = assertThrows(errors.models.runtime.ApiException.class, () -> client.items().get(1L));
                assertEquals(418, ex.getStatus());
                assertEquals("TEAPOT", ex.getBody(errors.models.Fault.class).getCode());
            }
        }

        // String-encoded int64 list (date-mapping.tsp)
        mapping.spring.EntriesService mapSvc = new mapping.spring.EntriesService() {
            @Override public List<Long> ids(mapping.models.runtime.RequestContext ctx) { return List.of(9007199254740993L, 42L); }
            @Override public List<Long> take(mapping.models.runtime.RequestContext ctx, List<Long> ids) { return ids; }
            @Override public List<mapping.models.Entry> list(mapping.models.runtime.RequestContext ctx, Instant after) { return List.of(); }
            @Override public mapping.models.Entry create(mapping.models.runtime.RequestContext ctx, mapping.models.Entry entry) { return entry; }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new mapping.spring.LedgerController(mapSvc, null))) {
            try (var client = mapping.client.LedgerClient.builder(srv.baseUrl).build()) {
                assertEquals(List.of(9007199254740993L, 42L), client.entries().take(List.of(9007199254740993L, 42L)));
            }
        }
    }
}
