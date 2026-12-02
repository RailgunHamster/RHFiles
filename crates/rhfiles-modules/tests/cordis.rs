use rhfiles_modules::{
    cordis::{Descriptor, Services, State},
    Registry,
};
use std::sync::{Arc, Mutex};

#[test]
fn dependent_service_is_callable_only_after_its_provider_is_mounted() {
    struct Service(&'static str, Arc<Mutex<Vec<&'static str>>>);
    impl Drop for Service {
        fn drop(&mut self) {
            self.1.lock().unwrap().push(self.0);
        }
    }
    let log = Arc::new(Mutex::new(vec![]));
    let view_log = log.clone();
    let files_log = log.clone();
    let mut graph = Services::default();
    let view = graph
        .register_with(
            Descriptor {
                requires: &["files"],
                ..Descriptor::new("view")
            },
            move || Ok(Service("view", view_log.clone())),
        )
        .unwrap();
    assert!(graph.with_service(view, |_| ()).is_none());
    assert_eq!(graph.snapshot("app")[0].state, State::Pending);
    graph
        .register_with(Descriptor::new("files"), move || {
            Ok(Service("files", files_log.clone()))
        })
        .unwrap();
    assert_eq!(
        graph.with_service(view, |running| {
            assert!(log.lock().unwrap().is_empty());
            running.0
        }),
        Some("view")
    );
    drop(graph);
    let mut released = log.lock().unwrap().clone();
    released.sort_unstable();
    assert_eq!(released, ["files", "view"]);
}

#[test]
fn invalid_or_duplicate_registration_preserves_the_active_service() {
    let mut graph = Services::default();
    graph.register(Descriptor::new("editor"), 1).unwrap();
    assert!(graph.register(Descriptor::new("editor"), 2).is_err());
    assert!(graph.register(Descriptor::new("/invalid"), 3).is_err());
    assert_eq!(graph.with_named("editor", |value| *value).unwrap(), 1);
}

#[test]
fn mount_failure_is_reported_and_other_services_still_run() {
    let mut graph = Services::default();
    graph
        .register_with(Descriptor::new("broken"), || -> Result<u32, String> {
            panic!("fixture")
        })
        .unwrap();
    graph.register(Descriptor::new("editor"), 1).unwrap();
    let failed = &graph.snapshot("app")[0];
    assert_eq!(failed.state, State::Failed);
    assert!(failed.detail[0].contains("panic"));
    assert_eq!(graph.with_named("editor", |value| *value).unwrap(), 1);
}

#[test]
fn inactive_plugins_cannot_dispatch_and_remain_inspectable() {
    let mut host = Registry::default();
    host.register_plugin(
        Descriptor {
            enabled: false,
            ..Descriptor::new("optional")
        },
        &["disabled"],
        |_, ()| panic!(),
    );
    host.register_plugin(
        Descriptor {
            requires: &["backend"],
            ..Descriptor::new("viewer")
        },
        &["open"],
        |_, ()| true,
    );
    host.register("other-platform", &[], |_, ()| panic!());
    assert!(!host.dispatch("disabled", ()));
    assert!(!host.dispatch_by((), |_| "open"));
    assert!(host.describe().is_empty());
    let rows = host.plugins("scope");
    assert_eq!(
        rows.iter().map(|p| &p.state).collect::<Vec<_>>(),
        [&State::Disabled, &State::Unsupported, &State::Pending]
    );
    host.register("backend", &["read"], |_, ()| true);
    assert!(host.dispatch("open", ()));
    assert_eq!(host.describe()["viewer"], ["open"]);
}
