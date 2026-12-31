// Run the isolated test executable next to cordis/rhfiles_desktop_files.dll.
// RHFILES_LIVE_FIXTURE contains the candidate DLLs and sign-fixture.cjs.
// Only an ephemeral test key is used. No user profile or running app is touched.
#[cfg(windows)]
#[test]
#[ignore = "needs Windows release providers and Node in a disposable directory"]
fn signed_desktop_handoff_while_copying() {
    use rhfiles_module_abi::{Bytes, TaskV1};
    use rhfiles_modules::{
        native::{self, Factory, Reply},
        seed::Seed,
    };
    use serde_json::{Value, json};
    use std::{ffi::c_void, process::Command, sync::mpsc};
    struct Gate(mpsc::SyncSender<()>, mpsc::Receiver<()>);
    unsafe extern "C" fn progress(ctx: *const c_void, _data: Bytes) -> i32 {
        if !ctx.is_null() {
            let gate = unsafe { &*ctx.cast::<Gate>() };
            if gate.0.try_send(()).is_ok() {
                let _ = gate.1.recv_timeout(Duration::from_secs(90));
            }
        }
        1
    }
    unsafe extern "C" fn running(_: *const c_void) -> i32 {
        0
    }
    fn call(
        factory: Factory,
        name: &str,
        args: Value,
        profile: &Path,
        gate: Option<&Gate>,
    ) -> Result<Value> {
        let bytes = serde_json::to_vec(&args).unwrap();
        let tool = serde_json::to_vec(profile).unwrap();
        let task = TaskV1 {
            arguments: bytes.as_slice().into(),
            tool: tool.as_slice().into(),
            context: gate.map_or(std::ptr::null(), |g| std::ptr::from_ref(g).cast()),
            progress: Some(progress),
            cancelled: Some(running),
        };
        match unsafe { native::call_record(factory, &format!("desktop.task/{name}"), &task) } {
            Some(Reply::Json(b)) => serde_json::from_slice(&b).map_err(|e| e.to_string()),
            Some(Reply::Error(e)) => Err(e),
            _ => Err(format!("no reply to {name}")),
        }
    }
    let _lock = HOST_TEST.lock().unwrap();
    let pid = std::process::id();
    let root = PathBuf::from(std::env::var_os("RHFILES_LIVE_FIXTURE").unwrap())
        .canonicalize()
        .unwrap();
    let temp = tempfile::tempdir_in(&root).unwrap();
    let scratch = temp.path();
    let base = fixture(scratch, "base", "same");
    let next = fixture(scratch, "next", "same");
    let platform = std::env::consts::OS;
    let providers = [
        "files",
        "protocols",
        "preferences",
        "system",
        "devices",
        "search",
        "media",
    ];
    fs::create_dir(next.join("native")).unwrap();
    for name in providers {
        let id = format!("native-{}-desktop-{name}", crate::native::architecture());
        fs::copy(
            root.join(format!("rhfiles_desktop_{name}.dll")),
            next.join(format!("native/{id}.dll")),
        )
        .unwrap();
    }
    let packages = scratch.join("release");
    let manifest = package(&base, &next, &packages, platform, "1.0.0", 1).unwrap();
    fs::write(
        packages.join("manifest.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    assert!(
        Command::new("node")
            .arg(root.join("sign-fixture.cjs"))
            .arg(&packages)
            .status()
            .unwrap()
            .success()
    );
    let key = fs::read_to_string(packages.join("qa.pub")).unwrap();
    let envelope = fs::read(packages.join("catalog.json")).unwrap();
    let host = with_inventory(&layout::inventory(&base).unwrap());
    // DLLs remain mapped until process exit, use a unique cache outside scratch.
    host.initialize(
        root.join(format!("loaded-{pid}")),
        platform,
        "1.0.0".into(),
        &key,
    )
    .unwrap();
    static FILES: Seed = Seed::new("desktop-files", "rhfiles_desktop_files");
    let before = FILES.factory().unwrap();
    let input = scratch.join("source.bin");
    let output = scratch.join("copy");
    fs::create_dir(&output).unwrap();
    fs::write(&input, vec![0x5au8; 8 * 1024 * 1024]).unwrap();
    let (tx, rx) = mpsc::sync_channel(1);
    let (resume, paused) = mpsc::sync_channel(1);
    let folder = scratch.to_owned();
    let args = json!([input, output, false, false, null, "live-handoff"]);
    let worker = std::thread::spawn(move || {
        call(
            before,
            "copy_with_progress",
            args,
            &folder,
            Some(&Gate(tx, paused)),
        )
    });
    rx.recv_timeout(Duration::from_secs(15))
        .expect("no copy progress");
    println!("PID {pid}: copy active in bundled provider, applying signed release");
    let download = |p: &Package| {
        std::future::ready(
            fs::read(packages.join(format!("{}.rhp", p.digest))).map_err(|e| e.to_string()),
        )
    };
    let revision = tauri::async_runtime::block_on(async {
        let check = update_from_catalog(&host, &envelope, None, &key, download)
            .await
            .unwrap();
        assert_eq!(check.changed.len(), providers.len());
        assert!(!check.requires_restart);
        let invalid = |_: &Package| std::future::ready(Ok(vec![0u8; 10]));
        assert!(
            update_from_catalog(
                &host,
                &envelope,
                Some(check.revision.clone()),
                &key,
                invalid
            )
            .await
            .is_err()
        );
        assert_eq!(FILES.factory().unwrap() as usize, before as usize);
        let installed = update_from_catalog(&host, &envelope, Some(check.revision), &key, download)
            .await
            .unwrap();
        assert!(installed.applied && !installed.requires_restart);
        installed.revision
    });
    let after = FILES.factory().unwrap();
    assert_ne!(before as usize, after as usize);
    assert!(!worker.is_finished());
    let make = call(after, "new_folder", json!([scratch, "新建"]), scratch, None).unwrap();
    assert!(Path::new(make.as_str().unwrap()).is_dir());
    resume.send(()).unwrap();
    drop(rx);
    worker.join().unwrap().unwrap();
    assert_eq!(
        fs::read(&input).unwrap(),
        fs::read(output.join("source.bin")).unwrap()
    );
    println!(
        "PID {}: new provider ran before old copy completed, 8 MiB identical",
        std::process::id()
    );
    let use_service = |name: &str, op: &str, args| {
        call(
            native::mounted(&format!("desktop-{name}")).unwrap(),
            op,
            args,
            scratch,
            None,
        )
    };
    let file = output.join("source.bin");
    use_service("files", "rename_file", json!([file, "renamed.bin"])).unwrap();
    assert!(output.join("renamed.bin").is_file());
    let text = scratch.join("readme.txt");
    fs::write(&text, "验证预览").unwrap();
    assert_eq!(
        use_service("system", "read_file_preview", json!([text])).unwrap()["text_content"],
        "验证预览"
    );
    let detect = use_service(
        "media",
        "detect_ffmpeg",
        json!(scratch.join("missing-tool.exe")),
    )
    .unwrap();
    assert_eq!(detect["available"], false);
    let aliases = use_service("search", "pinyin_aliases", json!([["中国人.txt"]])).unwrap();
    assert!(aliases.to_string().contains("zhongguorentxt"));
    use_service("preferences", "db_save_tags", json!([text, ["hello"]])).unwrap();
    assert_eq!(
        use_service("preferences", "db_load_tags", json!([text])).unwrap(),
        json!(["hello"])
    );
    let root_uri = format!("rhfiles-device://{}/{}/", "a".repeat(64), "b".repeat(64));
    let page=use_service("devices","page",json!([root_uri,[{"name":"D","path":"/D","isDir":true,"size":0,"isHidden":true,"isVolumeRoot":true}]])).unwrap();
    assert_eq!(page[0]["is_volume_root"], true);
    assert_eq!(page[0]["is_hidden"], false);
    assert!(!host.session.read().unwrap().pending_restart);
    let store = host.store.get().unwrap();
    assert!(mount_protocol_revision(store, 1, "incorrect", &key).is_err());
    mount_protocol_revision(store, 1, &revision, &key).unwrap();
    assert!(
        use_service("protocols", "protocol", json!([{}, "", "", "list", {}]))
            .unwrap_err()
            .contains("Unsupported network protocol")
    );
    assert_eq!(pid, std::process::id());
    println!(
        "PID {pid}: seven providers, rejected corrupt bytes and mismatched worker generation, restart=false"
    );
}
