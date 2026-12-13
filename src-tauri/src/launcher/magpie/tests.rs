use super::*;

    fn temporary(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "koipage-magpie-{}-{}-{name}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn decodes_magpie_hotkeys() {
        // Values copied from a real Magpie 0.12 `config/v4/config.json`.
        assert_eq!(hotkey_label(3137).as_deref(), Some("Win + Shift + A"));
        assert_eq!(hotkey_label(3140).as_deref(), Some("Win + Shift + D"));
        assert_eq!(hotkey_label(3153).as_deref(), Some("Win + Shift + Q"));
        assert_eq!(hotkey_label(0x0D).as_deref(), Some("Enter"));
        assert_eq!(hotkey_label(0x70).as_deref(), Some("F1"));
        assert_eq!(
            hotkey_label(0x33 | (0x03 << 8)).as_deref(),
            Some("Ctrl + Alt + 3")
        );
        assert_eq!(hotkey_label(0), None);
    }

    #[test]
    fn reads_hotkey_from_magpie_config() {
        let directory = temporary("hotkey");
        let config = directory.join("config.json");
        std::fs::write(&config, r#"{ "shortcuts": { "scale": 3137 } }"#).unwrap();
        assert_eq!(read_hotkey(&config).as_deref(), Some("Win + Shift + A"));

        std::fs::write(&config, "{ not json").unwrap();
        assert_eq!(read_hotkey(&config), None);

        std::fs::write(&config, r#"{ "shortcuts": {} }"#).unwrap();
        assert_eq!(read_hotkey(&config), None);

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn picks_the_newest_config_schema() {
        let directory = temporary("versions");
        for name in ["v3", "v5", "notes"] {
            std::fs::create_dir_all(directory.join(name)).unwrap();
        }
        std::fs::write(directory.join("v3").join("config.json"), "{}").unwrap();
        std::fs::write(directory.join("v5").join("config.json"), "{}").unwrap();
        // A newer folder without a config file must not shadow v5.
        std::fs::create_dir_all(directory.join("v9")).unwrap();
        assert_eq!(
            latest_config(&directory),
            Some(directory.join("v5").join("config.json"))
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn custom_path_requires_an_existing_file() {
        let directory = temporary("custom");
        let exe = directory.join("Magpie.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        assert_eq!(custom_path(Some(exe.to_str().unwrap())), Some(exe.clone()));
        assert_eq!(custom_path(Some("")), None);
        assert_eq!(custom_path(Some("   ")), None);
        assert_eq!(custom_path(None), None);
        assert_eq!(
            custom_path(Some(directory.join("missing.exe").to_str().unwrap())),
            None
        );
        // A directory has no version resource.
        assert_eq!(version_of(&directory), None);
        assert_eq!(version_of(&directory.join("missing.exe")), None);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn bundled_payload_is_complete() {
        let names: Vec<&str> = BUNDLED_FILES.iter().map(|(name, _)| *name).collect();
        assert!(
            BUNDLED_FILES.len() > 150,
            "expected the full effects tree, got {} files",
            BUNDLED_FILES.len()
        );
        for required in [
            "Magpie.exe",
            "Microsoft.UI.Xaml.dll",
            "resources.pri",
            "TouchHelper.exe",
            "Updater.exe",
            "COPYING",
            "NOTICE.txt",
        ] {
            assert!(names.contains(&required), "missing {required}");
        }
        assert!(
            names
                .iter()
                .any(|name| name.starts_with("effects/") && name.ends_with(".hlsl")),
            "missing HLSL effects"
        );
        // Regenerable at runtime, so they must not bloat the executable.
        assert!(!names
            .iter()
            .any(|name| name.starts_with("cache/") || name.starts_with("logs/")));
    }

    #[test]
    fn bundled_release_extracts_once_and_keeps_replacements() {
        let directory = temporary("bundled");
        let exe = extract_to(&directory).unwrap();
        assert_eq!(exe, directory.join("Magpie.exe"));
        assert!(exe.is_file());
        assert!(directory.join("effects").join("Lanczos.hlsl").is_file());
        assert!(directory.join("COPYING").is_file());
        assert!(directory.join("NOTICE.txt").is_file());
        // The embedded release must be the version this build advertises.
        #[cfg(windows)]
        assert_eq!(version_of(&exe).as_deref(), Some(BUNDLED_VERSION));

        // A second pass must not clobber a replaced file...
        let replaced = directory.join("effects").join("Lanczos.hlsl");
        std::fs::write(&replaced, b"user replacement").unwrap();
        extract_to(&directory).unwrap();
        assert_eq!(std::fs::read(&replaced).unwrap(), b"user replacement");
        // ...but a missing file is restored on the next call.
        std::fs::remove_file(&replaced).unwrap();
        extract_to(&directory).unwrap();
        assert!(replaced.is_file());

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn bundled_default_config_is_the_maintainer_setup() {
        let value = default_config_value().unwrap();
        let modes = scaling_modes(&value);
        assert!(modes.len() >= 5, "unexpected default modes: {modes:?}");
        assert!(modes.iter().any(|mode| mode.name == "1k"));
        let index = default_scaling_index(&value).expect("default profile must pick a mode");
        assert!(index < modes.len());
        // Volatile per-machine fields must not ship as defaults.
        assert!(value.get("windowPos").is_none());
        assert!(value.get("updateCheckDate").is_none());
        assert_eq!(
            value["shortcuts"]["scale"].as_u64(),
            Some(3137),
            "the bundled default should keep the Win+Shift+A shortcut"
        );
    }

    #[test]
    fn seeds_default_config_only_when_missing() {
        let directory = temporary("default-config");
        let config = directory.join("v4").join("config.json");

        assert!(write_default_config(&config).unwrap());
        assert!(!scaling_modes(&read_config_value(&config).unwrap()).is_empty());
        assert!(config.parent().unwrap().is_dir());

        // An existing file (produced by Magpie or the user) is never replaced.
        std::fs::write(&config, SAMPLE_CONFIG).unwrap();
        assert!(!write_default_config(&config).unwrap());
        assert_eq!(read_config_value(&config).unwrap()["language"], serde_json::json!("zh"));

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn restores_bundled_default_config_and_keeps_a_backup() {
        let directory = temporary("reset-config");
        let config = directory.join("v4").join("config.json");

        // Nothing to back up on a fresh machine: just write the defaults.
        assert!(restore_default_config(&config).unwrap().is_none());
        assert_eq!(default_scaling_index(&read_config_value(&config).unwrap()), Some(7));

        // A customised config is backed up before being replaced.
        let mut customised = read_config_value(&config).unwrap();
        customised["profiles"][0]["scalingMode"] = serde_json::json!(0);
        std::fs::write(&config, serde_json::to_string_pretty(&customised).unwrap()).unwrap();

        let backup = restore_default_config(&config).unwrap().expect("backup path");
        assert!(backup.is_file());
        assert_eq!(backup.file_name().unwrap(), "config.koipage-before-reset.json");
        assert_eq!(default_scaling_index(&read_config_value(&backup).unwrap()), Some(0));
        assert_eq!(default_scaling_index(&read_config_value(&config).unwrap()), Some(7));
        assert!(!directory.join("v4").join("config.koipage-tmp.json").is_file());

        std::fs::remove_dir_all(directory).unwrap();
    }

    /// Identity helpers: a same-named exe elsewhere must not be mistaken for ours.
    #[test]
    fn normalizes_process_image_paths() {
        // `QueryFullProcessImageNameW` may return the extended-length form.
        assert_eq!(
            normalize_exe_path(Path::new(r"\\?\C:\Tools\Magpie\Magpie.exe")),
            normalize_exe_path(Path::new(r"c:\tools\magpie\magpie.exe"))
        );
        // Forward slashes (as produced by some Windows APIs) compare equal too.
        assert_eq!(
            normalize_exe_path(Path::new("C:/Tools/Magpie/Magpie.exe")),
            normalize_exe_path(Path::new(r"C:\Tools\Magpie\Magpie.exe"))
        );
        assert_ne!(
            normalize_exe_path(Path::new(r"C:\Tools\Magpie\Magpie.exe")),
            normalize_exe_path(Path::new(r"C:\Tools\MagpieAgent\Magpie.exe"))
        );
    }

    #[test]
    fn only_managed_paths_count_as_our_magpie() {
        let managed = vec![PathBuf::from(r"C:\Tools\Magpie\Magpie.exe")];

        let ours = RunningProcess {
            pid: 1,
            path: Some(PathBuf::from(r"\\?\C:\Tools\Magpie\Magpie.exe")),
        };
        assert!(is_ours(&ours, &managed));

        // Another program that also ships a `Magpie.exe` is not ours.
        let foreign = RunningProcess {
            pid: 2,
            path: Some(PathBuf::from(r"C:\Program Files\MagpieAgent\Magpie.exe")),
        };
        assert!(!is_ours(&foreign, &managed));

        // An unreadable path (elevated process) is assumed to be ours on purpose.
        let unknown = RunningProcess { pid: 3, path: None };
        assert!(is_ours(&unknown, &managed));

        let kept = our_processes(vec![ours, foreign, unknown], &managed);
        assert_eq!(
            kept.iter().map(|process| process.pid).collect::<Vec<_>>(),
            vec![1, 3]
        );
    }

    #[test]
    fn managed_paths_include_the_custom_choice() {
        let directory = temporary("managed");
        let exe = directory.join("Magpie.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        let managed = managed_magpie_paths(None, exe.to_str());
        assert!(
            managed.iter().any(|path| normalize_exe_path(path) == normalize_exe_path(&exe)),
            "custom choice missing from {managed:?}"
        );
        // A missing custom path contributes nothing.
        let missing = directory.join("missing.exe");
        let managed = managed_magpie_paths(None, missing.to_str());
        assert!(!managed
            .iter()
            .any(|path| normalize_exe_path(path) == normalize_exe_path(&missing)));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn source_setting_defaults_to_bundled() {
        assert!(!is_custom_source(None));
        assert!(!is_custom_source(Some("")));
        assert!(!is_custom_source(Some("bundled")));
        assert!(is_custom_source(Some("custom")));
        assert!(is_custom_source(Some(" Custom ")));
    }

    const SAMPLE_CONFIG: &str = r#"
{
    "language": "zh",
    "scalingModes": [
        { "name": "Lanczos", "effects": [ { "name": "Lanczos", "scalingType": 1 } ] },
        { "name": "FSR", "effects": [ { "name": "FSR\\FSR_EASU" }, { "name": "FSR\\FSR_RCAS", "parameters": { "sharpness": 0.87 } } ] },
        { "name": "1k", "effects": [ { "name": "Anime4K\\Anime4K_Upscale_L" }, { "name": "Lanczos" }, { "name": "Anime4K\\Anime4K_Restore_L" } ] }
    ],
    "profiles": [ { "scalingMode": 2, "captureMethod": 0 }, { "scalingMode": 0 } ],
    "shortcuts": { "scale": 3137 }
}
"#;

    #[test]
    fn reads_scaling_modes_and_local_default() {
        let directory = temporary("scaling-read");
        let config = directory.join("config.json");
        std::fs::write(&config, SAMPLE_CONFIG).unwrap();

        let value = read_config_value(&config).unwrap();
        let modes = scaling_modes(&value);
        assert_eq!(modes.len(), 3);
        assert_eq!(modes[1].name, "FSR");
        assert_eq!(
            modes[1].effects,
            vec!["FSR\\FSR_EASU".to_string(), "FSR\\FSR_RCAS".to_string()]
        );
        assert_eq!(modes[2].effects.len(), 3);
        // The default comes from the first profile, not from a hard-coded value.
        assert_eq!(default_scaling_index(&value), Some(2));

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn writes_default_scaling_mode_and_keeps_the_rest() {
        let directory = temporary("scaling-write");
        let config = directory.join("config.json");
        std::fs::write(&config, SAMPLE_CONFIG).unwrap();

        write_scaling_mode(&config, "FSR").unwrap();
        let updated = read_config_value(&config).unwrap();
        assert_eq!(default_scaling_index(&updated), Some(1));
        // Only the first profile changes; other profiles and fields survive.
        assert_eq!(updated["profiles"][1]["scalingMode"], serde_json::json!(0));
        assert_eq!(updated["language"], serde_json::json!("zh"));
        assert_eq!(
            updated["scalingModes"][1]["effects"][1]["parameters"]["sharpness"],
            serde_json::json!(0.87)
        );
        assert!(directory.join("config.koipage-backup.json").is_file());
        assert!(!directory.join("config.koipage-tmp.json").is_file());

        // Re-applying keeps the first backup (the pristine user file) untouched.
        std::fs::write(directory.join("config.koipage-backup.json"), "backup").unwrap();
        write_scaling_mode(&config, "Lanczos").unwrap();
        assert_eq!(
            std::fs::read_to_string(directory.join("config.koipage-backup.json")).unwrap(),
            "backup"
        );
        assert_eq!(default_scaling_index(&read_config_value(&config).unwrap()), Some(0));

        // Unknown modes are rejected without touching the file.
        let before = std::fs::read_to_string(&config).unwrap();
        assert!(write_scaling_mode(&config, "Missing").is_err());
        assert_eq!(std::fs::read_to_string(&config).unwrap(), before);

        std::fs::remove_dir_all(directory).unwrap();
    }
