use ::std::collections::BTreeMap;
use ::std::sync::atomic::{AtomicUsize, Ordering};
use ::std::sync::Arc;
use ::std::time::Duration;
use futures_util::{SinkExt, StreamExt};

async fn spawn_axum(app: axum::Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    format!("http://{addr}")
}

// =========================================================================
// 1. Pagination: @nextLink, @continuationToken, @offset, @pageIndex
//    on BOTH reqwest (async) and ureq (sync)
// =========================================================================
#[tokio::test]
async fn test_pagination_all_four_strategies_reqwest_and_ureq() {
    use tspgen_e2e_rust::generated::paging::{axum_server, models, reqwest_client, ureq_client};

    struct PagingImpl;

    #[async_trait::async_trait]
    impl axum_server::services::PetsService for PagingImpl {
        async fn list_by_link(
            &self,
            _ctx: &models::runtime::RequestContext,
            page: Option<i32>,
        ) -> Result<models::LinkPage, models::runtime::ApiError> {
            match page.unwrap_or(1) {
                1 => Ok(models::LinkPage {
                    items: vec![models::Pet { id: 1, name: "Milo".into() }],
                    links: Some(models::Links { next: Some("/pets/links?page=2".into()) }),
                }),
                2 => Ok(models::LinkPage {
                    items: vec![models::Pet { id: 2, name: "Otis".into() }],
                    links: Some(models::Links { next: None }),
                }),
                99 => Ok(models::LinkPage {
                    items: vec![models::Pet { id: 99, name: "Loop".into() }],
                    links: Some(models::Links { next: Some("/pets/links?page=99".into()) }),
                }),
                _ => Ok(models::LinkPage { items: vec![], links: None }),
            }
        }

        async fn list_by_token(
            &self,
            _ctx: &models::runtime::RequestContext,
            token: Option<String>,
            _limit: Option<i32>,
        ) -> Result<models::TokenPage, models::runtime::ApiError> {
            match token.as_deref() {
                None => Ok(models::TokenPage {
                    items: vec![models::Pet { id: 10, name: "A".into() }],
                    next_token: Some("tok-2".into()),
                }),
                Some("tok-2") => Ok(models::TokenPage {
                    items: vec![models::Pet { id: 11, name: "B".into() }],
                    next_token: None,
                }),
                Some("loop") => Ok(models::TokenPage {
                    items: vec![models::Pet { id: 12, name: "C".into() }],
                    next_token: Some("loop".into()),
                }),
                _ => Ok(models::TokenPage { items: vec![], next_token: None }),
            }
        }

        async fn list_by_offset(
            &self,
            _ctx: &models::runtime::RequestContext,
            offset: Option<i32>,
            limit: Option<i32>,
        ) -> Result<models::ItemsPage, models::runtime::ApiError> {
            let all = vec![
                models::Pet { id: 1, name: "P1".into() },
                models::Pet { id: 2, name: "P2".into() },
                models::Pet { id: 3, name: "P3".into() },
            ];
            let off = offset.unwrap_or(0).max(0) as usize;
            let lim = limit.unwrap_or(2).max(1) as usize;
            let slice = if off >= all.len() { vec![] } else { all[off..(off + lim).min(all.len())].to_vec() };
            Ok(models::ItemsPage { items: slice })
        }

        async fn list_by_index(
            &self,
            _ctx: &models::runtime::RequestContext,
            page: Option<i32>,
        ) -> Result<models::ItemsPage, models::runtime::ApiError> {
            match page.unwrap_or(0) {
                0 => Ok(models::ItemsPage { items: vec![models::Pet { id: 20, name: "I0".into() }] }),
                1 => Ok(models::ItemsPage { items: vec![models::Pet { id: 21, name: "I1".into() }] }),
                _ => Ok(models::ItemsPage { items: vec![] }),
            }
        }
    }

    let dispatcher = Arc::new(axum_server::dispatcher::ApiDispatcher::new(Arc::new(PagingImpl)));
    let base = spawn_axum(axum_server::router::router(dispatcher)).await;

    // Async reqwest client
    let rc = reqwest_client::PagingClient::builder(&base).build();
    let link_items = rc.pets().list_by_link_items(None).await.unwrap();
    assert_eq!(link_items.len(), 2);
    assert_eq!(link_items[1].name, "Otis");
    assert!(rc.pets().list_by_link_pages(Some(99)).await.is_err()); // loop detection

    let tok_items = rc.pets().list_by_token_items(None, Some(1)).await.unwrap();
    assert_eq!(tok_items.len(), 2);
    assert!(rc.pets().list_by_token_pages(Some("loop".into()), None).await.is_err());

    let off_items = rc.pets().list_by_offset_items(Some(0), Some(2)).await.unwrap();
    assert_eq!(off_items.len(), 3);
    assert_eq!(off_items[2].name, "P3");

    let idx_items = rc.pets().list_by_index_items(Some(0)).await.unwrap();
    assert_eq!(idx_items.len(), 2);
    assert_eq!(idx_items[1].name, "I1");

    // Blocking ureq client
    let base_sync = base.clone();
    tokio::task::spawn_blocking(move || {
        let uc = ureq_client::PagingClient::builder(&base_sync).build();
        assert_eq!(uc.pets().list_by_link_items(None).unwrap().len(), 2);
        assert!(uc.pets().list_by_link_pages(Some(99)).is_err());
        assert_eq!(uc.pets().list_by_token_items(None, Some(1)).unwrap().len(), 2);
        assert!(uc.pets().list_by_token_pages(Some("loop".into()), None).is_err());
        assert_eq!(uc.pets().list_by_offset_items(Some(0), Some(2)).unwrap().len(), 3);
        assert_eq!(uc.pets().list_by_index_items(Some(0)).unwrap().len(), 2);
    })
    .await
    .unwrap();
}

// =========================================================================
// 2. Matrix parity: @server, @sharedRoute (415/406), HEAD-as-boolean,
//    RequestConditions, Repeatability, merge-patch with_nulls, page-links,
//    RetryPolicy, max-body-size (413), Swagger UI, Mocks, XML + XXE check
// =========================================================================
#[tokio::test]
async fn test_matrix_http_ergonomics_xml_shared_route_swagger_mocks() {
    use tspgen_e2e_rust::generated::matrix::{actix_server, axum_server, models, reqwest_client, ureq_client};

    // @server URL builder
    assert_eq!(
        reqwest_client::MatrixServers::url(Some("api.example.com"), Some("9443")).unwrap(),
        "https://api.example.com:9443"
    );

    let flaky_count = Arc::new(AtomicUsize::new(0));
    struct ItemsImpl {
        flaky_count: Arc<AtomicUsize>,
    }
    struct OrdersImpl;
    struct ModelsImpl;

    #[async_trait::async_trait]
    impl axum_server::services::ItemsService for ItemsImpl {
        async fn create_json(
            &self,
            _ctx: &models::runtime::RequestContext,
            item: models::Item,
        ) -> Result<models::Item, models::runtime::ApiError> {
            Ok(item)
        }
        async fn create_text(
            &self,
            _ctx: &models::runtime::RequestContext,
            text: String,
        ) -> Result<String, models::runtime::ApiError> {
            Ok(format!("text:{text}"))
        }
        async fn exists(
            &self,
            _ctx: &models::runtime::RequestContext,
            id: String,
        ) -> Result<models::runtime::Reply<()>, models::runtime::ApiError> {
            if id == "present" {
                Ok(models::runtime::Reply::new(204, ()))
            } else {
                Ok(models::runtime::Reply::new(404, ()))
            }
        }
        async fn get_item(
            &self,
            _ctx: &models::runtime::RequestContext,
            id: String,
            if_match: Option<String>,
            if_none_match: Option<String>,
        ) -> Result<models::Item, models::runtime::ApiError> {
            if id == "flaky" {
                let n = self.flaky_count.fetch_add(1, Ordering::SeqCst);
                if n < 2 {
                    return Err(models::runtime::ApiError::new(503, "try again"));
                }
            }
            let note = match (if_match, if_none_match) {
                (Some(m), _) => models::runtime::OptionalValue::Value(format!("if-match:{m}")),
                (_, Some(nm)) => models::runtime::OptionalValue::Value(format!("if-none-match:{nm}")),
                _ => models::runtime::OptionalValue::Absent,
            };
            Ok(models::Item { id, name: "Widget".into(), note })
        }
        async fn patch_item(
            &self,
            _ctx: &models::runtime::RequestContext,
            id: String,
            patch: models::ItemPatch,
        ) -> Result<models::Item, models::runtime::ApiError> {
            Ok(models::Item {
                id,
                name: patch.name.unwrap_or_else(|| "Unchanged".into()),
                note: patch.note,
            })
        }
        async fn list_nav(
            &self,
            _ctx: &models::runtime::RequestContext,
            page: Option<i32>,
        ) -> Result<models::NavPage, models::runtime::ApiError> {
            match page.unwrap_or(1) {
                1 => Ok(models::NavPage {
                    items: vec![models::Item { id: "1".into(), name: "First".into(), note: models::runtime::OptionalValue::Absent }],
                    links: Some(models::NavLinks {
                        next: Some("/items/nav?page=2".into()),
                        prev: None,
                        first: Some("/items/nav?page=1".into()),
                        last: Some("/items/nav?page=2".into()),
                    }),
                }),
                _ => Ok(models::NavPage {
                    items: vec![models::Item { id: "2".into(), name: "Second".into(), note: models::runtime::OptionalValue::Absent }],
                    links: Some(models::NavLinks {
                        next: None,
                        prev: Some("/items/nav?page=1".into()),
                        first: Some("/items/nav?page=1".into()),
                        last: Some("/items/nav?page=2".into()),
                    }),
                }),
            }
        }
    }

    #[async_trait::async_trait]
    impl axum_server::services::OrdersService for OrdersImpl {
        async fn create_order(
            &self,
            _ctx: &models::runtime::RequestContext,
            repeatability_request_id: Option<String>,
            repeatability_first_sent: Option<String>,
            _item: models::Item,
        ) -> Result<models::OrderResult, models::runtime::ApiError> {
            Ok(models::OrderResult {
                request_id: repeatability_request_id.unwrap_or_default(),
                first_sent: repeatability_first_sent.unwrap_or_default(),
            })
        }
        async fn echo_xml(
            &self,
            _ctx: &models::runtime::RequestContext,
            order: models::XmlOrder,
        ) -> Result<models::XmlOrder, models::runtime::ApiError> {
            Ok(order)
        }
    }

    #[async_trait::async_trait]
    impl axum_server::services::ModelsService for ModelsImpl {
        async fn echo_vehicle(
            &self,
            _ctx: &models::runtime::RequestContext,
            v: models::Vehicle,
        ) -> Result<models::Vehicle, models::runtime::ApiError> {
            Ok(v)
        }
        async fn echo_encoded(
            &self,
            _ctx: &models::runtime::RequestContext,
            body: models::NestedEncodings,
        ) -> Result<models::NestedEncodings, models::runtime::ApiError> {
            Ok(body)
        }
        async fn echo_union(
            &self,
            _ctx: &models::runtime::RequestContext,
            body: models::CleanUnion,
        ) -> Result<models::CleanUnion, models::runtime::ApiError> {
            Ok(body)
        }
    }

    let dispatcher = Arc::new(
        axum_server::dispatcher::ApiDispatcher::new(
            Arc::new(ItemsImpl { flaky_count: Arc::clone(&flaky_count) }),
            Arc::new(OrdersImpl),
            Arc::new(ModelsImpl),
        )
        .with_max_body_size(4096),
    );
    let base = spawn_axum(axum_server::router::router(dispatcher)).await;

    let rc = reqwest_client::MatrixClient::builder(&base)
        .retry_policy(models::runtime::RetryPolicy {
            max_retries: 3,
            initial_delay: Duration::from_millis(5),
            max_delay: Duration::from_millis(20),
            allow_unsafe_methods: false,
        })
        .build();

    // @sharedRoute JSON & text
    let json_item = rc
        .items()
        .create_json(models::Item {
            id: "1".into(),
            name: "Alpha".into(),
            note: models::runtime::OptionalValue::Null,
        })
        .await
        .unwrap();
    assert_eq!(json_item.note, models::runtime::OptionalValue::Null);
    assert_eq!(rc.items().create_text("hello".into()).await.unwrap(), "text:hello");

    // @sharedRoute 415 Unsupported Media Type & 406 Not Acceptable + 413 Payload Too Large
    let raw_http = reqwest::Client::new();
    let r415 = raw_http
        .post(format!("{base}/items"))
        .header("content-type", "application/octet-stream")
        .body("x")
        .send()
        .await
        .unwrap();
    assert_eq!(r415.status().as_u16(), 415);

    let r406 = raw_http
        .post(format!("{base}/items"))
        .header("content-type", "application/json")
        .header("accept", "image/png")
        .body(r#"{"id":"1","name":"A"}"#)
        .send()
        .await
        .unwrap();
    assert_eq!(r406.status().as_u16(), 406);

    let r413 = raw_http
        .post(format!("{base}/items"))
        .header("content-type", "text/plain")
        .body("x".repeat(5000))
        .send()
        .await
        .unwrap();
    assert_eq!(r413.status().as_u16(), 413);

    // Swagger UI on Axum
    let docs = raw_http.get(format!("{base}/docs")).send().await.unwrap();
    assert_eq!(docs.status().as_u16(), 200);
    assert!(docs.text().await.unwrap().contains("swagger-ui"));
    let spec_resp = raw_http.get(format!("{base}/openapi")).send().await.unwrap();
    assert_eq!(spec_resp.status().as_u16(), 200);
    assert!(spec_resp.text().await.unwrap().contains("Matrix Parity"));

    // HEAD-as-boolean
    assert!(rc.items().exists("present".into()).await.unwrap());
    assert!(!rc.items().exists("missing".into()).await.unwrap());

    // RequestConditions (declared ok, undeclared rejected)
    let cond = models::runtime::RequestConditions {
        if_match: Some("\"v1\"".into()),
        ..Default::default()
    };
    let got = rc.items().get_item_with_conditions("1".into(), &cond).await.unwrap();
    assert_eq!(got.note, models::runtime::OptionalValue::Value("if-match:\"v1\"".into()));

    let bad_cond = models::runtime::RequestConditions {
        if_modified_since: Some("Wed, 21 Oct 2015 07:28:00 GMT".into()),
        ..Default::default()
    };
    assert!(rc.items().get_item_with_conditions("1".into(), &bad_cond).await.is_err());

    // RetryPolicy (503 x2 -> 200)
    let retried = rc.items().get_item("flaky".into(), None, None).await.unwrap();
    assert_eq!(retried.id, "flaky");
    assert_eq!(flaky_count.load(Ordering::SeqCst), 3);

    // Repeatability auto-populated
    let ord = rc
        .orders()
        .create_order(
            None,
            None,
            models::Item { id: "o1".into(), name: "Order".into(), note: models::runtime::OptionalValue::Absent },
        )
        .await
        .unwrap();
    assert!(!ord.request_id.is_empty());
    assert!(!ord.first_sent.is_empty());

    // application/merge-patch+json with_nulls
    let patched = rc
        .items()
        .patch_item_with_nulls(
            "p1".into(),
            models::ItemPatch {
                name: Some("Renamed".into()),
                note: models::runtime::OptionalValue::Absent,
            },
            &["/note".to_string()],
        )
        .await
        .unwrap();
    assert_eq!(patched.name, "Renamed");
    assert_eq!(patched.note, models::runtime::OptionalValue::Null);

    // page-links (prev / first / last)
    let p1 = rc.items().list_nav(Some(1)).await.unwrap();
    let p_last = rc.items().list_nav_last_page(&p1).await.unwrap().unwrap();
    assert_eq!(p_last.items[0].id, "2");
    let p_prev = rc.items().list_nav_prev_page(&p_last).await.unwrap().unwrap();
    assert_eq!(p_prev.items[0].id, "1");
    let p_first = rc.items().list_nav_first_page(&p_last).await.unwrap().unwrap();
    assert_eq!(p_first.items[0].id, "1");

    // XML live roundtrip + XXE DTD/ENTITY rejection
    let xml_in = models::XmlOrder {
        id: "ORD-42".into(),
        items: vec![
            models::XmlItem { sku: "SKU-1".into(), qty: 3 },
            models::XmlItem { sku: "SKU-2".into(), qty: 7 },
        ],
    };
    let xml_out = rc.orders().echo_xml(xml_in.clone()).await.unwrap();
    assert_eq!(xml_out, xml_in);
    let xxe_dtd: Result<models::XmlOrder, _> = models::runtime::decode_xml(
        r#"<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><XmlOrder><id>&xxe;</id></XmlOrder>"#,
        "XmlOrder",
        false,
    );
    assert!(xxe_dtd.is_err());

    // Blocking ureq client verification on XML, HEAD-as-boolean, page-links, RequestConditions
    let base_sync = base.clone();
    tokio::task::spawn_blocking(move || {
        let uc = ureq_client::MatrixClient::builder(&base_sync).build();
        assert!(uc.items().exists("present".into()).unwrap());
        assert!(!uc.items().exists("missing".into()).unwrap());
        assert_eq!(uc.orders().echo_xml(xml_in.clone()).unwrap(), xml_in);
        let p1 = uc.items().list_nav(Some(1)).unwrap();
        let p2 = uc.items().list_nav_last_page(&p1).unwrap().unwrap();
        assert_eq!(p2.items[0].id, "2");
        assert_eq!(uc.items().list_nav_prev_page(&p2).unwrap().unwrap().items[0].id, "1");
    })
    .await
    .unwrap();

    // Runnable mock router on Axum
    let mock_base = spawn_axum(axum_server::router::mock_router()).await;
    let mock_client = reqwest_client::MatrixClient::builder(&mock_base).build();
    let mock_item = mock_client.items().get_item("m1".into(), None, None).await.unwrap();
    assert!(!mock_item.id.is_empty());

    // Swagger UI on Actix configure_mock
    let actix_srv = actix_web::HttpServer::new(|| {
        actix_web::App::new().configure(actix_server::app::configure_mock)
    })
    .workers(1)
    .bind("127.0.0.1:0")
    .unwrap();
    let actix_addr = actix_srv.addrs()[0];
    let actix_handle = actix_srv.run();
    let actix_stopper = actix_handle.handle();
    tokio::spawn(actix_handle);
    let actix_docs = raw_http
        .get(format!("http://{actix_addr}/docs"))
        .send()
        .await
        .unwrap();
    assert_eq!(actix_docs.status().as_u16(), 200);
    assert!(actix_docs.text().await.unwrap().contains("swagger-ui"));
    actix_stopper.stop(false).await;
}

// =========================================================================
// 3. SSE Reconnect (Last-Event-ID + retry:) & Server Stream Priming
// =========================================================================
#[tokio::test]
async fn test_sse_reconnect_and_stream_priming() {
    use tspgen_e2e_rust::generated::petstore::{axum_server, models, reqwest_client, ureq_client};

    struct ReconnectFeed {
        seen_last_id: Arc<tokio::sync::Mutex<Vec<Option<String>>>>,
    }

    #[async_trait::async_trait]
    impl axum_server::services::FeedService for ReconnectFeed {
        async fn watch(
            &self,
            _ctx: &models::runtime::RequestContext,
            fail: Option<i32>,
            _endless: Option<bool>,
        ) -> Result<axum_server::services::ApiStream<models::runtime::SseEvent<models::FeedWatchEvent>>, models::runtime::ApiError> {
            if fail == Some(404) {
                // Return an error as the FIRST item of the stream -> priming must answer HTTP 404!
                let s = futures_util::stream::iter(vec![Err(models::runtime::ApiError::not_found("primed-404"))]);
                return Ok(Box::pin(s));
            }
            Ok(Box::pin(futures_util::stream::empty()))
        }

        async fn watch_plugin(
            &self,
            _ctx: &models::runtime::RequestContext,
            _filter: models::FeedFilter,
        ) -> Result<axum_server::services::ApiStream<models::runtime::SseEvent<models::FeedWatchPluginEvent>>, models::runtime::ApiError> {
            Ok(Box::pin(futures_util::stream::empty()))
        }

        async fn raw(
            &self,
            ctx: &models::runtime::RequestContext,
            _count: i32,
        ) -> Result<axum_server::services::ApiStream<models::runtime::SseEvent<String>>, models::runtime::ApiError> {
            let last = ctx.last_event_id().map(|s| s.to_string());
            self.seen_last_id.lock().await.push(last.clone());
            match last.as_deref() {
                None => {
                    // First connection: send 1 event with id=1 & retry=5ms, then drop!
                    let s = futures_util::stream::iter(vec![Ok(
                        models::runtime::SseEvent::new("first".to_string())
                            .with_id("1")
                            .with_retry(5),
                    )]);
                    Ok(Box::pin(s))
                }
                Some("1") => {
                    // Reconnected with Last-Event-ID: 1 -> send event 2
                    let s = futures_util::stream::iter(vec![Ok(
                        models::runtime::SseEvent::new("second".to_string()).with_id("2"),
                    )]);
                    Ok(Box::pin(s))
                }
                _ => {
                    // Third connect -> HTTP 204 tells client to stop cleanly!
                    Err(models::runtime::ApiError::new(204, "done"))
                }
            }
        }
    }

    let seen_last_id = Arc::new(tokio::sync::Mutex::new(Vec::new()));
    let dispatcher = Arc::new(axum_server::dispatcher::ApiDispatcher::new(
        Arc::new(axum_server::mocks::MockPetsService),
        Arc::new(axum_server::mocks::MockToysService),
        Arc::new(axum_server::mocks::MockAccessoriesService),
        Arc::new(axum_server::mocks::MockUploadsService),
        Arc::new(ReconnectFeed { seen_last_id: Arc::clone(&seen_last_id) }),
    ));
    let base = spawn_axum(axum_server::router::router(dispatcher)).await;

    let rc = reqwest_client::PetStoreClient::builder(&base)
        .sse_reconnect(models::runtime::SseReconnect {
            max_retries: 3,
            initial_delay: Duration::from_millis(5),
            max_delay: Duration::from_millis(20),
            allow_unsafe_methods: false,
        })
        .build();

    // Stream priming: first-item Err(404) produces HTTP 404 before streaming starts!
    let err = match rc.feed().watch(Some(404), None).await {
        Err(e) => e,
        Ok(_) => panic!("expected primed 404 error"),
    };
    assert_eq!(err.status, 404);

    // Async reqwest SSE reconnect
    let mut stream = rc.feed().raw(2).await.unwrap();
    let mut got = Vec::new();
    while let Some(ev) = stream.next().await {
        got.push(ev.unwrap().data);
    }
    assert_eq!(got, vec!["first", "second"]);
    assert_eq!(
        *seen_last_id.lock().await,
        vec![None, Some("1".into()), Some("2".into())]
    );

    // Sync ureq SSE reconnect
    seen_last_id.lock().await.clear();
    let base_sync = base.clone();
    let sync_got = tokio::task::spawn_blocking(move || {
        let uc = ureq_client::PetStoreClient::builder(&base_sync)
            .sse_reconnect(models::runtime::SseReconnect {
                max_retries: 3,
                initial_delay: Duration::from_millis(5),
                max_delay: Duration::from_millis(20),
                allow_unsafe_methods: false,
            })
            .build();
        let iter = uc.feed().raw(2).unwrap();
        iter.map(|r| r.unwrap().data).collect::<Vec<_>>()
    })
    .await
    .unwrap();
    assert_eq!(sync_got, vec!["first", "second"]);
}

// =========================================================================
// 4. JSONL bidirectional & Raw HTTP streams (bytes + text)
// =========================================================================
#[tokio::test]
async fn test_jsonl_and_raw_streams() {
    use tspgen_e2e_rust::generated::raw::{axum_server, models, reqwest_client, ureq_client};

    struct RawImpl;
    #[async_trait::async_trait]
    impl axum_server::services::StreamsService for RawImpl {
        async fn binary(
            &self,
            _ctx: &models::runtime::RequestContext,
        ) -> Result<axum_server::services::ApiStream<Vec<u8>>, models::runtime::ApiError> {
            Ok(Box::pin(futures_util::stream::iter(vec![Ok(b"hello ".to_vec()), Ok(b"bytes".to_vec())])))
        }
        async fn endless(
            &self,
            _ctx: &models::runtime::RequestContext,
        ) -> Result<axum_server::services::ApiStream<Vec<u8>>, models::runtime::ApiError> {
            Ok(Box::pin(futures_util::stream::empty()))
        }
        async fn text(
            &self,
            _ctx: &models::runtime::RequestContext,
        ) -> Result<axum_server::services::ApiStream<String>, models::runtime::ApiError> {
            Ok(Box::pin(futures_util::stream::iter(vec![Ok("chunk1-".into()), Ok("chunk2".into())])))
        }
        async fn utf16(
            &self,
            _ctx: &models::runtime::RequestContext,
        ) -> Result<axum_server::services::ApiStream<String>, models::runtime::ApiError> {
            Ok(Box::pin(futures_util::stream::empty()))
        }
        async fn upload(
            &self,
            _ctx: &models::runtime::RequestContext,
            mut body: axum_server::services::ApiStream<Vec<u8>>,
        ) -> Result<i32, models::runtime::ApiError> {
            let mut total = 0usize;
            while let Some(chunk) = body.next().await {
                total += chunk?.len();
            }
            Ok(total as i32)
        }
        async fn upload_text(
            &self,
            _ctx: &models::runtime::RequestContext,
            mut body: axum_server::services::ApiStream<String>,
        ) -> Result<i32, models::runtime::ApiError> {
            let mut total = 0usize;
            while let Some(chunk) = body.next().await {
                total += chunk?.len();
            }
            Ok(total as i32)
        }
        async fn upload_utf16(
            &self,
            _ctx: &models::runtime::RequestContext,
            _body: axum_server::services::ApiStream<String>,
        ) -> Result<i32, models::runtime::ApiError> {
            Ok(0)
        }
        async fn events(
            &self,
            _ctx: &models::runtime::RequestContext,
            _message: models::Message,
        ) -> Result<axum_server::services::ApiStream<models::runtime::SseEvent<String>>, models::runtime::ApiError> {
            Ok(Box::pin(futures_util::stream::empty()))
        }
    }

    let dispatcher = Arc::new(axum_server::dispatcher::ApiDispatcher::new(Arc::new(RawImpl)));
    let base = spawn_axum(axum_server::router::router(dispatcher)).await;

    let rc = reqwest_client::RawStreamsClient::builder(&base).build();
    let mut bin_stream = rc.streams().binary().await.unwrap();
    let mut bin_all = Vec::new();
    while let Some(c) = bin_stream.next().await {
        bin_all.extend_from_slice(&c.unwrap());
    }
    assert_eq!(bin_all, b"hello bytes");

    let mut txt_stream = rc.streams().text().await.unwrap();
    let mut txt_all = String::new();
    while let Some(c) = txt_stream.next().await {
        txt_all.push_str(&c.unwrap());
    }
    assert_eq!(txt_all, "chunk1-chunk2");

    assert_eq!(rc.streams().upload(vec![b"abc".to_vec(), b"defg".to_vec()]).await.unwrap(), 7);
    assert_eq!(rc.streams().upload_text(vec!["hi".into(), "there".into()]).await.unwrap(), 7);

    let base_sync = base.clone();
    tokio::task::spawn_blocking(move || {
        let uc = ureq_client::RawStreamsClient::builder(&base_sync).build();
        let b: Vec<u8> = uc.streams().binary().unwrap().flat_map(|r| r.unwrap()).collect();
        assert_eq!(b, b"hello bytes");
        assert_eq!(uc.streams().upload(vec![b"12345".to_vec()]).unwrap(), 5);
    })
    .await
    .unwrap();
}

// =========================================================================
// 5. Live WebSockets (Axum <-> reqwest/tokio-tungstenite) + Auth check
// =========================================================================
#[tokio::test]
async fn test_websocket_live_axum_reqwest_and_auth() {
    use tspgen_e2e_rust::generated::websocket::{axum_server, models, reqwest_client};

    struct WsAuth;
    #[async_trait::async_trait]
    impl axum_server::services::Authenticator for WsAuth {
        async fn authenticate(
            &self,
            scheme: &models::runtime::AuthScheme,
            ctx: &mut models::runtime::RequestContext,
        ) -> Result<bool, models::runtime::ApiError> {
            Ok(scheme.kind == "bearer" && ctx.bearer_token() == Some("ws-secret"))
        }
    }

    struct WsImpl;
    #[async_trait::async_trait]
    impl axum_server::services::SocketsService for WsImpl {
        async fn connect(
            &self,
            _ctx: &models::runtime::RequestContext,
            mut socket: axum::extract::ws::WebSocket,
            room: String,
            target: String,
            trace: Option<String>,
            sid: Option<String>,
            labels: Option<Vec<String>>,
            ids: Option<Vec<i32>>,
        ) -> Result<(), models::runtime::ApiError> {
            let greeting = format!(
                "room={room};target={target};trace={};sid={};labels={:?};ids={:?}",
                trace.unwrap_or_default(),
                sid.unwrap_or_default(),
                labels.unwrap_or_default(),
                ids.unwrap_or_default()
            );
            let _ = socket.send(axum::extract::ws::Message::Text(greeting.into())).await;
            while let Some(Ok(msg)) = socket.recv().await {
                if let axum::extract::ws::Message::Text(t) = msg {
                    let _ = socket
                        .send(axum::extract::ws::Message::Text(format!("echo:{t}").into()))
                        .await;
                    break;
                }
            }
            Ok(())
        }
        async fn collisions(
            &self,
            _ctx: &models::runtime::RequestContext,
            _socket: axum::extract::ws::WebSocket,
            _http: String,
            _base_url: String,
            _consume: String,
        ) -> Result<(), models::runtime::ApiError> {
            Ok(())
        }
        async fn closing(
            &self,
            _ctx: &models::runtime::RequestContext,
            mut socket: axum::extract::ws::WebSocket,
        ) -> Result<(), models::runtime::ApiError> {
            let _ = socket.send(axum::extract::ws::Message::Text("public-ok".into())).await;
            Ok(())
        }
    }

    let dispatcher = Arc::new(
        axum_server::dispatcher::ApiDispatcher::new(Arc::new(WsImpl))
            .with_authenticator(Arc::new(WsAuth)),
    );
    let base = spawn_axum(axum_server::router::router(dispatcher)).await;

    // Wrong token -> 401 before upgrade!
    let bad_client = reqwest_client::SocketClient::builder(&base)
        .bearer_auth("wrong")
        .build();
    assert!(bad_client
        .sockets()
        .connect("lobby".into(), "chat".into(), None, None, None, None)
        .await
        .is_err());

    // Valid token -> upgrades and echoes messages with parsed params!
    let client = reqwest_client::SocketClient::builder(&base)
        .bearer_auth("ws-secret")
        .build();
    let mut ws = client
        .sockets()
        .connect(
            "lobby".into(),
            "chat".into(),
            Some("tr-1".into()),
            Some("s-9".into()),
            Some(vec!["a".into(), "b".into()]),
            Some(vec![1, 2]),
        )
        .await
        .unwrap();

    let first = ws.next().await.unwrap().unwrap().into_text().unwrap();
    assert!(first.contains("room=lobby;target=chat;trace=tr-1;sid=s-9"));
    assert!(first.contains("[1, 2]"));

    ws.send(tokio_tungstenite::tungstenite::Message::Text("ping".into()))
        .await
        .unwrap();
    let second = ws.next().await.unwrap().unwrap().into_text().unwrap();
    assert_eq!(second, "echo:ping");

    // @useAuth(NoAuth) closing route succeeds without token
    let anon = reqwest_client::SocketClient::builder(&base).build();
    let mut pub_ws = anon.sockets().closing().await.unwrap();
    let msg = pub_ws.next().await.unwrap().unwrap().into_text().unwrap();
    assert_eq!(msg, "public-ok");
}

// =========================================================================
// 6. RFC 6570 Paths & Path Traversal (`.` / `..`) Rejection
// =========================================================================
#[tokio::test]
async fn test_rfc6570_paths_and_traversal_rejection() {
    use tspgen_e2e_rust::generated::paths::{axum_server, models, reqwest_client};

    struct PathsImpl;
    #[async_trait::async_trait]
    impl axum_server::services::RoutesService for PathsImpl {
        async fn simple(&self, _ctx: &models::runtime::RequestContext, id: Option<String>) -> Result<models::Echo, models::runtime::ApiError> {
            Ok(models::Echo { id, path: None, a: None, b: None })
        }
        async fn segment(&self, _ctx: &models::runtime::RequestContext, id: Option<String>) -> Result<models::Echo, models::runtime::ApiError> {
            Ok(models::Echo { id, path: None, a: None, b: None })
        }
        async fn reserved(&self, _ctx: &models::runtime::RequestContext, path: String) -> Result<models::Echo, models::runtime::ApiError> {
            Ok(models::Echo { id: None, path: Some(path), a: None, b: None })
        }
        async fn both(&self, _ctx: &models::runtime::RequestContext, a: String, b: Option<i32>) -> Result<models::Echo, models::runtime::ApiError> {
            Ok(models::Echo { id: None, path: None, a: Some(a), b })
        }
    }

    let dispatcher = Arc::new(axum_server::dispatcher::ApiDispatcher::new(Arc::new(PathsImpl)));
    let base = spawn_axum(axum_server::router::router(dispatcher)).await;
    let client = reqwest_client::PathsClient::builder(&base).build();

    assert_eq!(client.routes().simple(Some("abc".into())).await.unwrap().id.as_deref(), Some("abc"));
    assert_eq!(client.routes().segment(Some("seg1".into())).await.unwrap().id.as_deref(), Some("seg1"));
    assert_eq!(client.routes().reserved("a/b/c".into()).await.unwrap().path.as_deref(), Some("a/b/c"));
    let both = client.routes().both("x".into(), Some(42)).await.unwrap();
    assert_eq!(both.a.as_deref(), Some("x"));
    assert_eq!(both.b, Some(42));

    // Path traversal `.` and `..` must be rejected by client on non-`+` params!
    assert!(client.routes().simple(Some("..".into())).await.is_err());
    assert!(client.routes().segment(Some(".".into())).await.is_err());
}

// =========================================================================
// 7. Models Parity: nested @discriminator, @discriminated envelope & inline,
//    tuples, mixed/open/numeric enums, untagged unions + ambiguity error,
//    additional_properties collision check, Vec<bytes>/Record<bytes>/Vec<ExtId>,
//    chrono, uuid, lifecycle models
// =========================================================================
#[test]
fn test_models_parity() {
    use tspgen_e2e_rust::generated::{contracts, features, libraries, lifecycle, matrix};

    // Nested @discriminator: Vehicle -> MotorVehicle -> ElectricCar
    let ev = matrix::models::Vehicle::MotorVehicle(matrix::models::MotorVehicle::ElectricCar(
        matrix::models::ElectricCar {
            category: "motor".into(),
            wheels: 4,
            fuel: "electric".into(),
            range_km: 520,
        },
    ));
    let ev_json = serde_json::to_string(&ev).unwrap();
    let ev_back: matrix::models::Vehicle = serde_json::from_str(&ev_json).unwrap();
    assert_eq!(ev_back, ev);

    // Untagged unions: CleanUnion ok; AmbiguousUnion rejects ambiguous JSON!
    let cu: matrix::models::CleanUnion = serde_json::from_str("42").unwrap();
    assert_eq!(cu, matrix::models::CleanUnion::Count(42));
    let ambig: Result<matrix::models::AmbiguousUnion, _> = serde_json::from_str(r#"{"id":"x"}"#);
    assert!(ambig.is_err());
    assert!(ambig.unwrap_err().to_string().contains("ambiguous"));

    // Nested collection wire encodings: Vec<bytes>, Record<bytes>, Vec<ExtId>, Record<ExtId>
    let mut blob_map = BTreeMap::new();
    blob_map.insert("k".into(), b"hi".to_vec());
    let mut id_map = BTreeMap::new();
    id_map.insert("main".into(), 9007199254740993i64);
    let enc = matrix::models::NestedEncodings {
        blobs: vec![b"abc".to_vec()],
        blob_map,
        ids: vec![9007199254740993i64],
        id_map,
    };
    let enc_json = serde_json::to_string(&enc).unwrap();
    assert!(enc_json.contains("\"YWJj\"")); // base64("abc")
    assert!(enc_json.contains("\"aGk=\"")); // base64("hi")
    assert!(enc_json.contains("\"9007199254740993\"")); // string-encoded int64
    let enc_back: matrix::models::NestedEncodings = serde_json::from_str(&enc_json).unwrap();
    assert_eq!(enc_back, enc);

    // additional_properties key collision rejected in both validate() and Serialize!
    let mut bad_extras = BTreeMap::new();
    bad_extras.insert("pet".into(), "clash".into());
    let bad_tags = features::models::Tags {
        pet: "Milo".into(),
        additional_properties: bad_extras,
    };
    assert!(bad_tags.validate().is_err());
    assert!(serde_json::to_string(&bad_tags).is_err());

    // Contracts: tuples, mixed enum, open enum, @discriminated envelope & inline
    let geom = contracts::models::Geometry {
        point: contracts::models::GeometryPoint { item1: 1.5, item2: 2.5 },
        metadata: contracts::models::GeometryMetadata { item1: "tag".into(), item2: 7, item3: true },
    };
    let geom_json = serde_json::to_string(&geom).unwrap();
    assert!(geom_json.contains("[1.5,2.5]"));
    assert_eq!(serde_json::from_str::<contracts::models::Geometry>(&geom_json).unwrap(), geom);

    let m_str: contracts::models::Mixed = serde_json::from_str("\"auto\"").unwrap();
    let m_num: contracts::models::Mixed = serde_json::from_str("3").unwrap();
    assert_eq!(serde_json::to_string(&m_str).unwrap(), "\"auto\"");
    assert_eq!(serde_json::to_string(&m_num).unwrap(), "3");

    let st_custom: contracts::models::State = serde_json::from_str("\"custom-state\"").unwrap();
    assert_eq!(serde_json::to_string(&st_custom).unwrap(), "\"custom-state\"");

    let env = contracts::models::WireEnvelope::Message("hello".into());
    let env_json = serde_json::to_string(&env).unwrap();
    assert!(env_json.contains("\"kind\":\"message\"") && env_json.contains("\"payload\":\"hello\""));
    assert_eq!(serde_json::from_str::<contracts::models::WireEnvelope>(&env_json).unwrap(), env);

    let inl = contracts::models::NestedResult::First(contracts::models::FirstVariant {
        key: "first".into(),
        value: "ok".into(),
    });
    let inl_json = serde_json::to_string(&inl).unwrap();
    assert_eq!(serde_json::from_str::<contracts::models::NestedResult>(&inl_json).unwrap(), inl);

    // uuid::Uuid integration
    let u = uuid::Uuid::nil();
    let mem = libraries::models::Member {
        id: u,
        email: "a@b.com".into(),
        manager: None,
        aliases: None,
        team: u,
    };
    let mem_json = serde_json::to_string(&mem).unwrap();
    assert_eq!(serde_json::from_str::<libraries::models::Member>(&mem_json).unwrap(), mem);

    // Lifecycle models projection
    let patch = lifecycle::models::Patch { name: Some("Alice".into()) };
    let patch_json = serde_json::to_string(&patch).unwrap();
    assert_eq!(serde_json::from_str::<lifecycle::models::Patch>(&patch_json).unwrap(), patch);
}
