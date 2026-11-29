package com.example.paths

import com.example.paths.client.PathsApiClient
import com.example.paths.client.pathsDefaults
import com.example.paths.models.Echo
import com.example.paths.server.RoutesService
import com.example.paths.server.pathsModule
import io.ktor.server.testing.testApplication
import kotlin.test.Test
import kotlin.test.assertEquals

class PathsE2ETest {
    @Test
    fun optionalAndReservedPathParametersRoundTrip() = testApplication {
        application {
            pathsModule(object : RoutesService {
                override suspend fun simple(id: String?) = Echo(id = id)
                override suspend fun segment(id: String?) = Echo(id = id)
                override suspend fun reserved(path: String) = Echo(path = path)
                override suspend fun both(a: String, b: Int?) = Echo(a = a, b = b)
            })
        }
        val api = PathsApiClient(createClient { pathsDefaults() }, "")
        assertEquals(Echo(id = "a b"), api.routes.simple("a b"))
        assertEquals(Echo(), api.routes.simple())
        assertEquals(Echo(id = "s"), api.routes.segment("s"))
        assertEquals(Echo(), api.routes.segment())
        assertEquals(Echo(path = "dir/file name.txt"), api.routes.reserved("dir/file name.txt"))
        assertEquals(Echo(a = "x", b = 2), api.routes.both("x", 2))
        assertEquals(Echo(a = "x"), api.routes.both("x"))
    }
}
