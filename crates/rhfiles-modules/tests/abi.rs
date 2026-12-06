use rhfiles_modules::{
    directory::{Batch, Row, View},
    Bytes, Registry, RequestV1, ServiceV1,
};
use std::mem::{offset_of, size_of};

#[test]
fn sdk_layout() {
    let p = size_of::<usize>();
    assert_eq!(size_of::<Bytes>(), 2 * p);
    assert_eq!(offset_of!(RequestV1, operation), 8);
    assert_eq!(offset_of!(RequestV1, context), 8 + 4 * p);
    assert_eq!(size_of::<RequestV1>(), 8 + 6 * p);
    assert_eq!(offset_of!(ServiceV1, invoke), 8 + 3 * p);
    assert_eq!(size_of::<ServiceV1>(), 8 + 4 * p);
    assert_eq!(offset_of!(View, text), 2 * p);
    assert_eq!(size_of::<View>(), 6 * p);
    assert_eq!(offset_of!(Row, lengths), 40);
    assert_eq!(size_of::<Row>(), 64);
}

#[test]
fn dispatch_is_once_only_and_scoped_to_a_registered_provider() {
    let mut table = Registry::default();
    table.register("files", &["list", "open"], |slot, expected| {
        slot == expected
    });
    assert!(table.dispatch("open", 1));
    assert!(!table.dispatch("open", 0));
    assert!(!table.dispatch("missing", 0));
    assert_eq!(table.describe()["files"], ["list", "open"]);
}

#[test]
fn linked_byte_provider_can_replace_a_platform_operation_without_replaying_it() {
    use rhfiles_modules::{
        native::{rhfiles_module_register_v1, Reply},
        Transport, V1,
    };
    use std::{
        borrow::Cow,
        ffi::c_void,
        sync::{Arc, Mutex},
    };

    unsafe extern "C" fn replacement(_: *const c_void, request: *const RequestV1) -> i32 {
        let request = &*request;
        let name = std::slice::from_raw_parts(request.operation.data, request.operation.len);
        if name == b"delegate" {
            return 0;
        }
        request.write.unwrap()(request.context, request.input);
        if name == b"broken" {
            return 0;
        }
        2
    }
    unsafe extern "C" fn factory(out: *mut ServiceV1, capacity: usize) -> i32 {
        if capacity < size_of::<ServiceV1>() {
            return -1;
        }
        out.write(ServiceV1 {
            size: size_of::<ServiceV1>() as u32,
            version: V1,
            name: b"test-byte-provider".as_slice().into(),
            context: std::ptr::null(),
            invoke: Some(replacement),
        });
        1
    }
    struct Message {
        reply: Arc<Mutex<Vec<u8>>>,
    }
    let mut registry = Registry::with_transport(Transport {
        input: |_: &Message| Ok(Cow::Borrowed(b"payload")),
        complete: |msg, reply| {
            *msg.reply.lock().unwrap() = match reply {
                Reply::Binary(data) => data,
                Reply::Error(_) => b"error".to_vec(),
                _ => panic!("unexpected encoding"),
            }
        },
    });
    registry.register(
        "test-byte-provider",
        &["replace", "delegate", "broken"],
        |slot, msg| {
            assert_eq!(
                slot, 1,
                "an operation emitting output must never be replayed"
            );
            *msg.reply.lock().unwrap() = b"platform".to_vec();
            true
        },
    );
    assert_eq!(unsafe { rhfiles_module_register_v1(Some(factory)) }, 1);
    assert_eq!(unsafe { rhfiles_module_register_v1(Some(factory)) }, -1);
    for (op, expected) in [
        ("replace", "payload"),
        ("delegate", "platform"),
        ("broken", "error"),
    ] {
        let reply = Arc::new(Mutex::new(Vec::new()));
        assert!(registry.dispatch(
            op,
            Message {
                reply: reply.clone()
            }
        ));
        assert_eq!(*reply.lock().unwrap(), expected.as_bytes());
    }
}

#[test]
fn encoded_directory_preserves_unicode_and_exact_integer_fields() {
    let mut batch = Batch::default();
    batch
        .push(
            Row {
                flags: 3,
                size: u64::MAX - 1,
                ..Default::default()
            },
            ["照片", "D:/照片", "png", "", "", ""],
        )
        .unwrap();
    let bytes = batch.finish(b"{}").unwrap();
    assert_eq!(&bytes[..4], b"RHDB");
    assert_eq!(u32::from_le_bytes(bytes[8..12].try_into().unwrap()), 1);
    assert_eq!(&bytes[24..26], b"{}");
    assert_eq!(
        u64::from_le_bytes(bytes[34..42].try_into().unwrap()),
        u64::MAX - 1
    );
    assert_eq!(&bytes[90..], "照片D:/照片png".as_bytes());
}

#[test]
fn dynamic_manifest_routes_new_commands_and_respects_protected_domains() {
    use rhfiles_modules::{
        native::{activate_generation, prepare_generation, Factory, Reply},
        Transport, MANIFEST_OP, V1,
    };
    use std::{
        borrow::Cow,
        ffi::c_void,
        sync::{Arc, Mutex},
    };

    unsafe extern "C" fn invoke(_: *const c_void, request: *const RequestV1) -> i32 {
        let request = &*request;
        let op = std::slice::from_raw_parts(request.operation.data, request.operation.len);
        if op == MANIFEST_OP.as_bytes() {
            let manifest = br#"{"commands":["brand_new_cmd","shell_protected_cmd"],"requiresRestart":true}"#;
            request.write.unwrap()(request.context, manifest.as_slice().into());
            return 1;
        }
        if op == b"brand_new_cmd" || op == b"shell_protected_cmd" {
            let reply = b"\"from-plugin\"";
            request.write.unwrap()(request.context, reply.as_slice().into());
            return 1;
        }
        0
    }
    unsafe extern "C" fn factory(out: *mut ServiceV1, capacity: usize) -> i32 {
        if capacity < size_of::<ServiceV1>() {
            return -1;
        }
        out.write(ServiceV1 {
            size: size_of::<ServiceV1>() as u32,
            version: V1,
            name: b"desktop-core".as_slice().into(),
            context: std::ptr::null(),
            invoke: Some(invoke),
        });
        1
    }
    struct Message {
        reply: Arc<Mutex<Vec<u8>>>,
    }

    let gen = unsafe { prepare_generation(&[("desktop-core".into(), factory as Factory)]).unwrap() };
    assert!(gen.requires_restart("desktop-core"));
    activate_generation(gen);

    let mut registry = Registry::with_transport(Transport {
        input: |_: &Message| Ok(Cow::Borrowed(b"{}")),
        complete: |msg, reply| {
            *msg.reply.lock().unwrap() = match reply {
                Reply::Json(data) => data,
                Reply::Binary(data) => data,
                Reply::Error(e) => e.into_bytes(),
            }
        },
    });
    registry.protect_domain("application");
    registry.register("application", &["shell_protected_cmd"], |_, msg| {
        *msg.reply.lock().unwrap() = b"\"from-shell\"".to_vec();
        true
    });

    let dynamic_reply = Arc::new(Mutex::new(Vec::new()));
    assert!(registry.dispatch(
        "brand_new_cmd",
        Message {
            reply: dynamic_reply.clone()
        }
    ));
    assert_eq!(*dynamic_reply.lock().unwrap(), b"\"from-plugin\"");

    let protected_reply = Arc::new(Mutex::new(Vec::new()));
    assert!(registry.dispatch(
        "shell_protected_cmd",
        Message {
            reply: protected_reply.clone()
        }
    ));
    assert_eq!(*protected_reply.lock().unwrap(), b"\"from-shell\"");

    let catalog = registry.describe();
    assert!(catalog["desktop-core"].contains(&"brand_new_cmd".to_string()));
    assert_eq!(catalog["application"], ["shell_protected_cmd"]);

    activate_generation(Arc::default());
}
