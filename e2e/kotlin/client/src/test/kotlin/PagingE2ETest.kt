package com.example.paging

import com.example.paging.client.PagingApiClient
import com.example.paging.client.pagingDefaults
import com.example.paging.models.ItemsPage
import com.example.paging.models.LinkPage
import com.example.paging.models.Links
import com.example.paging.models.Pet
import com.example.paging.models.TokenPage
import com.example.paging.server.PetsService
import com.example.paging.server.pagingModule
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.flow.toList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class PagingE2ETest {
    private val all = (1..5).map { Pet(id = it, name = "pet$it") }

    @Test
    fun followsLinksTokensOffsetsAndPageIndexes() = testApplication {
        application {
            pagingModule(object : PetsService {
                override suspend fun listByLink(page: Int?): LinkPage = when (page ?: 1) {
                    1 -> LinkPage(items = all.take(2), links = Links(next = "/pets/links?page=2"))
                    2 -> LinkPage(items = all.subList(2, 4), links = Links(next = "http://localhost/pets/links?page=3"))
                    else -> LinkPage(items = all.drop(4))
                }

                override suspend fun listByToken(token: String?, limit: Int?): TokenPage = when (token) {
                    null -> TokenPage(items = all.take(2), nextToken = "t1")
                    "t1" -> TokenPage(items = all.subList(2, 4), nextToken = "t2")
                    "loop" -> TokenPage(items = all.take(1), nextToken = "loop")
                    else -> TokenPage(items = all.drop(4))
                }

                override suspend fun listByOffset(offset: Int?, limit: Int?): ItemsPage {
                    val from = (offset ?: 0).coerceAtMost(all.size)
                    return ItemsPage(items = all.subList(from, minOf(all.size, from + (limit ?: 2))))
                }

                override suspend fun listByIndex(page: Int?): ItemsPage {
                    val index = page ?: 0
                    return ItemsPage(items = if (index < 3) listOf(all[index]) else emptyList())
                }
            })
        }
        val api = PagingApiClient(createClient { pagingDefaults() }, "")
        assertEquals(all, api.pets.listByLinkItems().toList())
        assertEquals(3, api.pets.listByLinkPages().toList().size)
        assertEquals(all, api.pets.listByTokenItems().toList())
        assertFailsWith<IllegalStateException> { api.pets.listByTokenItems(token = "loop").toList() }
        assertEquals(all, api.pets.listByOffsetItems(limit = 2).toList())
        assertEquals(all.take(3), api.pets.listByIndexItems().toList())
    }
}
