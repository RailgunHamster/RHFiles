//! No OS handles or production keys. The signed package lane is exercised in
//! rhfiles-plugin-updates; this verifies the frame boundary in a separate process.
use rhfiles_modules::native::{activate_generation, prepare_generation, Factory, Generation};
use rhfiles_ui_host::{Engine, Frame};
use rhfiles_ui_kit::{abi, Command, Pane, Request, Scene, Scroll};
use std::{
    ffi::c_void,
    sync::{Arc, OnceLock},
};

static NEXT: OnceLock<Arc<Generation>> = OnceLock::new();
fn chrome(r: &Request) -> Scene {
    let mut s = Scene::new();
    s.slot("files", 0, r.slot.rect);
    // Simulate activation on a different thread halfway through composition.
    if let Some(next) = NEXT.get() {
        activate_generation(next.clone());
    }
    s
}
fn rows(r: &Request, tag: &str) -> Scene {
    let mut s = Scene::new();
    let first = r.slot.rect;
    s.hit(first, tag, 0.);
    s.scroll(
        Scroll {
            id: "files:0".into(),
            rect: first,
            max: 800.,
            offset: r.offset,
            ..Default::default()
        },
        false,
    );
    s
}
fn old(r: &Request) -> Scene {
    rows(r, "old")
}
fn new(r: &Request) -> Scene {
    rows(r, "new")
}
macro_rules! provider {
    ($name:ident,$id:literal,$render:ident) => {
        unsafe extern "C" fn $name(out: *mut abi::ServiceV1, n: usize) -> i32 {
            unsafe extern "C" fn invoke(_: *const c_void, req: *const abi::RequestV1) -> i32 {
                abi::serve_json(req, |op, bytes| {
                    rhfiles_ui_kit::dispatch(op, bytes, $render)
                })
            }
            abi::export(out, n, $id, invoke)
        }
    };
}
provider!(desktop, b"ui-desktop", chrome);
provider!(files1, b"ui-files", old);
provider!(files2, b"ui-files", new);
fn build(factory: Factory) -> Arc<Generation> {
    unsafe {
        prepare_generation(&[("ui-desktop".into(), desktop), ("ui-files".into(), factory)]).unwrap()
    }
}
fn frame(sequence: u64, events: serde_json::Value) -> Frame {
    serde_json::from_value(
        serde_json::json!({"schema":1,"session":"test","sequence":sequence,
       "width":800.0,"height":600.0,"scale":1.0,"events":events,"inspect":true}),
    )
    .unwrap()
}
#[test]
fn replacing_plugin_mid_frame_never_mixes_versions_or_replays_gestures() {
    let first = build(files1);
    activate_generation(first);
    let mut engine = Engine::default();
    let mut init = frame(
        1,
        serde_json::json!([{"kind":"scroll","id":"files:0","delta":299.0}]),
    );
    init.model = Some(rhfiles_ui_kit::Model {
        panes: vec![Pane {
            epoch: "first".into(),
            count: 5,
            selected: 2,
            layout: "details".into(),
            tabs: vec![Command::new("tab", "sample", "")],
            ..Default::default()
        }],
        ..Default::default()
    });
    init.selections = Some(vec![vec![1, 3]]);
    let before = engine.update(init).unwrap();
    assert_eq!(before.scrolls[0].offset, 299.);
    assert!(NEXT.set(build(files2)).is_ok());
    let mid = engine
        .update(frame(
            2,
            serde_json::json!([
               {"kind":"scroll","id":"files:0","delta":300.0},
               {"kind":"down","pointer":11,"x":20,"y":30}
            ]),
        ))
        .unwrap();
    assert_eq!(mid.hits.unwrap()[0].id, "old");
    let after = engine
        .update(frame(
            3,
            serde_json::json!([{"kind":"up","pointer":11,"x":20,"y":30}]),
        ))
        .unwrap();
    assert_eq!(after.hits.unwrap()[0].id, "new");
    assert_eq!(after.scrolls[0].offset, 300.);
    assert!(after.actions.is_empty());
    assert_eq!(engine.model.panes[0].selected, 2);
    assert_eq!(engine.model.panes[0].tabs[0].id, "tab");
    assert!(engine.update(frame(3, serde_json::json!([]))).is_err());
}
