use super::*;

#[test]
fn bangumi_binding_lookup_does_not_depend_on_primary_or_intro_language() {
    let mut detail = MetadataDetail { description: Some("已有中文简介".into()), description_lang: Some("zh-Hans".into()), ..Default::default() };
    for primary in [Sources::Vndb, Sources::Nextmoe, Sources::TwoDfan] {
        assert!(needs_supplement(&detail, primary, Sources::Bangumi, &[primary, Sources::Bangumi]));
        assert!(!needs_supplement(&detail, primary, Sources::Bangumi, &[primary]));
    }
    detail.bangumi_id = Some("12".into());
    assert!(!needs_supplement(&detail, Sources::Vndb, Sources::Bangumi, &[Sources::Vndb, Sources::Bangumi]));
    detail.bangumi_id = Some("  ".into());
    assert!(needs_supplement(&detail, Sources::Nextmoe, Sources::Bangumi, &[Sources::Nextmoe, Sources::Bangumi]));
}

#[tokio::test]
async fn description_choices_skip_disabled_and_primary_sources_without_requests() {
    let detail = MetadataDetail { provider: Some(Provider::Vndb), title: "No network should occur".into(), ..Default::default() };
    assert!(supplementary_description(&detail, Sources::Bangumi, &[Sources::Vndb], None, false).await.is_none());
    assert!(supplementary_description(&detail, Sources::Vndb, &[Sources::Vndb], None, false).await.is_none());
    assert!(supplementary_description(&detail, Sources::Nextmoe, &[Sources::Vndb, Sources::Nextmoe], None, true).await.is_none());
}

#[tokio::test]
#[ignore = "read-only VNDB and Bangumi description choice lookup; run explicitly"]
async fn manual_confirmation_keeps_vndb_and_bangumi_description_choices() {
    let detail = resolve_detail_with_choices(Sources::Vndb, "v4", None, &[Sources::Vndb, Sources::Bangumi], true).await.unwrap();
    assert_eq!(detail.provider, Some(Provider::Vndb));
    assert_eq!(detail.description_source, Some(Provider::Bangumi));
    assert!(detail.description_options.iter().any(|option| option.source == Some(Provider::Vndb) && option.language.as_deref() == Some("en") && !option.text.is_empty()));
    assert!(detail.description_options.iter().any(|option| option.source == Some(Provider::Bangumi) && option.language.as_deref() == Some("zh-Hans") && !option.text.is_empty()));
    println!("Manual VNDB v4 description choices: {:?}", detail.description_options.iter().map(|o| (&o.source, &o.language)).collect::<Vec<_>>());
}

#[tokio::test]
#[ignore = "read-only VNDB and Bangumi network lookup; run explicitly"]
async fn vndb_import_borrows_bangumi_intro_without_nextmoe() {
    let detail = resolve_detail(Sources::Vndb, "v4", None, &[Sources::Vndb, Sources::Bangumi]).await.unwrap();
    assert_eq!(detail.provider, Some(Provider::Vndb));
    assert_eq!(detail.vndb_id.as_deref(), Some("v4"));
    assert!(detail.bangumi_id.as_deref().is_some_and(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit())));
    assert!(merge::has_chinese_description(&detail));
    assert_eq!(detail.description_source, Some(Provider::Bangumi));
    assert!(detail.attribution.as_deref().unwrap_or_default().contains("Bangumi"));
    println!("VNDB v4: description source={:?}, language={:?}, characters={}", detail.description_source, detail.description_lang, detail.description.unwrap_or_default().chars().count());
}

#[tokio::test]
async fn autofetch_preserves_curated_fields_and_zero_rating() {
    let db = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(include_str!("../../../migrations/0001_init.sql")).execute(&db).await.unwrap();
    sqlx::raw_sql(include_str!("../../../migrations/0005_twodfan_topics.sql")).execute(&db).await.unwrap();
    sqlx::query("INSERT INTO games(id,title,install_path,created_at,updated_at,rating,developer) VALUES(1,'手动标题','test','now','now',0,' ')").execute(&db).await.unwrap();
    let detail = MetadataDetail { title: "上游标题".into(), developer: Some("社团".into()), rating: Some(9.0), ..Default::default() };
    apply_missing_detail(&db, 1, &detail, &fields(&["title", "developer", "rating"]), TitlePreference::Source).await.unwrap();
    let row: (String, String, f64) = sqlx::query_as("SELECT title,developer,CAST(rating AS REAL) FROM games WHERE id=1").fetch_one(&db).await.unwrap();
    assert_eq!(row, ("手动标题".into(), "社团".into(), 0.0));
}

#[tokio::test]
async fn enabled_sources_filter_all_entry_points_and_disabled_default() {
    let db = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
    sqlx::query("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)").execute(&db).await.unwrap();
    assert_eq!(enabled_sources(&db).await.unwrap(), ALL_SOURCES);
    sqlx::query("INSERT INTO settings VALUES('metadata_enabled_sources', '[\"bangumi\",\"2dfan\",\"unknown\",\"bangumi\"]')").execute(&db).await.unwrap();
    let enabled = enabled_sources(&db).await.unwrap();
    assert_eq!(enabled, vec![Sources::Bangumi, Sources::TwoDfan]);
    assert_eq!(requested_sources(&[], &enabled).unwrap(), enabled);
    assert_eq!(requested_sources(&fields(&["nextmoe", "2dfan"]), &enabled).unwrap(), vec![Sources::TwoDfan]);
    assert!(requested_sources(&fields(&["vndb"]), &enabled).is_err());
    assert_eq!(source_preference(&db).await.unwrap(), Provider::Bangumi);
    for invalid in ["[]", "broken", "{}", "[\"unknown\"]"] {
        sqlx::query("UPDATE settings SET value = ? WHERE key = 'metadata_enabled_sources'").bind(invalid).execute(&db).await.unwrap();
        assert!(enabled_sources(&db).await.unwrap().is_empty());
        assert!(requested_sources(&[], &enabled_sources(&db).await.unwrap()).is_err());
    }
}

fn source_candidate(provider: Provider, title: &str) -> MetadataCandidate {
    MetadataCandidate { provider, external_id: provider.as_str().into(), title: title.into(), original_title: None,
        aliases: vec![], release_date: None, cover_url: None, rating: None, source_label: provider.as_str().into() }
}

#[test]
fn retry_context_rechecks_aliases_but_excludes_disabled_and_requeried_sources() {
    let mut web = source_candidate(Provider::TwoDfan, "サノバウィッチ");
    web.release_date = Some("2015-02-27".into());
    let mut api = source_candidate(Provider::Vndb, "魔女的夜宴");
    api.original_title = Some("サノバウィッチ".into());
    api.release_date = web.release_date.clone();
    let enabled = [Sources::Vndb, Sources::TwoDfan];
    for (fresh, cached, wanted) in [(api.clone(), web.clone(), Sources::Vndb), (web.clone(), api.clone(), Sources::TwoDfan)] {
        let mut candidates = vec![fresh];
        append_search_context(&mut candidates, vec![cached], &enabled, &[wanted]);
        let result = candidates.iter().find(|c| c.provider == Provider::TwoDfan).unwrap();
        assert!(result.aliases.contains(&"魔女的夜宴".to_string()));
    }
    let mut candidates = vec![api.clone()];
    append_search_context(&mut candidates, vec![web], &[Sources::Vndb], &[Sources::Vndb]);
    assert_eq!(candidates.len(), 1, "disabled providers cannot enter retry context");
    let mut stale = api.clone(); stale.external_id = "stale".into();
    append_search_context(&mut candidates, vec![stale], &enabled, &[Sources::Vndb]);
    assert_eq!(candidates.len(), 1, "cached data cannot replace a provider being retried");
}

#[tokio::test]
async fn default_source_setting_drives_search_recommendations_and_missing_source_falls_back() {
    let db = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
    sqlx::query("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)").execute(&db).await.unwrap();
    assert_eq!(source_preference(&db).await.unwrap(), Provider::Vndb);
    sqlx::query("INSERT INTO settings VALUES('metadata_default_source','2dfan')").execute(&db).await.unwrap();
    let preferred = source_preference(&db).await.unwrap();
    assert_eq!(preferred, Provider::TwoDfan);
    let result = search_result("CLANNAD", vec![source_candidate(Provider::Vndb,"CLANNAD"), source_candidate(Provider::TwoDfan,"CLANNAD")], vec![], preferred);
    assert_eq!(result.candidates[0].provider, Provider::TwoDfan);
    assert_eq!(result.automatic_candidates[0].provider, Provider::TwoDfan);
    assert!(serde_json::to_value(&result).unwrap()["automaticCandidates"].is_array());

    let result = search_result("CLANNAD", vec![source_candidate(Provider::Bangumi,"CLANNAD")],
        vec![ProviderError { provider: preferred, message: "request failed".into() }], preferred);
    assert_eq!(result.automatic_candidates[0].provider, Provider::Bangumi);
    assert_eq!(result.errors.len(), 1);
    let weak = search_result("CLANNAD", vec![source_candidate(preferred,"CLANNAD -Happy Birthday-")], vec![], preferred);
    assert_eq!(weak.candidates.len(), 1);
    assert!(weak.automatic_candidates.is_empty());
}

#[tokio::test]
#[ignore = "downloads a live 2DFan cover"]
async fn twodfan_cover_cache_downloads_a_decodable_image() {
    let root = std::env::temp_dir().join(format!("koipage-2dfan-cover-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let detail = twodfan::detail("21").await.unwrap();
    let result = cache_cover(detail.cover_url.as_deref().unwrap(), &root).await;
    if let Ok(path) = &result {
        let bytes = std::fs::read(path).unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert!(decoded.width() > 0 && decoded.height() > 0);
        std::fs::remove_file(path).unwrap();
    }
    std::fs::remove_dir(root).unwrap();
    result.unwrap();
}

#[tokio::test]
async fn applying_metadata_rounds_rating_to_hundredths() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1)
        .connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(include_str!("../../../migrations/0001_init.sql"))
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO games (id, title, install_path, created_at, updated_at, rating) VALUES (1, 'Test', 'decimal', 'now', 'now', 8)")
        .execute(&pool).await.unwrap();
    let detail = MetadataDetail { rating: Some(8.725), ..Default::default() };
    apply_detail(&pool, 1, &detail, &fields(&["rating"]), None, TitlePreference::Source).await.unwrap();
    let rating: Option<f64> = sqlx::query_scalar("SELECT rating FROM games WHERE id = 1")
        .fetch_one(&pool).await.unwrap();
    assert_eq!(rating, Some(8.73));
    apply_detail(&pool, 1, &MetadataDetail::default(), &fields(&["rating"]), None, TitlePreference::Source).await.unwrap();
    let rating: Option<f64> = sqlx::query_scalar("SELECT rating FROM games WHERE id = 1")
        .fetch_one(&pool).await.unwrap();
    assert_eq!(rating, Some(8.73));
}

#[tokio::test]
async fn nsfw_flag_is_saved_to_settings_without_a_schema_change() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1)
        .connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(include_str!("../../../migrations/0001_init.sql"))
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO games (id, title, install_path, created_at, updated_at) VALUES (1, 'Test', 'nsfw', 'now', 'now')")
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO settings(key,value) VALUES('game_nsfw:1','0')")
        .execute(&pool).await.unwrap();
    let value = |pool: sqlx::Pool<sqlx::Sqlite>| async move {
        sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = 'game_nsfw_source:1'")
            .fetch_optional(&pool).await.unwrap()
    };
    apply_detail(&pool, 1, &MetadataDetail { nsfw: Some(true), ..Default::default() },
        &fields(&["rating"]), None, TitlePreference::Source).await.unwrap();
    assert_eq!(value(pool.clone()).await.as_deref(), Some("1"));
    // A provider that does not know the age flag must not erase a known answer.
    apply_detail(&pool, 1, &MetadataDetail::default(), &fields(&["rating"]), None,
        TitlePreference::Source).await.unwrap();
    assert_eq!(value(pool.clone()).await.as_deref(), Some("1"));
    apply_detail(&pool, 1, &MetadataDetail { nsfw: Some(false), ..Default::default() },
        &fields(&["rating"]), None, TitlePreference::Source).await.unwrap();
    assert_eq!(value(pool.clone()).await.as_deref(), Some("1"), "later providers cannot erase known adult classification");
    assert_eq!(sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key='game_nsfw:1'")
        .fetch_one(&pool).await.unwrap(), "0", "provider classification preserves manual flag");
}

fn fields(names: &[&str]) -> Vec<String> {
    names.iter().map(|n| n.to_string()).collect()
}

/// The regression test for a data-loss bug found in review: the first version
/// of `metadata_apply` bound NULL for every accepted field, so accepting a
/// field the provider had no value for wiped the user's own data.
#[test]
fn absent_provider_values_are_skipped_not_bound_as_null() {
    let detail = MetadataDetail {
        title: "CLANNAD".to_string(),
        // These are all absent upstream...
        title_original: None,
        developer: None,
        release_date: None,
        description: None,
        vndb_id: None,
        bangumi_id: None,
        ..Default::default()
    };
    // ...but the caller accepted all of them.
    let accepted = fields(&[
        "title",
        "original_title",
        "developer",
        "release_date",
        "description",
        "vndb_id",
        "bangumi_id",
    ]);

    let columns = text_columns(&detail, &accepted, TitlePreference::Chinese).expect("title is present");

    assert_eq!(
        columns.len(),
        1,
        "only the present field should be written, got {columns:?}"
    );
    assert_eq!(columns[0].0, "title");
}

#[test]
fn blank_strings_count_as_absent() {
    let detail = MetadataDetail {
        title: "T".to_string(),
        developer: Some("   ".to_string()),
        description: Some(String::new()),
        ..Default::default()
    };
    let columns =
        text_columns(&detail, &fields(&["developer", "description"]), TitlePreference::Chinese).expect("no title wanted");
    assert!(
        columns.is_empty(),
        "whitespace and empty strings must not be written, got {columns:?}"
    );
}

#[test]
fn only_requested_fields_are_written() {
    let detail = MetadataDetail {
        title: "T".to_string(),
        developer: Some("Key".to_string()),
        description: Some("Desc".to_string()),
        ..Default::default()
    };
    // Caller only accepted the developer.
    let columns = text_columns(&detail, &fields(&["developer"]), TitlePreference::Chinese).expect("ok");
    assert_eq!(columns.len(), 1);
    assert_eq!(columns[0], ("developer", "Key".to_string()));
}

/// Chinese title wins when present, since that is the whole point of
/// consulting NextMoe.
#[test]
fn chinese_title_takes_precedence() {
    let detail = MetadataDetail {
        title: "クラナド".to_string(),
        title_zh: Some("克兰纳德".to_string()),
        ..Default::default()
    };
    let columns = text_columns(&detail, &fields(&["title"]), TitlePreference::Chinese).expect("ok");
    assert_eq!(columns[0], ("title", "克兰纳德".to_string()));
}

#[test]
fn an_empty_title_is_rejected_rather_than_silently_skipped() {
    // A blank title is a caller error, not an absent field: silently writing
    // nothing would leave the user thinking their pick was applied.
    let detail = MetadataDetail {
        title: "   ".to_string(),
        ..Default::default()
    };
    assert!(text_columns(&detail, &fields(&["title"]), TitlePreference::Chinese).is_err());
}

#[test]
fn no_accepted_fields_yields_no_columns() {
    let detail = MetadataDetail {
        title: "T".to_string(),
        developer: Some("Key".to_string()),
        ..Default::default()
    };
    assert!(text_columns(&detail, &[], TitlePreference::Chinese).expect("ok").is_empty());
}

/// The reported bug: VNDB's primary title is often romanised, while the
/// original Japanese title was already fetched. Applying metadata used to
/// write the English name.
#[test]
fn romanised_provider_title_never_wins_over_the_original_title() {
    let detail = MetadataDetail {
        title: "Clannad".to_string(),
        title_zh: None,
        title_original: Some("クラナド".to_string()),
        ..Default::default()
    };

    for preference in [TitlePreference::Chinese, TitlePreference::Japanese] {
        let columns = text_columns(
            &detail,
            &fields(&["title", "original_title"]),
            preference,
        )
        .expect("title exists");
        assert_eq!(
            columns,
            vec![("title", "クラナド".to_string())],
            "the Japanese title becomes the name and must not also be written as 原名 ({preference:?})"
        );
    }

    let source = text_columns(
        &detail,
        &fields(&["title", "original_title"]),
        TitlePreference::Source,
    )
    .expect("title exists");
    assert_eq!(
        source,
        vec![
            ("title", "Clannad".to_string()),
            ("original_title", "クラナド".to_string()),
        ],
        "opting into the source title keeps the previous behaviour"
    );
}

#[test]
fn chinese_preference_keeps_the_japanese_name_as_original_title() {
    let detail = MetadataDetail {
        title: "Clannad".to_string(),
        title_zh: Some("克兰纳德".to_string()),
        title_original: Some("クラナド".to_string()),
        ..Default::default()
    };
    let columns = text_columns(
        &detail,
        &fields(&["title", "original_title"]),
        TitlePreference::Chinese,
    )
    .expect("title exists");
    assert_eq!(
        columns,
        vec![
            ("title", "克兰纳德".to_string()),
            ("original_title", "クラナド".to_string()),
        ]
    );
}

#[tokio::test]
async fn twodfan_id_writes_through_text_columns_and_apply_missing_detail() {
    let db = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(include_str!("../../../migrations/0001_init.sql")).execute(&db).await.unwrap();
    sqlx::raw_sql(include_str!("../../../migrations/0005_twodfan_topics.sql")).execute(&db).await.unwrap();
    sqlx::query("INSERT INTO games(id,title,install_path,created_at,updated_at) VALUES(1,'CLANNAD','test','now','now')").execute(&db).await.unwrap();

    let detail = MetadataDetail {
        provider: Some(Provider::TwoDfan),
        title: "CLANNAD".into(),
        twodfan_id: Some("21".into()),
        ..Default::default()
    };
    let columns = text_columns(&detail, &fields(&["title", "twodfan_id"]), TitlePreference::Chinese).unwrap();
    assert_eq!(columns, vec![("title", "CLANNAD".to_string()), ("twodfan_id", "21".to_string())]);

    apply_missing_detail(&db, 1, &detail, &fields(&["twodfan_id"]), TitlePreference::Chinese).await.unwrap();
    let stored: Option<String> = sqlx::query_scalar("SELECT twodfan_id FROM games WHERE id = 1").fetch_one(&db).await.unwrap();
    assert_eq!(stored.as_deref(), Some("21"));
}

#[test]
fn merge_explicit_id_details_respects_preferred_source() {
    let vndb = MetadataDetail {
        provider: Some(Provider::Vndb),
        external_id: Some("v4".into()),
        title: "Clannad".into(),
        title_original: Some("クラナド".into()),
        vndb_id: Some("v4".into()),
        description: Some("English intro".into()),
        description_lang: Some("en".into()),
        description_source: Some(Provider::Vndb),
        ..Default::default()
    };
    let twodfan = MetadataDetail {
        provider: Some(Provider::TwoDfan),
        external_id: Some("21".into()),
        title: "CLANNAD".into(),
        title_zh: Some("克兰纳德".into()),
        twodfan_id: Some("21".into()),
        description: Some("中文简介".into()),
        description_lang: Some("zh".into()),
        description_source: Some(Provider::TwoDfan),
        ..Default::default()
    };

    let vndb_primary = merge_explicit_id_details(vndb.clone(), twodfan.clone(), Provider::Vndb);
    assert_eq!(vndb_primary.provider, Some(Provider::Vndb));
    assert_eq!(vndb_primary.vndb_id.as_deref(), Some("v4"));
    assert_eq!(vndb_primary.twodfan_id.as_deref(), Some("21"));
    assert_eq!(vndb_primary.description_source, Some(Provider::TwoDfan));

    let twodfan_primary = merge_explicit_id_details(vndb, twodfan, Provider::TwoDfan);
    assert_eq!(twodfan_primary.provider, Some(Provider::TwoDfan));
    assert_eq!(twodfan_primary.vndb_id.as_deref(), Some("v4"));
    assert_eq!(twodfan_primary.twodfan_id.as_deref(), Some("21"));
    assert_eq!(twodfan_primary.description_options.len(), 2);
}

#[tokio::test]
async fn resolve_detail_by_ids_rejects_empty_and_invalid_inputs_before_network() {
    assert!(resolve_detail_by_ids(None, None, Provider::Vndb, None, &[], false).await.is_err());
    assert!(resolve_detail_by_ids(Some("   "), Some(""), Provider::Vndb, None, &[], false).await.is_err());
    assert!(resolve_detail_by_ids(Some("bad-id"), None, Provider::Vndb, None, &[], false).await.is_err());
    assert!(resolve_detail_by_ids(None, Some("v21"), Provider::Vndb, None, &[], false).await.is_err());
}
