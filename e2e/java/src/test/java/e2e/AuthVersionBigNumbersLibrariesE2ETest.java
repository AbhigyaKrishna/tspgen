package e2e;

import static org.junit.jupiter.api.Assertions.*;

import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.trace.propagation.W3CTraceContextPropagator;
import io.opentelemetry.context.propagation.ContextPropagators;
import io.opentelemetry.sdk.OpenTelemetrySdk;
import io.opentelemetry.sdk.testing.exporter.InMemorySpanExporter;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.export.SimpleSpanProcessor;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class AuthVersionBigNumbersLibrariesE2ETest {

    @Test
    void authenticationAlternativesChallengesAndRefreshRetry() throws Exception {
        secure.models.runtime.Authenticator auth = (scheme, cred, ctx) -> {
            if ("bearer".equals(scheme.getKind()) && "good-token".equals(cred)) return "user-1";
            if ("apiKey".equals(scheme.getKind()) && "partner-secret".equals(cred)) return "partner-1";
            if ("custom".equals(scheme.getKind()) && "sig-ok".equals(ctx.getHeaders().get("X-Signature"))) return "sig-1";
            return null;
        };

        secure.spring.SecureService secureSvc = new secure.spring.SecureService() {
            @Override public secure.models.Greeting secret(secure.models.runtime.RequestContext ctx) {
                return new secure.models.Greeting("secret:" + ctx.getPrincipal("bearerAuth"));
            }
            @Override public secure.models.Greeting open(secure.models.runtime.RequestContext ctx) {
                return new secure.models.Greeting("open");
            }
            @Override public secure.models.Greeting optional(secure.models.runtime.RequestContext ctx) {
                return new secure.models.Greeting("opt:" + ctx.getPrincipal("bearerAuth"));
            }
            @Override public secure.models.Greeting either(secure.models.runtime.RequestContext ctx) {
                return new secure.models.Greeting("either:" + ctx.getPrincipals().keySet());
            }
            @Override public secure.models.Greeting both(secure.models.runtime.RequestContext ctx) {
                return new secure.models.Greeting("both:" + ctx.getPrincipal("bearerAuth") + "+" + ctx.getPrincipal("partnerKey"));
            }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new secure.spring.SecureStoreController(secureSvc, null, null, null, null, null, auth))) {
            // Unauthenticated -> 401 with WWW-Authenticate
            try (var anon = secure.client.SecureStoreClient.builder(srv.baseUrl).build()) {
                assertEquals("open", anon.secure().open().getMessage());
                var err = assertThrows(secure.models.runtime.ApiException.class, () -> anon.secure().secret());
                assertEquals(401, err.getStatus());
                assertNotNull(err.getHeader("WWW-Authenticate"));
                assertTrue(err.getHeader("WWW-Authenticate").contains("Bearer"));
            }

            // Token rotation via onUnauthorized + compound AND auth
            AtomicReference<String> token = new AtomicReference<>("expired-token");
            try (var client = secure.okhttp.SecureStoreClient.builder(srv.baseUrl)
                .bearerAuth(token::get)
                .partnerKey("partner-secret")
                .onUnauthorized(() -> { token.set("good-token"); return true; })
                .build()) {
                assertEquals("secret:user-1", client.secure().secret().getMessage());
                assertEquals("both:user-1+partner-1", client.secure().both().getMessage());
            }
        }
    }

    @Test
    void apiVersionHeaderEnforcement() throws Exception {
        versioned.jaxrs.BooksService booksSvc = new versioned.jaxrs.BooksService() {
            @Override public versioned.models.PageBook list(versioned.models.runtime.RequestContext ctx, Integer limit) {
                return new versioned.models.PageBook(List.of(new versioned.models.Book(1L, "Dune", versioned.models.Genre.FICTION, "A1", "Frank", 412)));
            }
            @Override public versioned.models.Book get(versioned.models.runtime.RequestContext ctx, Long id) {
                return new versioned.models.Book(id, "Dune", versioned.models.Genre.FICTION, "A1", "Frank", 412);
            }
            @Override public void remove(versioned.models.runtime.RequestContext ctx, Long id) {}
        };

        try (ServerHarness srv = ServerHarness.startJaxRs(new versioned.jaxrs.LibraryApplication(booksSvc, null))) {
            try (var okClient = versioned.client.LibraryClient.builder(srv.baseUrl).build()) {
                assertEquals("Dune", okClient.books().get(1L).getName());
            }
            try (var badVer = versioned.client.LibraryClient.builder(srv.baseUrl).apiVersion("1999-01-01").build()) {
                var ex = assertThrows(versioned.models.runtime.ApiException.class, () -> badVer.books().get(1L));
                assertEquals(400, ex.getStatus());
            }
        }
    }

    @Test
    void exactBigNumbersAndStringEncodings() throws Exception {
        bignumbers.spring.AccountsService svc = new bignumbers.spring.AccountsService() {
            @Override public bignumbers.models.Account read(bignumbers.models.runtime.RequestContext ctx, Long id, Long after, Long total) {
                return create(ctx, new bignumbers.models.Account(
                    id, new BigDecimal("12345678901234567890.123456789"), new BigDecimal("0.000000000000000001"),
                    new BigInteger("999999999999999999999999999999"), new BigInteger("18446744073709551615"),
                    List.of(9007199254740993L), Map.of("max", 9007199254740995L), 9007199254740999L, 42, 0.5
                )).getBody();
            }
            @Override public bignumbers.models.runtime.Reply<bignumbers.models.Account> create(bignumbers.models.runtime.RequestContext ctx, bignumbers.models.Account account) {
                return new bignumbers.models.runtime.Reply<>(account, 201, Map.of("x-id", String.valueOf(account.getId())));
            }
            @Override public Long count(bignumbers.models.runtime.RequestContext ctx) {
                return 9007199254740993L;
            }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new bignumbers.spring.BigNumbersController(svc, null))) {
            try (var client = bignumbers.client.BigNumbersClient.builder(srv.baseUrl).build()) {
                var acct = client.accounts().read(9007199254740993L);
                assertEquals(new BigDecimal("12345678901234567890.123456789"), acct.getBalance());
                assertEquals(new BigInteger("999999999999999999999999999999"), acct.getTotal());
                assertEquals(new BigInteger("18446744073709551615"), acct.getCount());
                assertEquals(9007199254740999L, acct.getCode());
                assertEquals(9007199254740993L, client.accounts().count());
            }
        }
    }

    @Test
    void uuidMappingAndOpenTelemetrySpansAndMocks() throws Exception {
        InMemorySpanExporter exporter = InMemorySpanExporter.create();
        SdkTracerProvider tracerProvider = SdkTracerProvider.builder()
            .addSpanProcessor(SimpleSpanProcessor.create(exporter))
            .build();
        OpenTelemetrySdk sdk = OpenTelemetrySdk.builder()
            .setTracerProvider(tracerProvider)
            .setPropagators(ContextPropagators.create(W3CTraceContextPropagator.getInstance()))
            .build();
        GlobalOpenTelemetry.resetForTest();
        GlobalOpenTelemetry.set(sdk);

        UUID id = UUID.fromString("6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70");
        libraries.spring.MembersService membersSvc = new libraries.spring.MembersService() {
            @Override public libraries.models.Member read(libraries.models.runtime.RequestContext ctx, UUID memberId) {
                return libraries.models.Member.builder().id(memberId).email("ada@example.com").build();
            }
            @Override public List<libraries.models.Member> list(libraries.models.runtime.RequestContext ctx, List<UUID> ids) {
                return List.of(read(ctx, ids != null && !ids.isEmpty() ? ids.get(0) : id));
            }
            @Override public libraries.models.Member create(libraries.models.runtime.RequestContext ctx, libraries.models.Member member) {
                return member;
            }
        };

        try (ServerHarness srv = ServerHarness.startSpring(new libraries.spring.DirectoryController(membersSvc, null))) {
            try (var client = libraries.client.DirectoryClient.builder(srv.baseUrl).openTelemetry(sdk).build()) {
                var member = client.members().read(id);
                assertEquals(id, member.getId());
                assertEquals(id, member.getTeam());
            }
            var spans = exporter.getFinishedSpanItems();
            assertTrue(spans.size() >= 2, "Expected both client and server spans");
            assertEquals(spans.get(0).getTraceId(), spans.get(1).getTraceId(), "Client and server spans should share W3C traceId");
        } finally {
            GlobalOpenTelemetry.resetForTest();
            tracerProvider.close();
        }

        // Verify generated Mocks on petstore
        try (ServerHarness srv = ServerHarness.startSpring(new petstore.spring.PetStoreController(
            new petstore.spring.MockPetsService(),
            new petstore.spring.MockToysService(),
            new petstore.spring.MockAccessoriesService(),
            new petstore.spring.MockUploadsService(),
            new petstore.spring.MockFeedService(),
            new petstore.spring.MockAuthenticator()
        ))) {
            try (var client = petstore.client.PetStoreClient.builder(srv.baseUrl).build()) {
                var pet = client.pets().get(1L);
                assertNotNull(pet);
            }
        }
    }
}
