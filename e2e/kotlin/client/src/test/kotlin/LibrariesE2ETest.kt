package com.example.libraries

import com.example.libraries.client.DirectoryApiClient
import com.example.libraries.client.directoryDefaults
import com.example.libraries.models.Member
import com.example.libraries.models.OptionalValue
import com.example.libraries.server.MembersService
import com.example.libraries.server.directoryModule
import com.example.librarieskt.client.DirectoryApiClient as KtDirectoryApiClient
import com.example.librarieskt.client.directoryDefaults as ktDirectoryDefaults
import com.example.librarieskt.models.Member as KtMember
import com.example.librarieskt.models.OptionalValue as KtOptionalValue
import com.example.librarieskt.server.MembersService as KtMembersService
import com.example.librarieskt.server.directoryModule as ktDirectoryModule
import com.example.librariesvc.client.DirectoryApiClient as VcDirectoryApiClient
import com.example.librariesvc.client.directoryDefaults as vcDirectoryDefaults
import com.example.librariesvc.models.Email as VcEmail
import com.example.librariesvc.models.Member as VcMember
import com.example.librariesvc.models.Uuid as VcUuid
import com.example.librariesvc.server.MembersService as VcMembersService
import com.example.librariesvc.server.directoryModule as vcDirectoryModule
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.ApplicationTestBuilder
import io.ktor.server.testing.testApplication
import io.opentelemetry.api.OpenTelemetry
import io.opentelemetry.api.trace.SpanKind
import io.opentelemetry.api.trace.propagation.W3CTraceContextPropagator
import io.opentelemetry.context.propagation.ContextPropagators
import io.opentelemetry.sdk.OpenTelemetrySdk
import io.opentelemetry.sdk.testing.exporter.InMemorySpanExporter
import io.opentelemetry.sdk.trace.SdkTracerProvider
import io.opentelemetry.sdk.trace.data.SpanData
import io.opentelemetry.sdk.trace.export.SimpleSpanProcessor
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlin.uuid.Uuid
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

private const val ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301"
private const val MANAGER = "1b4e28ba-2fa1-41d2-883f-0016d3cca427"
private const val TEAM = "6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70"

/** An SDK recording finished spans in memory, with W3C trace-context propagation. */
private class Telemetry {
    val exporter: InMemorySpanExporter = InMemorySpanExporter.create()
    val sdk: OpenTelemetry = OpenTelemetrySdk.builder()
        .setTracerProvider(SdkTracerProvider.builder().addSpanProcessor(SimpleSpanProcessor.create(exporter)).build())
        .setPropagators(ContextPropagators.create(W3CTraceContextPropagator.getInstance()))
        .build()

    /** Finished spans once [count] have ended (client spans end when the call's job completes). */
    fun spans(count: Int): List<SpanData> {
        repeat(100) {
            val spans = exporter.finishedSpanItems
            if (spans.size >= count) return spans
            Thread.sleep(20)
        }
        return exporter.finishedSpanItems
    }
}

/** Asserts a client span and a server span for one call, in the same trace (the server continued the client's). */
private fun assertTraced(telemetry: Telemetry, route: String) {
    val spans = telemetry.spans(2)
    val client = spans.single { it.kind == SpanKind.CLIENT }
    val server = spans.single { it.kind == SpanKind.SERVER }
    assertEquals(client.traceId, server.traceId)
    assertEquals(client.spanId, server.parentSpanId)
    assertEquals("GET $route", server.name)
}

private suspend fun ApplicationTestBuilder.assertRejected(path: String) {
    assertEquals(HttpStatusCode.BadRequest, client.get(path).status, path)
}

private suspend fun ApplicationTestBuilder.assertRejectedBody(body: String) {
    val response = client.post("/members") {
        contentType(ContentType.Application.Json)
        setBody(body)
    }
    assertEquals(HttpStatusCode.BadRequest, response.status, body)
}

class LibrariesE2ETest {
    private val javaService = object : MembersService {
        override suspend fun read(id: UUID) = Member(id = id, email = "a@example.com", manager = OptionalValue.Present(UUID.fromString(MANAGER)))
        override suspend fun list(ids: List<UUID>?) = ids.orEmpty().map { Member(id = it, email = "a@example.com") }
        override suspend fun create(member: Member) = member
    }

    private val kotlinService = object : KtMembersService {
        override suspend fun read(id: Uuid) = KtMember(id = id, email = "a@example.com", manager = KtOptionalValue.Present(Uuid.parse(MANAGER)))
        override suspend fun list(ids: List<Uuid>?) = ids.orEmpty().map { KtMember(id = it, email = "a@example.com") }
        override suspend fun create(member: KtMember) = member
    }

    @Test
    fun javaUuidsRoundTripAndAreTraced() = testApplication {
        val telemetry = Telemetry()
        application { directoryModule(javaService, openTelemetry = telemetry.sdk) }
        val api = DirectoryApiClient(createClient { directoryDefaults(openTelemetry = telemetry.sdk) }, "")
        val id = UUID.fromString(ID)

        val read = api.members.read(id)
        assertEquals(id, read.id)
        assertEquals(OptionalValue.Present(UUID.fromString(MANAGER)), read.manager)
        assertEquals(UUID.fromString(TEAM), read.team)
        assertTraced(telemetry, "/members/{id}")

        val ids = listOf(id, UUID.fromString(MANAGER))
        assertEquals(ids, api.members.list(ids).map { it.id })
        val created = Member(id = id, email = "b@example.com", manager = OptionalValue.Present(UUID.fromString(MANAGER)))
        assertEquals(created, api.members.create(created))
    }

    @Test
    fun javaUuidsUseCanonicalTextAndRejectMalformedValues() = testApplication {
        application { directoryModule(javaService) }
        val body = client.get("/members/$ID").bodyAsText()
        assertTrue(""""id":"$ID"""" in body, body)
        assertTrue(""""manager":"$MANAGER"""" in body, body)
        assertTrue(""""team":"$TEAM"""" in body, body)
        // Upper case is the same UUID.
        assertTrue(""""id":"$ID"""" in client.get("/members/${ID.uppercase()}").bodyAsText())

        assertRejected("/members/not-a-uuid")
        assertRejected("/members/1-2-3-4-5") // UUID.fromString accepts this short form
        assertRejected("/members?ids=$ID&ids=nope")
        assertRejectedBody("""{"id":"1-2-3-4-5","email":"a@example.com"}""")
        assertRejectedBody("""{"id":"$ID","email":"a@example.com","team":"nope"}""")

        val json = Json { serializersModule = com.example.libraries.models.modelSerializersModule }
        assertFailsWith<SerializationException> { json.decodeFromString<Member>("""{"id":"${ID.dropLast(1)}","email":"x"}""") }
        assertEquals(UUID.fromString(TEAM), json.decodeFromString<Member>("""{"id":"$ID","email":"x"}""").team)
    }

    @Test
    fun kotlinUuidsRoundTripThroughResourcesAndAreTraced() = testApplication {
        val telemetry = Telemetry()
        application { ktDirectoryModule(kotlinService, openTelemetry = telemetry.sdk) }
        val api = KtDirectoryApiClient(createClient { ktDirectoryDefaults(openTelemetry = telemetry.sdk) }, "")
        val id = Uuid.parse(ID)

        val read = api.members.read(id)
        assertEquals(id, read.id)
        assertEquals(KtOptionalValue.Present(Uuid.parse(MANAGER)), read.manager)
        assertEquals(Uuid.parse(TEAM), read.team)
        assertTraced(telemetry, "/members/{id}")

        val ids = listOf(id, Uuid.parse(MANAGER))
        assertEquals(ids, api.members.list(ids).map { it.id })
        val created = KtMember(id = id, email = "b@example.com")
        assertEquals(created, api.members.create(created))
    }

    @Test
    fun kotlinUuidValueClassesRoundTripThroughDslRoutes() = testApplication {
        application {
            vcDirectoryModule(object : VcMembersService {
                override suspend fun read(id: VcUuid) = VcMember(id = id, email = VcEmail("a@example.com"))
                override suspend fun list(ids: List<VcUuid>?) = ids.orEmpty().map { VcMember(id = it, email = VcEmail("a@example.com")) }
                override suspend fun create(member: VcMember) = member
            })
        }
        val api = VcDirectoryApiClient(createClient { vcDirectoryDefaults() }, "")
        val id = VcUuid(Uuid.parse(ID))
        assertEquals(id, api.members.read(id).id)
        assertEquals(VcUuid(Uuid.parse(TEAM)), api.members.read(id).team)
        assertEquals(listOf(id), api.members.list(listOf(id)).map { it.id })
        assertTrue(""""id":"$ID"""" in client.get("/members/$ID").bodyAsText())
        assertRejected("/members/not-a-uuid")
        assertRejected("/members?ids=nope")
    }

    @Test
    fun kotlinUuidsRejectMalformedValues() = testApplication {
        application { ktDirectoryModule(kotlinService) }
        val body = client.get("/members/$ID").bodyAsText()
        assertTrue(""""id":"$ID"""" in body, body)
        assertTrue(""""team":"$TEAM"""" in body, body)

        assertRejected("/members/not-a-uuid")
        assertRejected("/members?ids=$ID&ids=nope")
        assertRejectedBody("""{"id":"nope","email":"a@example.com"}""")
    }
}
