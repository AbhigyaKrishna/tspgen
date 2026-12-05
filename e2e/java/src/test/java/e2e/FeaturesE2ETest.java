package e2e;

import static org.junit.jupiter.api.Assertions.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;

class FeaturesE2ETest {

    private static features.spring.PetsService springPets() {
        Map<Long, features.models.Pet> store = new LinkedHashMap<>();
        Instant born = Instant.parse("2024-03-10T12:00:00Z");
        store.put(1L, features.models.Pet.builder().id(1L).name("Milo").species(features.models.Species.DOG).bornAt(born).note(null).build());
        return new features.spring.PetsService() {
            @Override public features.models.Page<features.models.Pet> list(features.models.runtime.RequestContext ctx, Integer limit) {
                List<features.models.Pet> all = new ArrayList<>(store.values());
                if (limit != null && limit < all.size()) all = all.subList(0, limit);
                return new features.models.Page<>(all, store.size());
            }
            @Override public features.models.Pet read(features.models.runtime.RequestContext ctx, Long id) {
                features.models.Pet p = store.get(id);
                if (p == null) throw new features.models.runtime.ApiException(404, new features.models.NotFound("missing " + id));
                return p;
            }
            @Override public features.models.Pet create(features.models.runtime.RequestContext ctx, features.models.Pet pet) {
                store.put(pet.getId(), pet);
                return pet;
            }
            @Override public void remove(features.models.runtime.RequestContext ctx, Long id) {
                if (store.remove(id) == null) throw new features.models.runtime.ApiException(404, new features.models.NotFound("missing " + id));
            }
            @Override public features.models.Binding lookup(features.models.runtime.RequestContext ctx, String name, Boolean active, String trace) {
                return new features.models.Binding(name, active, trace);
            }
            @Override public List<String> labels(features.models.runtime.RequestContext ctx, List<String> labels) {
                List<String> out = new ArrayList<>(labels);
                Collections.reverse(out);
                return out;
            }
            @Override public features.models.Pet fail(features.models.runtime.RequestContext ctx) {
                throw new features.models.runtime.ApiException(500, "boom");
            }
        };
    }

    private static features.jaxrs.PetsService jaxrsPets() {
        var impl = springPets();
        return new features.jaxrs.PetsService() {
            @Override public features.models.Page<features.models.Pet> list(features.models.runtime.RequestContext ctx, Integer limit) { return impl.list(ctx, limit); }
            @Override public features.models.Pet read(features.models.runtime.RequestContext ctx, Long id) { return impl.read(ctx, id); }
            @Override public features.models.Pet create(features.models.runtime.RequestContext ctx, features.models.Pet pet) { return impl.create(ctx, pet); }
            @Override public void remove(features.models.runtime.RequestContext ctx, Long id) { impl.remove(ctx, id); }
            @Override public features.models.Binding lookup(features.models.runtime.RequestContext ctx, String name, Boolean active, String trace) { return impl.lookup(ctx, name, active, trace); }
            @Override public List<String> labels(features.models.runtime.RequestContext ctx, List<String> labels) { return impl.labels(ctx, labels); }
            @Override public features.models.Pet fail(features.models.runtime.RequestContext ctx) { return impl.fail(ctx); }
        };
    }

    @Test
    void jacksonObjectMapperAndRoundTripAcrossBothClientsAndBothServers() throws Exception {
        // Verify Jackson ObjectMapper works directly on generated models
        var mapper = features.models.runtime.ModelJson.objectMapper();
        var ball = features.models.Ball.builder().label("red-ball").build();
        String ballJson = mapper.writeValueAsString(ball);
        assertTrue(ballJson.contains("\"kind\":\"ball\""));
        assertTrue(ballJson.contains("\"bounce\":3"));
        features.models.Toy decodedToy = mapper.readValue(ballJson, features.models.Toy.class);
        assertInstanceOf(features.models.Ball.class, decodedToy);

        // Verify enum-unknown preserves unknown wire values
        features.models.Species unk = features.models.runtime.ModelJson.fromJson("\"lizard\"", features.models.Species.CODEC);
        assertTrue(unk.isUnknown());
        assertEquals("lizard", unk.getValue());
        assertEquals("\"lizard\"", features.models.runtime.ModelJson.toJson(unk, features.models.Species.CODEC));

        try (
            ServerHarness spring = ServerHarness.startSpring(new features.spring.PetStoreController(
                springPets(),
                (ctx, toy) -> toy,
                (ctx, sort, tags) -> {
                    if (sort instanceof features.models.Sort.NewestVariant) tags.putAdditionalProperty("sorted", "newest");
                    else if (sort instanceof features.models.Sort.LimitVariant lv) tags.putAdditionalProperty("sorted", String.valueOf(lv.value()));
                    return tags;
                },
                null
            ));
            ServerHarness jaxrs = ServerHarness.startJaxRs(new features.jaxrs.PetStoreApplication(
                jaxrsPets(),
                (ctx, toy) -> toy,
                (ctx, sort, tags) -> {
                    if (sort instanceof features.models.Sort.NewestVariant) tags.putAdditionalProperty("sorted", "newest");
                    else if (sort instanceof features.models.Sort.LimitVariant lv) tags.putAdditionalProperty("sorted", String.valueOf(lv.value()));
                    return tags;
                },
                null
            ))
        ) {
            for (String url : List.of(spring.baseUrl, jaxrs.baseUrl)) {
                try (var jdkClient = features.client.PetStoreClient.builder(url).build()) {
                    verifyJdkClient(jdkClient);
                }
                try (var okClient = features.okhttp.PetStoreClient.builder(url).build()) {
                    verifyOkHttpClient(okClient);
                }
            }
        }
    }

    private static void verifyJdkClient(features.client.PetStoreClient client) {
        var page = client.pets().list(10);
        assertEquals(1, page.getTotal());
        assertEquals("Milo", page.getItems().get(0).getName());
        assertEquals(new BigDecimal("1.25"), page.getItems().get(0).getPrice());

        var created = client.pets().create(features.models.Pet.builder()
            .id(2L).name("Polly").species(features.models.Species.BIRD)
            .bornAt(Instant.parse("2025-01-01T00:00:00Z")).price(new BigDecimal("9.99")).note("loud").build());
        assertEquals(features.models.Species.BIRD, created.getSpecies());
        assertEquals("Polly", client.pets().read(2L).getName());

        var ex404 = assertThrows(features.models.runtime.ApiException.class, () -> client.pets().read(999L));
        assertEquals(404, ex404.getStatus());
        assertNotNull(ex404.getBody(features.models.NotFound.class));
        assertEquals("missing 999", ex404.getBody(features.models.NotFound.class).getMessage());

        // Validation failure -> 400
        var ex400 = assertThrows(features.models.runtime.ApiException.class, () -> client.pets().read(0L));
        assertEquals(400, ex400.getStatus());

        // Path, query, header encoding
        var binding = client.pets().lookup("a b/c", true, "trace-123");
        assertEquals("a b/c", binding.getName());
        assertEquals(true, binding.getActive());
        assertEquals("trace-123", binding.getTrace());

        // Collection body
        assertEquals(List.of("b", "a"), client.pets().labels(List.of("a", "b")));

        // Discriminated polymorphism
        features.models.Toy echoed = client.toys().echo(features.models.Kite.builder().label("sky").length(4.5).build());
        assertInstanceOf(features.models.Kite.class, echoed);
        assertEquals(4.5, ((features.models.Kite) echoed).getLength());

        // Additional properties + union query param
        var tags = features.models.Tags.builder().pet("Milo").putAdditionalProperty("color", "brown").build();
        var echoedTags = client.tagging().echo(features.models.Sort.ofLimit(5), tags);
        assertEquals("brown", echoedTags.getAdditionalProperties().get("color"));
        assertEquals("5", echoedTags.getAdditionalProperties().get("sorted"));

        client.pets().remove(2L);
    }

    private static void verifyOkHttpClient(features.okhttp.PetStoreClient client) {
        var page = client.pets().list();
        assertTrue(page.getTotal() >= 1);
        features.models.Toy echoed = client.toys().echo(features.models.Ball.builder().label("bouncy").bounce(7).build());
        assertInstanceOf(features.models.Ball.class, echoed);
        assertEquals(7, ((features.models.Ball) echoed).getBounce());

        var tags = features.models.Tags.builder().pet("Milo").putAdditionalProperty("mood", "happy").build();
        var echoedTags = client.tagging().echo(features.models.Sort.ofNewest("newest"), tags);
        assertEquals("newest", echoedTags.getAdditionalProperties().get("sorted"));
    }

    @Test
    void gsonSerializerEndToEndAcrossSpringAndJaxRs() throws Exception {
        // Verify Gson instance works directly on generated models
        var gson = featuresgson.models.runtime.ModelJson.gson();
        var kite = featuresgson.models.Kite.builder().label("windy").length(2.5).build();
        String json = gson.toJson(kite);
        assertTrue(json.contains("\"kind\":\"kite\""));
        featuresgson.models.Toy decoded = gson.fromJson(json, featuresgson.models.Toy.class);
        assertInstanceOf(featuresgson.models.Kite.class, decoded);

        try (
            ServerHarness spring = ServerHarness.startSpring(new featuresgson.spring.PetStoreController(
                null,
                (ctx, toy) -> toy,
                (ctx, sort, tags) -> tags,
                null
            ));
            ServerHarness jaxrs = ServerHarness.startJaxRs(new featuresgson.jaxrs.PetStoreApplication(
                null,
                (ctx, toy) -> toy,
                (ctx, sort, tags) -> tags,
                null
            ))
        ) {
            for (String url : List.of(spring.baseUrl, jaxrs.baseUrl)) {
                try (
                    var jdk = featuresgson.client.PetStoreClient.builder(url).build();
                    var ok = featuresgson.okhttp.PetStoreClient.builder(url).build()
                ) {
                    var t1 = jdk.toys().echo(featuresgson.models.Ball.builder().label("gson-ball").bounce(9).build());
                    assertInstanceOf(featuresgson.models.Ball.class, t1);
                    assertEquals(9, ((featuresgson.models.Ball) t1).getBounce());

                    var tags = featuresgson.models.Tags.builder().pet("Rex").putAdditionalProperty("extra", "ok").build();
                    var t2 = ok.tagging().echo(tags);
                    assertEquals("ok", t2.getAdditionalProperties().get("extra"));
                }
            }
        }
    }
}
