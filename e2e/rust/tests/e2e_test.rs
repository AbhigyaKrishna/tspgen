use ::futures_util::StreamExt;
use ::std::collections::BTreeMap;
use ::std::sync::Arc;
use tspgen_e2e_rust::generated::{bignumbers, features, petstore, secure, versioned};

// ---------------------------------------------------------------------------
// PetStore live Axum + Actix Web server roundtrips with reqwest + ureq clients
// ---------------------------------------------------------------------------

struct TestPets;

#[::async_trait::async_trait]
impl petstore::axum_server::PetsService for TestPets {
    async fn list(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        limit: Option<i32>,
        tags: Option<Vec<String>>,
        species: Option<petstore::models::Species>,
        _born_after: Option<String>,
    ) -> Result<Vec<petstore::models::Pet>, petstore::models::runtime::ApiError> {
        let mut pet = sample_pet(1, "Fido");
        if let Some(sp) = species {
            pet.species = sp;
        }
        pet.tags = tags;
        let count = limit.unwrap_or(1).max(0) as usize;
        Ok(vec![pet; count])
    }

    async fn get(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        pet_id: i64,
        trace: Option<String>,
    ) -> Result<petstore::models::Pet, petstore::models::runtime::ApiError> {
        if pet_id == 404 {
            return Err(petstore::models::runtime::ApiError::not_found("pet not found"));
        }
        let mut pet = sample_pet(pet_id, &format!("Pet-{pet_id}"));
        pet.tags = trace.map(|t| vec![t]);
        Ok(pet)
    }

    async fn create(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        pet: petstore::models::Pet,
    ) -> Result<petstore::models::runtime::Reply<petstore::models::Pet>, petstore::models::runtime::ApiError> {
        Ok(petstore::models::runtime::Reply::new(201, pet).with_header("Location", "/pets/9"))
    }

    async fn remove(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        _pet_id: i64,
    ) -> Result<(), petstore::models::runtime::ApiError> {
        Ok(())
    }

    async fn latest(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        dates: Vec<String>,
    ) -> Result<String, petstore::models::runtime::ApiError> {
        Ok(dates.into_iter().last().unwrap_or_default())
    }
}

struct TestUploads;

fn receipt_from_parts(
    caption: String,
    rating: Option<i32>,
    pet_name: String,
    photo: &petstore::models::runtime::ApiFile,
    extras: &[petstore::models::runtime::ApiFile],
) -> petstore::models::UploadReceipt {
    let mut files = vec![format!(
        "photo:{}:{}:{}",
        photo.filename.as_deref().unwrap_or(""),
        photo.content_type,
        String::from_utf8_lossy(&photo.contents),
    )];
    for f in extras {
        files.push(format!(
            "extras:{}:{}:{}",
            f.filename.as_deref().unwrap_or(""),
            f.content_type,
            String::from_utf8_lossy(&f.contents),
        ));
    }
    petstore::models::UploadReceipt {
        caption,
        rating,
        pet_name,
        files,
    }
}

#[::async_trait::async_trait]
impl petstore::axum_server::UploadsService for TestUploads {
    async fn buffered(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        body: petstore::models::UploadsBufferedForm,
    ) -> Result<petstore::models::UploadReceipt, petstore::models::runtime::ApiError> {
        Ok(receipt_from_parts(body.caption, body.rating, body.pet.name, &body.photo, &body.extras))
    }

    async fn streaming(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        body: petstore::models::UploadsStreamingForm,
    ) -> Result<petstore::models::UploadReceipt, petstore::models::runtime::ApiError> {
        Ok(receipt_from_parts(body.caption, body.rating, body.pet.name, &body.photo, &body.extras))
    }

    async fn raw(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        body: petstore::models::UploadsRawForm,
    ) -> Result<petstore::models::UploadReceipt, petstore::models::runtime::ApiError> {
        Ok(receipt_from_parts(body.caption, body.rating, body.pet.name, &body.photo, &body.extras))
    }

    async fn file(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        file: petstore::models::runtime::ApiFile,
    ) -> Result<petstore::models::FileReceipt, petstore::models::runtime::ApiError> {
        Ok(petstore::models::FileReceipt {
            filename: file.filename,
            content_type: Some(file.content_type),
            text: String::from_utf8_lossy(&file.contents).to_string(),
        })
    }

    async fn file_stream(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        file: petstore::models::runtime::ApiFile,
    ) -> Result<petstore::models::FileReceipt, petstore::models::runtime::ApiError> {
        Ok(petstore::models::FileReceipt {
            filename: file.filename,
            content_type: Some(file.content_type),
            text: String::from_utf8_lossy(&file.contents).to_string(),
        })
    }
}

struct TestFeed;

#[::async_trait::async_trait]
impl petstore::axum_server::FeedService for TestFeed {
    async fn watch(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        _fail: Option<i32>,
        _endless: Option<bool>,
    ) -> Result<
        petstore::axum_server::ApiStream<petstore::models::runtime::SseEvent<petstore::models::FeedWatchEvent>>,
        petstore::models::runtime::ApiError,
    > {
        let events = vec![
            Ok(petstore::models::runtime::SseEvent::new(petstore::models::FeedWatchEvent::Added(sample_pet(7, "Luna")))
                .with_id("1")),
            Ok(petstore::models::runtime::SseEvent::new(petstore::models::FeedWatchEvent::Note("hello".to_string()))
                .with_id("2")),
            Ok(petstore::models::runtime::SseEvent::new(petstore::models::FeedWatchEvent::Message("[done]".to_string()))
                .with_id("3")),
        ];
        Ok(Box::pin(::futures_util::stream::iter(events)))
    }

    async fn watch_plugin(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        _filter: petstore::models::FeedFilter,
    ) -> Result<
        petstore::axum_server::ApiStream<petstore::models::runtime::SseEvent<petstore::models::FeedWatchPluginEvent>>,
        petstore::models::runtime::ApiError,
    > {
        Ok(Box::pin(::futures_util::stream::empty()))
    }

    async fn raw(
        &self,
        _ctx: &petstore::models::runtime::RequestContext,
        count: i32,
    ) -> Result<
        petstore::axum_server::ApiStream<petstore::models::runtime::SseEvent<String>>,
        petstore::models::runtime::ApiError,
    > {
        let items: Vec<_> = (1..=count)
            .map(|i| Ok(petstore::models::runtime::SseEvent::new(format!("msg-{i}")).with_id(i.to_string())))
            .collect();
        Ok(Box::pin(::futures_util::stream::iter(items)))
    }
}

fn sample_pet(id: i64, name: &str) -> petstore::models::Pet {
    petstore::models::Pet {
        id,
        name: name.to_string(),
        species: petstore::models::Species::Dog,
        tags: Some(vec!["friendly".to_string()]),
        born_at: Some("2025-01-01T00:00:00Z".to_string()),
        weight: Some(4.5),
    }
}

async fn start_axum(router: ::axum::Router) -> String {
    let listener = ::tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    ::tokio::spawn(async move {
        let _ = ::axum::serve(listener, router).await;
    });
    format!("http://{addr}")
}

#[::tokio::test]
async fn axum_server_roundtrips_with_reqwest_and_ureq() {
    let dispatcher = Arc::new(petstore::axum_server::ApiDispatcher::new(
        Arc::new(TestPets),
        Arc::new(petstore::axum_server::MockToysService),
        Arc::new(petstore::axum_server::MockAccessoriesService),
        Arc::new(TestUploads),
        Arc::new(TestFeed),
    ));
    let base_url = start_axum(petstore::axum_server::router(dispatcher)).await;

    // 1. Async reqwest client
    let reqwest_client = petstore::reqwest_client::PetStoreClient::builder(&base_url).build();
    let list = reqwest_client
        .pets()
        .list(Some(2), Some(vec!["a".to_string(), "b".to_string()]), Some(petstore::models::Species::Cat), None)
        .await
        .unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].species, petstore::models::Species::Cat);
    assert_eq!(list[0].tags.as_deref(), Some(&["a".to_string(), "b".to_string()][..]));

    let got = reqwest_client.pets().get(42, Some("trace-1".to_string())).await.unwrap();
    assert_eq!(got.id, 42);
    assert_eq!(got.tags.as_deref(), Some(&["trace-1".to_string()][..]));

    let err = reqwest_client.pets().get(404, None).await.unwrap_err();
    assert_eq!(err.status, 404);

    let created = reqwest_client.pets().create(sample_pet(9, "Bolt")).await.unwrap();
    assert_eq!(created.status, 201);
    assert_eq!(created.body.name, "Bolt");
    assert_eq!(created.header("location"), Some("/pets/9"));

    reqwest_client.pets().remove(9).await.unwrap();

    // File upload
    let file_res = reqwest_client
        .uploads()
        .file(petstore::models::runtime::ApiFile::new("doc.txt", "text/plain", b"hello rust".to_vec()))
        .await
        .unwrap();
    assert_eq!(file_res.filename.as_deref(), Some("doc.txt"));
    assert_eq!(file_res.text, "hello rust");

    // Multipart upload (text + int + JSON + file parts!)
    let mp_res = reqwest_client
        .uploads()
        .buffered(petstore::models::UploadsBufferedForm {
            caption: "cute".to_string(),
            rating: Some(5),
            pet: sample_pet(3, "Milo"),
            photo: petstore::models::runtime::ApiFile::new("pic.txt", "text/plain", b"IMG".to_vec()),
            extras: vec![petstore::models::runtime::ApiFile::new("extra.txt", "text/plain", b"X".to_vec())],
        })
        .await
        .unwrap();
    assert_eq!(mp_res.caption, "cute");
    assert_eq!(mp_res.rating, Some(5));
    assert_eq!(mp_res.pet_name, "Milo");
    assert_eq!(mp_res.files.len(), 2);

    // Typed SSE streaming with reqwest
    let mut sse = reqwest_client.feed().watch(None, None).await.unwrap();
    let ev1 = sse.next().await.unwrap().unwrap();
    assert_eq!(ev1.id.as_deref(), Some("1"));
    match ev1.data {
        petstore::models::FeedWatchEvent::Added(p) => assert_eq!(p.name, "Luna"),
        other => panic!("unexpected SSE event: {other:?}"),
    }
    let ev2 = sse.next().await.unwrap().unwrap();
    match ev2.data {
        petstore::models::FeedWatchEvent::Note(msg) => assert_eq!(msg, "hello"),
        other => panic!("unexpected SSE event: {other:?}"),
    }

    // 2. Blocking ureq client (on spawn_blocking)
    let ureq_url = base_url.clone();
    ::tokio::task::spawn_blocking(move || {
        let ureq_client = petstore::ureq_client::PetStoreClient::builder(&ureq_url).build();
        let pet = ureq_client.pets().get(11, Some("sync".to_string())).unwrap();
        assert_eq!(pet.id, 11);
        assert_eq!(pet.tags.as_deref(), Some(&["sync".to_string()][..]));

        let created = ureq_client.pets().create(sample_pet(12, "Rex")).unwrap();
        assert_eq!(created.status, 201);
        assert_eq!(created.body.name, "Rex");

        // Blocking untyped SSE iterator via ureq
        let raw_events: Vec<_> = ureq_client
            .feed()
            .raw(3)
            .unwrap()
            .map(|r| r.unwrap().data)
            .collect();
        assert_eq!(raw_events, vec!["msg-1", "msg-2", "msg-3"]);
    })
    .await
    .unwrap();
}

#[::tokio::test]
async fn actix_web_server_roundtrips_with_reqwest_and_ureq() {
    let listener = ::std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = ::actix_web::HttpServer::new(|| {
        ::actix_web::App::new().configure(petstore::actix_server::configure_mock)
    })
    .listen(listener)
    .unwrap()
    .run();
    let handle = server.handle();
    ::tokio::spawn(server);

    let base_url = format!("http://{addr}");

    // reqwest -> Actix Web
    let rq = petstore::reqwest_client::PetStoreClient::builder(&base_url).build();
    let pet = rq.pets().get(1, None).await.unwrap();
    assert_eq!(pet.name, "sample");

    // ureq -> Actix Web
    let ureq_url = base_url.clone();
    ::tokio::task::spawn_blocking(move || {
        let uq = petstore::ureq_client::PetStoreClient::builder(&ureq_url).build();
        let toys = uq.toys().list().unwrap();
        assert!(toys.is_empty());
    })
    .await
    .unwrap();

    handle.stop(false).await;
}

// ---------------------------------------------------------------------------
// Exact BigInt & Decimal roundtrips (zero f64 rounding)
// ---------------------------------------------------------------------------

struct ExactAccountService;

#[::async_trait::async_trait]
impl bignumbers::axum_server::AccountsService for ExactAccountService {
    async fn read(
        &self,
        _ctx: &bignumbers::models::runtime::RequestContext,
        id: i64,
        _after: Option<i64>,
        _total: Option<i64>,
    ) -> Result<bignumbers::models::Account, bignumbers::models::runtime::ApiError> {
        Ok(sample_account(id))
    }

    async fn create(
        &self,
        _ctx: &bignumbers::models::runtime::RequestContext,
        account: bignumbers::models::Account,
    ) -> Result<bignumbers::models::runtime::Reply<bignumbers::models::Account>, bignumbers::models::runtime::ApiError> {
        account.validate()?;
        let id = account.id;
        Ok(bignumbers::models::runtime::Reply::new(201, account).with_header("x-id", id.to_string()))
    }

    async fn count(
        &self,
        _ctx: &bignumbers::models::runtime::RequestContext,
    ) -> Result<i64, bignumbers::models::runtime::ApiError> {
        Ok(9007199254740993_i64)
    }
}

fn sample_account(id: i64) -> bignumbers::models::Account {
    bignumbers::models::Account {
        id,
        balance: bignumbers::models::runtime::Decimal::new("12345678901234567890.1234567890123456789"),
        ratio: bignumbers::models::runtime::Decimal::new("0.0000000000000000001"),
        total: bignumbers::models::runtime::BigInt::new("999999999999999999999999999999999999"),
        count: u64::MAX,
        ids: vec![9007199254740993_i64],
        limits: BTreeMap::from([("max".to_string(), 9007199254740995_i64)]),
        code: 9007199254740993_i64,
        small: 42,
        share: Some(0.5),
    }
}

#[::tokio::test]
async fn exact_bigint_and_decimal_roundtrip() {
    let disp = Arc::new(bignumbers::axum_server::ApiDispatcher::new(Arc::new(ExactAccountService)));
    let base_url = start_axum(bignumbers::axum_server::router(disp)).await;
    let client = bignumbers::reqwest_client::BigNumbersClient::builder(&base_url).build();

    let account = sample_account(9007199254740993_i64);
    let raw_json = ::serde_json::to_string(&account).unwrap();
    // Exact unquoted JSON numbers on wire, and @encode(string) code as JSON string!
    assert!(raw_json.contains("12345678901234567890.1234567890123456789"));
    assert!(raw_json.contains("999999999999999999999999999999999999"));
    assert!(!raw_json.contains("\"12345678901234567890.1234567890123456789\""));
    assert!(raw_json.contains("\"code\":\"9007199254740993\""));

    let created = client.accounts().create(account.clone()).await.unwrap();
    assert_eq!(created.status, 201);
    assert_eq!(created.body, account);
    assert_eq!(client.accounts().count().await.unwrap(), 9007199254740993_i64);
}

// ---------------------------------------------------------------------------
// API Version header send + server 400 enforcement
// ---------------------------------------------------------------------------

struct VersionedBooks;

#[::async_trait::async_trait]
impl versioned::axum_server::BooksService for VersionedBooks {
    async fn list(
        &self,
        _ctx: &versioned::models::runtime::RequestContext,
        _limit: Option<i32>,
        _genre: Option<versioned::models::Genre>,
    ) -> Result<versioned::models::Page<versioned::models::Book>, versioned::models::runtime::ApiError> {
        Ok(versioned::models::Page {
            items: vec![],
            next: None,
        })
    }

    async fn get(
        &self,
        _ctx: &versioned::models::runtime::RequestContext,
        id: i64,
    ) -> Result<versioned::models::Book, versioned::models::runtime::ApiError> {
        Ok(versioned::models::Book {
            id,
            title: "The Rust Book".to_string(),
            genre: versioned::models::Genre::Fiction,
            isbn: Some("978-1718503106".to_string()),
            author: Some("Steve Klabnik".to_string()),
            pages: 560,
        })
    }

    async fn reviews(
        &self,
        _ctx: &versioned::models::runtime::RequestContext,
        _id: i64,
    ) -> Result<Vec<versioned::models::Review>, versioned::models::runtime::ApiError> {
        Ok(vec![])
    }
}

#[::tokio::test]
async fn versioned_api_header_enforced() {
    let disp = Arc::new(versioned::axum_server::ApiDispatcher::new(Arc::new(VersionedBooks)));
    let base_url = start_axum(versioned::axum_server::router(disp)).await;

    let ok_client = versioned::reqwest_client::LibraryClient::builder(&base_url).build();
    let book = ok_client.books().get(1).await.unwrap();
    assert_eq!(book.title, "The Rust Book");

    let bad_client = versioned::reqwest_client::LibraryClient::builder(&base_url)
        .api_version("1999-01-01")
        .build();
    let err = bad_client.books().get(1).await.unwrap_err();
    assert_eq!(err.status, 400);
}

// ---------------------------------------------------------------------------
// Authentication (@useAuth) verification + WWW-Authenticate 401
// ---------------------------------------------------------------------------

struct StrictBearerAuth;

#[::async_trait::async_trait]
impl secure::axum_server::Authenticator for StrictBearerAuth {
    async fn authenticate(
        &self,
        scheme: &secure::models::runtime::AuthScheme,
        ctx: &mut secure::models::runtime::RequestContext,
    ) -> Result<bool, secure::models::runtime::ApiError> {
        if scheme.kind == "bearer" && ctx.bearer_token() == Some("secret-token") {
            ctx.principal = Some("alice".to_string());
            return Ok(true);
        }
        Ok(false)
    }
}

fn greet(msg: impl Into<String>) -> secure::models::Greeting {
    secure::models::Greeting { message: msg.into() }
}

struct StubSecure;
#[::async_trait::async_trait]
impl secure::axum_server::SecureService for StubSecure {
    async fn secret(&self, ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet(ctx.principal.clone().unwrap_or_default()))
    }
    async fn open(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("open"))
    }
    async fn optional(&self, ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet(ctx.principal.clone().unwrap_or_else(|| "anon".to_string())))
    }
    async fn either(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("either"))
    }
    async fn both(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("both"))
    }
}
struct StubPartner;
#[::async_trait::async_trait]
impl secure::axum_server::PartnerService for StubPartner {
    async fn list(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("partner"))
    }
    async fn bearer(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("bearer"))
    }
}
struct StubLobby;
#[::async_trait::async_trait]
impl secure::axum_server::LobbyService for StubLobby {
    async fn index(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("lobby"))
    }
    async fn members(&self, ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet(ctx.principal.clone().unwrap_or_default()))
    }
}
struct StubItems;
#[::async_trait::async_trait]
impl secure::axum_server::ItemsService for StubItems {
    async fn list(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("items"))
    }
    async fn create(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("created"))
    }
    async fn purge(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("purged"))
    }
}
struct StubSigned;
#[::async_trait::async_trait]
impl secure::axum_server::SignedService for StubSigned {
    async fn either(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("signed-either"))
    }
    async fn only(&self, _ctx: &secure::models::runtime::RequestContext) -> Result<secure::models::Greeting, secure::models::runtime::ApiError> {
        Ok(greet("signed-only"))
    }
}
struct StubStream;
#[::async_trait::async_trait]
impl secure::axum_server::StreamService for StubStream {
    async fn ticks(
        &self,
        _ctx: &secure::models::runtime::RequestContext,
    ) -> Result<secure::axum_server::ApiStream<secure::models::runtime::SseEvent<secure::models::StreamTicksEvent>>, secure::models::runtime::ApiError> {
        Ok(Box::pin(::futures_util::stream::empty()))
    }
    async fn ticks_plugin(
        &self,
        _ctx: &secure::models::runtime::RequestContext,
    ) -> Result<secure::axum_server::ApiStream<secure::models::runtime::SseEvent<secure::models::StreamTicksPluginEvent>>, secure::models::runtime::ApiError> {
        Ok(Box::pin(::futures_util::stream::empty()))
    }
}

#[::tokio::test]
async fn bearer_auth_enforced_and_optional_auth_admitted() {
    let disp = Arc::new(
        secure::axum_server::ApiDispatcher::new(
            Arc::new(StubSecure),
            Arc::new(StubPartner),
            Arc::new(StubLobby),
            Arc::new(StubItems),
            Arc::new(StubSigned),
            Arc::new(StubStream),
        )
        .with_authenticator(Arc::new(StrictBearerAuth)),
    );
    let base_url = start_axum(secure::axum_server::router(disp)).await;

    let authed = secure::reqwest_client::SecureStoreClient::builder(&base_url)
        .bearer_auth("secret-token")
        .build();
    assert_eq!(authed.secure().secret().await.unwrap().message, "alice");

    let wrong = secure::reqwest_client::SecureStoreClient::builder(&base_url)
        .bearer_auth("wrong")
        .build();
    let err = wrong.secure().secret().await.unwrap_err();
    assert_eq!(err.status, 401);
    assert_eq!(err.headers.get("www-authenticate").map(|s| s.as_str()), Some("Bearer"));

    let anon = secure::reqwest_client::SecureStoreClient::builder(&base_url).build();
    assert_eq!(anon.secure().open().await.unwrap().message, "open");
    assert_eq!(anon.secure().optional().await.unwrap().message, "anon");
    assert_eq!(anon.lobby().index().await.unwrap().message, "lobby");
}

// ---------------------------------------------------------------------------
// Features: enum-unknown, extra: "allow", discriminated models, validation
// ---------------------------------------------------------------------------

#[test]
fn features_enum_unknown_extra_allow_and_validation() {
    // Unknown enum value preserved & re-encoded
    let raw = r#""future_species""#;
    let decoded: features::models::Species = ::serde_json::from_str(raw).unwrap();
    assert!(decoded.is_unknown());
    assert_eq!(::serde_json::to_string(&decoded).unwrap(), raw);

    // Discriminated Toy hierarchy roundtrip + validation
    let ball = features::models::Toy::Ball(features::models::Ball {
        kind: "ball".to_string(),
        label: "bouncy".to_string(),
        bounce: Some(5),
        extra_properties: BTreeMap::from([("color".to_string(), ::serde_json::json!("red"))]),
    });
    ball.validate().unwrap();
    let json = ::serde_json::to_string(&ball).unwrap();
    let back: features::models::Toy = ::serde_json::from_str(&json).unwrap();
    assert_eq!(back, ball);

    // Validation catches minLength violation
    let invalid = features::models::Ball {
        kind: "ball".to_string(),
        label: "x".to_string(),
        bounce: None,
        extra_properties: BTreeMap::new(),
    };
    assert!(invalid.validate().is_err());
}
